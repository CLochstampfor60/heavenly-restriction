// App icon PNGs from the one source, design-system/assets/Brand/app-icon.svg (1024 x 1024,
// full-bleed background, artwork inside the maskable safe zone).
//
//   npm run icons        (writes public/icons/*.png; the SVG itself is not copied)
//
// Two sets from that one file:
// - "any" (icon-192, icon-512): transparent, the artwork scaled to fill 90% of the canvas. Android's
//   splash screen shrinks what it is given, so the padded artwork looked tiny there.
// - "maskable" and the rest: the file as it is, full-bleed, so a launcher's mask only trims background.
//
// Renders with an installed Edge or Chrome, headless, through scripts/browser.mjs; no browser
// download needed.
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { closeBrowser, launchBrowser } from './browser.mjs';

const DIR = fileURLToPath(new URL('../public/icons/', import.meta.url));
const SOURCE = fileURLToPath(new URL('../../design-system/assets/Brand/app-icon.svg', import.meta.url));
const svg = readFileSync(SOURCE, 'utf8');

const OUTPUTS = [
  ['icon-192.png', 192, 'any'],
  ['icon-512.png', 512, 'any'],
  ['icon-maskable-192.png', 192],
  ['icon-maskable-512.png', 512],
  ['apple-touch-icon.png', 180],
  ['favicon-32.png', 32],
  ['favicon-16.png', 16],
];

const FILL = 0.9;
const BACKGROUND = '<rect width="1024" height="1024" fill="#0b0d0c"/>';
if (!svg.includes(BACKGROUND)) throw new Error('app-icon.svg: the background rect is not where icons.mjs expects it.');
const artwork = svg.replace(BACKGROUND, '');

// The artwork alone, cropped to the square that makes its longer side fill FILL of the canvas.
async function cropped(page) {
  const box = await page.evaluate(async (src) => {
    const img = new Image();
    img.src = src;
    await img.decode();
    const canvas = Object.assign(document.createElement('canvas'), { width: 1024, height: 1024 });
    const ctx = canvas.getContext('2d');
    ctx.drawImage(img, 0, 0);
    const { data } = ctx.getImageData(0, 0, 1024, 1024);
    let [x0, y0, x1, y1] = [1024, 1024, 0, 0];
    for (let i = 3; i < data.length; i += 4) {
      if (!data[i]) continue;
      const x = ((i - 3) / 4) % 1024;
      const y = Math.floor((i - 3) / 4 / 1024);
      [x0, y0, x1, y1] = [Math.min(x0, x), Math.min(y0, y), Math.max(x1, x + 1), Math.max(y1, y + 1)];
    }
    return { x0, y0, x1, y1 };
  }, dataUrl(artwork));
  const side = Math.max(box.x1 - box.x0, box.y1 - box.y0) / FILL;
  const at = (a, b) => ((a + b) / 2 - side / 2).toFixed(2);
  return artwork.replace('viewBox="0 0 1024 1024"', `viewBox="${at(box.x0, box.x1)} ${at(box.y0, box.y1)} ${side.toFixed(2)} ${side.toFixed(2)}"`);
}

const dataUrl = (text) => `data:image/svg+xml;base64,${Buffer.from(text).toString('base64')}`;

const browser = await launchBrowser();
try {
  const measure = await browser.newPage();
  const any = await cropped(measure);
  await measure.close();
  for (const [name, size, purpose] of OUTPUTS) {
    const page = await browser.newPage({ viewport: { width: size, height: size }, deviceScaleFactor: 1 });
    const src = dataUrl(purpose === 'any' ? any : svg);
    await page.setContent(
      `<html><body style="margin:0"><img src="${src}" width="${size}" height="${size}" style="display:block"></body></html>`,
    );
    await page.locator('img').evaluate((img) => img.decode());
    await page.screenshot({ path: `${DIR}${name}`, clip: { x: 0, y: 0, width: size, height: size }, omitBackground: true });
    await page.close();
    console.log(`public/icons/${name}`);
  }
} finally {
  await closeBrowser(browser);
}
