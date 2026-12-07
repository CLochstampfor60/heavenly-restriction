import { execSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { readdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join, relative, resolve, sep } from 'node:path';
import { fileURLToPath } from 'node:url';
import { svelte } from '@sveltejs/vite-plugin-svelte';
import { defineConfig } from 'vite';

const designSystem = fileURLToPath(new URL('../design-system', import.meta.url));
const pkg = JSON.parse(readFileSync(new URL('./package.json', import.meta.url), 'utf8'));

// Which build this is, shown in Settings > About: the short commit hash, plus "+changes" when
// the working tree had uncommitted changes at build time, or untracked files the build could pick
// up (anything new in frontend/ or design-system/, e.g. in public/ or the icon folder).
// Without git (the Docker build has no .git), HR_BUILD names the commit: the NAS deploy script
// passes it after checking out a clean, pushed tag. It is ignored wherever git works, so it can
// never hide "+changes".
function commit() {
  const git = (args) => execSync(`git ${args}`, { cwd: fileURLToPath(new URL('.', import.meta.url)), stdio: ['ignore', 'pipe', 'ignore'] }).toString().trim();
  try {
    const hash = git('rev-parse --short HEAD');
    const dirty = git('status --porcelain --untracked-files=no') || git('status --porcelain --untracked-files=all -- . ../design-system');
    return dirty ? `${hash}+changes` : hash;
  } catch {
    const stamped = process.env.HR_BUILD || '';
    return /^[0-9a-f]{7,40}$/.test(stamped) ? stamped : 'unknown';
  }
}

// frontend/dist is what the live server serves. A build into it from a tree with uncommitted
// changes is refused, so "+changes" can never reach the phone. Tests and screenshots build into
// dist-test instead. (Without git, e.g. inside the Docker build, the commit is HR_BUILD or "unknown".)
function liveBuildGuard(commitId) {
  return {
    name: 'hr-live-build-guard',
    apply: 'build',
    configResolved(config) {
      const served = resolve(config.root, 'dist');
      if (resolve(config.root, config.build.outDir) === served && commitId.endsWith('+changes')) {
        throw new Error(
          `Refusing to build into frontend/dist from a tree with uncommitted changes (build ${commitId}). ` +
            'The live server only runs a build of a clean, pushed commit: commit and push first, then ' +
            'run .\\scripts\\windows\\server.ps1 deploy. For tests or screenshots, build with --outDir dist-test.',
        );
      }
    },
  };
}

// The fonts are bundled into assets/ under hashed names; their license must ship beside them.
function fontLicense() {
  return {
    name: 'hr-font-license',
    generateBundle() {
      this.emitFile({
        type: 'asset',
        fileName: 'assets/OFL.txt',
        source: readFileSync(`${designSystem}/fonts/OFL.txt`),
      });
    },
  };
}

// The service worker (sw.js) is generated after each build from what the build actually wrote:
// it precaches exactly those files (HTML, JS, CSS, fonts, icons, manifest) under a cache named
// for a hash of their contents, so every deploy gets a new cache and an "Update available"
// prompt. The template is src/sw-template.js; nothing from /api/ is ever listed or cached.
function serviceWorker() {
  let outDir;
  const SKIP = new Set(['sw.js', 'assets/OFL.txt']);
  const walk = (dir) =>
    readdirSync(dir, { withFileTypes: true }).flatMap((e) =>
      e.isDirectory() ? walk(join(dir, e.name)) : [join(dir, e.name)],
    );
  return {
    name: 'hr-service-worker',
    apply: 'build',
    enforce: 'post',
    configResolved(config) {
      outDir = resolve(config.root, config.build.outDir);
    },
    closeBundle() {
      const files = walk(outDir)
        .map((f) => relative(outDir, f).split(sep).join('/'))
        .filter((f) => !SKIP.has(f) && !f.endsWith('.map'))
        .sort();
      const template = readFileSync(fileURLToPath(new URL('./src/sw-template.js', import.meta.url)), 'utf8');
      const hash = createHash('sha256').update(template); // a worker-only change is a new version too
      for (const f of files) hash.update(f).update(readFileSync(join(outDir, f)));
      const version = hash.digest('hex').slice(0, 12);
      const code = template
        .replace("'__VERSION__'", JSON.stringify(version))
        .replace('[] /* __FILES__ */', JSON.stringify(files.map((f) => `/${f}`), null, 2));
      writeFileSync(join(outDir, 'sw.js'), code);
    },
  };
}

// Real data must never be reachable on the LAN. `--host` (dev or preview) is allowed only with
// `--mode demo`, which drops the /api proxy and forces the app's demo data:
//   npm run dev:lan-demo
function exposedToLan() {
  return process.argv.some((a) => a === '--host' || a.startsWith('--host='));
}

export default defineConfig(({ mode }) => {
  const demoOnly = mode === 'demo';
  if (exposedToLan() && !demoOnly) {
    throw new Error(
      'Refusing --host: the dev server would expose real data on the LAN. ' +
        'Use `npm run dev:lan-demo` (demo data, no API) or open it on this machine only.',
    );
  }
  const proxy = demoOnly ? {} : { '/api': 'http://127.0.0.1:8000' };
  const commitId = commit();
  return {
    plugins: [liveBuildGuard(commitId), svelte(), fontLicense(), serviceWorker()],
    define: { __APP_VERSION__: JSON.stringify(pkg.version), __APP_COMMIT__: JSON.stringify(commitId) },
    resolve: { alias: { '@ds': designSystem } },
    server: { host: demoOnly ? undefined : '127.0.0.1', fs: { allow: ['..'] }, proxy },
    preview: { host: demoOnly ? undefined : '127.0.0.1', proxy },
    build: { outDir: 'dist', emptyOutDir: true },
  };
});
