// End-to-end checks of the exercise pager, in DEMO-DATA MODE ONLY (made-up program, no API).
//
//   npm run test:e2e        (builds first; needs Microsoft Edge or Google Chrome installed)
//
// Builds into dist-test/ (never dist/, which the live server serves to the phone), serves it
// with `vite preview` and drives the installed browser, headless, through scripts/browser.mjs at
// the phone's size (360 x 780). The network is cut before the pager opens, so every swipe and
// log below happens offline. Teardown closes every context and the browser even when a test
// fails, and fails the run if any browser process is left behind.
import assert from 'node:assert/strict';
import { after, afterEach, before, test } from 'node:test';
import { preview } from 'vite';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { closeBrowser, launchBrowser, launchProfile } from '../../scripts/browser.mjs';
import { CHANGE_KINDS } from '../change-kinds.mjs';

const PORT = 4175;
const BASE = `http://127.0.0.1:${PORT}`;
let server;
let browser;

before(async () => {
  // mode 'demo': the preview has no /api proxy at all, so nothing can reach the live server.
  server = await preview({
    mode: 'demo',
    preview: { port: PORT, strictPort: true, host: '127.0.0.1' },
    build: { outDir: 'dist-test' },
    logLevel: 'silent',
  });
  browser = await launchBrowser();
});

// A failed assertion skips the test's own context.close(); close whatever it left open.
afterEach(async () => {
  for (const context of browser?.contexts() ?? []) await context.close().catch(() => {});
});

after(async () => {
  try {
    await closeBrowser(browser);
  } finally {
    if (server) await new Promise((resolve) => server.httpServer.close(resolve));
  }
});

// A fresh phone: empty IndexedDB, demo mode, the demo's mid-workout start (Lat Pulldown two
// sets in). Fails the test on any page error or any /api/ request.
async function phone({ reducedMotion = 'no-preference', prefs } = {}) {
  const context = await browser.newContext({ viewport: { width: 360, height: 780 }, hasTouch: false });
  await context.addInitScript(() => localStorage.setItem('hr-demo', '1'));
  const page = await context.newPage();
  await page.emulateMedia({ reducedMotion });
  const errors = [];
  page.on('pageerror', (e) => errors.push(e.message));
  page.on('request', (r) => r.url().includes('/api/') && errors.push(`API request in demo mode: ${r.url()}`));
  await page.goto(`${BASE}/#/`);
  await page.waitForSelector('.app__bar');
  if (prefs) await prefs(page);
  await context.setOffline(true);
  return { context, page, errors };
}

const count = (page) => page.locator('.pager-count').innerText();
const hash = (page) => page.evaluate(() => location.hash);
const visible = (page) => page.locator('.pager-page:not([inert])');

// Drags across the current page body with the mouse (pointer events), from x0 to x1.
async function swipe(page, x0, x1, y = 420) {
  await page.mouse.move(x0, y);
  await page.mouse.down();
  for (let k = 1; k <= 8; k++) await page.mouse.move(x0 + ((x1 - x0) * k) / 8, y);
  await page.mouse.up();
  await page.waitForTimeout(300); // the 200 ms settle
}

test('Continue opens the pager at the first unfinished exercise; swipes move pages offline', async () => {
  const { context, page, errors } = await phone();
  await page.getByRole('button', { name: /^Continue: Lat Pulldown/ }).click();
  await page.locator('.pager-count').waitFor(); // opens once the start time is stored
  assert.equal(await hash(page), '#/log/s2');
  assert.equal(await count(page), '2 of 7');
  const depth = await page.evaluate(() => history.length);

  await swipe(page, 300, 60); // left: next
  assert.equal(await count(page), '3 of 7');
  assert.equal(await hash(page), '#/log/s3');
  await swipe(page, 60, 300); // right: back
  assert.equal(await count(page), '2 of 7');
  // Page changes replace the history entry, so back still goes straight to Today.
  assert.equal(await page.evaluate(() => history.length), depth);

  // Arrows are the backup.
  await page.getByRole('button', { name: 'Next exercise' }).click();
  assert.equal(await count(page), '3 of 7');
  await page.getByRole('button', { name: 'Previous exercise' }).click();
  assert.equal(await count(page), '2 of 7');
  await context.close();
  assert.deepEqual(errors, []);
});

test('swipes do not start at the screen edges or on the steppers', async () => {
  const { context, page, errors } = await phone();
  await page.goto(`${BASE}/#/log/s3`);
  await swipe(page, 350, 100); // starts 10 px from the right edge
  assert.equal(await count(page), '3 of 7');
  await swipe(page, 10, 250); // starts 10 px from the left edge
  assert.equal(await count(page), '3 of 7');
  const box = await visible(page).locator('.hr-stepper').first().boundingBox();
  await swipe(page, box.x + box.width - 30, box.x - 100, box.y + box.height / 2);
  assert.equal(await count(page), '3 of 7');
  await context.close();
  assert.deepEqual(errors, []);
});

test('reduced motion: a swipe still turns the page', async () => {
  const { context, page, errors } = await phone({ reducedMotion: 'reduce' });
  await page.goto(`${BASE}/#/log/s3`);
  await swipe(page, 300, 60);
  assert.equal(await count(page), '4 of 7');
  await context.close();
  assert.deepEqual(errors, []);
});

test('one tap logs the prefilled set, in any order; Today shows progress', async () => {
  const { context, page, errors } = await phone();
  await page.goto(`${BASE}/#/log/s5`); // jump ahead: Hammer Curl before Seated Cable Row
  await visible(page).getByRole('button', { name: 'Log set 1', exact: true }).click();
  await visible(page).locator('.hr-set--done').first().waitFor();
  await swipe(page, 60, 300);
  await swipe(page, 60, 300);
  assert.equal(await count(page), '3 of 7');
  await visible(page).getByRole('button', { name: 'Log set 1', exact: true }).click();
  await page.getByRole('link', { name: 'Today' }).click();
  assert.equal(await hash(page), '#/');
  const row = (name) => page.locator('.hr-exrow', { hasText: name });
  assert.match(await row('Hammer Curl').innerText(), /1 of 3 sets/);
  assert.match(await row('Seated Cable Row').innerText(), /1 of 3 sets/);
  await context.close();
  assert.deepEqual(errors, []);
});

test('a Done exercise takes extra sets and stays Done', async () => {
  const { context, page, errors } = await phone();
  await page.goto(`${BASE}/#/log/s1`); // all four sets logged in the demo
  const p = visible(page);
  await p.locator('.hr-chip--done').waitFor();
  await p.getByRole('button', { name: 'Log extra set 5', exact: true }).click();
  assert.equal(await p.locator('.hr-set--done, .hr-set--pr').count(), 5);
  await p.locator('.hr-chip--done').waitFor();
  await context.close();
  assert.deepEqual(errors, []);
});

test('the last planned set marks the exercise Done', async () => {
  const { context, page, errors } = await phone();
  await page.goto(`${BASE}/#/log/s4`);
  const p = visible(page);
  for (const k of [1, 2, 3]) await p.getByRole('button', { name: `Log set ${k}`, exact: true }).click();
  await p.locator('.hr-chip--done').waitFor();
  await context.close();
  assert.deepEqual(errors, []);
});

test('Home and the back gesture return to Today from anywhere, keeping logged sets', async () => {
  const { context, page, errors } = await phone();
  await page.getByRole('button', { name: /^Continue/ }).click();
  await visible(page).getByRole('button', { name: 'Log set 3', exact: true }).click(); // rest timer now running
  await page.getByRole('button', { name: /Show all exercises/ }).click(); // jump sheet open
  await page.getByRole('dialog').waitFor();
  await page.getByRole('link', { name: 'Today' }).click();
  assert.equal(await hash(page), '#/');
  await page.getByRole('dialog').waitFor({ state: 'detached' }); // the hash changes first, then the page
  assert.match(await page.locator('.hr-exrow', { hasText: 'Lat Pulldown' }).innerText(), /3 of 4 sets/);

  // Back gesture (browser back) with the swap sheet open.
  await page.locator('.hr-exrow', { hasText: 'Seated Cable Row' }).locator('.exrow-open').click();
  assert.equal(await hash(page), '#/log/s3');
  await visible(page).getByRole('button', { name: 'Swap' }).click();
  await page.getByRole('dialog').waitFor();
  await page.goBack();
  assert.equal(await hash(page), '#/');
  await page.getByRole('dialog').waitFor({ state: 'detached' }); // the hash changes first, then the page
  await context.close();
  assert.deepEqual(errors, []);
});

test('the jump sheet lists every page and jumps', async () => {
  const { context, page, errors } = await phone();
  await page.goto(`${BASE}/#/log/s1`);
  await page.getByRole('button', { name: /Show all exercises/ }).click();
  const options = page.getByRole('dialog').locator('.hr-sheet__option');
  assert.equal(await options.count(), 7); // six exercises and the cardio
  await options.nth(4).click();
  assert.equal(await count(page), '5 of 7');
  await context.close();
  assert.deepEqual(errors, []);
});

// ---------- No exercise state locks logging ----------

async function stopHere(page, symptom = 'Pinch') {
  await visible(page).getByRole('button', { name: 'Stop', exact: true }).click();
  await page.getByRole('button', { name: symptom, exact: true }).click();
  await page.getByRole('button', { name: 'Stop and record' }).click();
}

test('a stopped exercise can still be logged, which reopens it; the stop survives a reload', async () => {
  const { context, page, errors } = await phone();
  await page.goto(`${BASE}/#/log/s3`);
  await visible(page).getByRole('button', { name: 'Log set 1', exact: true }).click();
  await stopHere(page);
  const p = visible(page);
  await p.locator('.hr-chip--stopped').waitFor();
  await p.getByRole('button', { name: 'Log set 3', exact: true }).click(); // set 2 is the stopped one
  assert.equal(await p.locator('.hr-chip--stopped').count(), 0);
  assert.match(await p.innerText(), /2 of 3 sets/);
  await page.reload();
  await page.waitForSelector('.pager-count');
  const q = visible(page);
  assert.equal(await q.locator('.hr-set--stopped').count(), 1);
  assert.equal(await q.locator('.hr-set--done, .hr-set--pr').count(), 2);
  assert.equal(await q.locator('.hr-chip--stopped').count(), 0);
  await context.close();
  assert.deepEqual(errors, []);
});

test('Undo stop on Today removes a false stop everywhere, and after a reload', async () => {
  const { context, page, errors } = await phone();
  await page.goto(`${BASE}/#/log/s3`);
  await stopHere(page, 'Other'); // stopped only to move on, nothing logged
  await page.getByRole('link', { name: 'Today' }).click();
  const row = page.locator('.hr-exrow', { hasText: 'Seated Cable Row' });
  assert.match(await row.innerText(), /Stopped · Other/);
  await row.getByRole('button', { name: 'Undo stop' }).click();
  assert.doesNotMatch(await row.innerText(), /Stopped/);
  await page.reload();
  await page.waitForSelector('.app__bar');
  assert.doesNotMatch(await page.locator('.hr-exrow', { hasText: 'Seated Cable Row' }).innerText(), /Stopped/);
  await page.locator('.hr-exrow', { hasText: 'Seated Cable Row' }).locator('.exrow-open').click();
  const p = visible(page);
  assert.equal(await p.locator('.hr-set--stopped').count(), 0);
  await p.getByRole('button', { name: 'Log set 1', exact: true }).waitFor();
  await context.close();
  assert.deepEqual(errors, []);
});

test('Undo stop on the exercise page reopens it with its logged sets', async () => {
  const { context, page, errors } = await phone();
  await page.goto(`${BASE}/#/log/s2`); // two sets logged in the demo
  await stopHere(page);
  const p = visible(page);
  await p.getByRole('button', { name: 'Undo stop' }).click();
  assert.equal(await p.locator('.hr-set--stopped, .hr-set--skipped').count(), 0);
  assert.equal(await p.locator('.hr-set--done, .hr-set--pr').count(), 2);
  await p.getByRole('button', { name: 'Log set 3', exact: true }).waitFor();
  await context.close();
  assert.deepEqual(errors, []);
});

test('a Skipped exercise (after Finish workout) can be logged, which reopens it and the workout', async () => {
  const { context, page, errors } = await phone();
  await page.getByRole('button', { name: 'Finish workout' }).click();
  await page.getByRole('dialog').getByRole('button', { name: 'Finish' }).click();
  await page.getByText('Workout finished').or(page.getByText('Demo data')).first().waitFor();
  const row = page.locator('.hr-exrow', { hasText: 'Hammer Curl' });
  await row.locator('.exrow-open').click();
  const p = visible(page);
  await p.getByText('Skipped', { exact: true }).first().waitFor();
  await p.getByRole('button', { name: 'Log set 1', exact: true }).click();
  assert.equal(await p.locator('.hr-set--skipped').count(), 0);
  await page.getByRole('link', { name: 'Today' }).click();
  assert.match(await page.locator('.hr-exrow', { hasText: 'Hammer Curl' }).innerText(), /1 of 3 sets/);
  await page.getByRole('button', { name: /^Continue/ }).waitFor(); // the workout is open again
  await context.close();
  assert.deepEqual(errors, []);
});

test('a Swapped exercise logs under the exercise actually done', async () => {
  const { context, page, errors } = await phone();
  await page.goto(`${BASE}/#/log/s3`);
  await visible(page).getByRole('button', { name: 'Swap' }).click();
  await page.getByRole('dialog').getByRole('button', { name: /Chest-Supported Row/ }).click();
  const p = visible(page);
  assert.match(await p.locator('h1').innerText(), /Chest-Supported Row/);
  await p.getByRole('button', { name: 'Log set 1', exact: true }).click();
  await page.getByRole('link', { name: 'Today' }).click();
  const row = page.locator('.hr-exrow', { hasText: 'Chest-Supported Row' });
  assert.match(await row.innerText(), /Swapped from Seated Cable Row/);
  assert.match(await row.innerText(), /1 of 3 sets/);
  await context.close();
  assert.deepEqual(errors, []);
});

// ---------- Skip (not Stop) ----------

const setsText = (p) => p.locator('.page-status .hr-num').innerText();

// Rows in an IndexedDB store of the demo database ('heavenly-restriction').
async function idbCount(page, store) {
  return page.evaluate(
    (name) =>
      new Promise((resolve, reject) => {
        const open = indexedDB.open('heavenly-restriction');
        open.onerror = () => reject(open.error);
        open.onsuccess = () => {
          const req = open.result.transaction(name).objectStore(name).count();
          req.onsuccess = () => {
            resolve(req.result);
            open.result.close();
          };
        };
      }),
    store,
  );
}

test('Skip marks the exercise Skipped for today with no dialog and no stop event; Today says Skipped', async () => {
  const { context, page, errors } = await phone();
  await page.goto(`${BASE}/#/log/s3`);
  const p = visible(page);
  const stopsBefore = await idbCount(page, 'stops');
  await p.getByRole('button', { name: 'Skip exercise' }).click();
  assert.equal(await page.getByRole('dialog').count(), 0);
  await p.locator('.hr-chip', { hasText: 'Skipped' }).waitFor();
  assert.equal(await p.locator('.hr-set--skipped').count(), 3);
  assert.equal(await idbCount(page, 'stops'), stopsBefore); // never a stop event
  await page.reload(); // saved at once, offline
  await page.waitForSelector('.pager-count');
  await visible(page).locator('.hr-chip', { hasText: 'Skipped' }).waitFor();
  await page.getByRole('link', { name: 'Today' }).click();
  const row = page.locator('.hr-exrow', { hasText: 'Seated Cable Row' });
  assert.match(await row.innerText(), /Skipped/);
  assert.doesNotMatch(await row.innerText(), /Stopped/);
  await context.close();
  assert.deepEqual(errors, []);
});

test('a Skipped exercise reopens by logging a set, or by Undo skip; logged sets stay through a skip', async () => {
  const { context, page, errors } = await phone();
  await page.goto(`${BASE}/#/log/s2`); // two of four logged in the demo
  const p = visible(page);
  await p.getByRole('button', { name: 'Skip exercise' }).click();
  assert.equal(await p.locator('.hr-set--done, .hr-set--pr').count(), 2);
  assert.equal(await p.locator('.hr-set--skipped').count(), 2);
  await p.getByRole('button', { name: 'Undo skip exercise' }).click();
  assert.equal(await p.locator('.hr-set--skipped').count(), 0);
  assert.equal(await setsText(p), '2 of 4 sets');
  await p.getByRole('button', { name: 'Skip exercise' }).click();
  await p.getByRole('button', { name: 'Log set 3', exact: true }).click(); // the existing rule
  assert.equal(await p.locator('.hr-chip', { hasText: 'Skipped' }).count(), 0);
  assert.equal(await setsText(p), '3 of 4 sets');
  await context.close();
  assert.deepEqual(errors, []);
});

// ---------- Swap sheet: no duplicates, All exercises ----------

const sheetNames = (page) => page.getByRole('dialog').locator('.option-name').allInnerTexts();

test('the swap sheet lists each exercise once, in its highest section', async () => {
  const { context, page, errors } = await phone();
  await page.goto(`${BASE}/#/log/s3`); // Single-Arm Cable Row is a substitution AND same muscle
  await visible(page).getByRole('button', { name: 'Swap' }).click();
  await page.getByRole('dialog').waitFor();
  const names = await sheetNames(page);
  assert.equal(names.filter((n) => n === 'Single-Arm Cable Row').length, 1);
  assert.equal(new Set(names).size, names.length, 'no name twice');
  // Kept in the highest section: under Your substitutions, before Same muscle.
  const text = (await page.getByRole('dialog').innerText()).toLowerCase();
  const at = text.indexOf('single-arm cable row');
  assert.ok(text.indexOf('your substitutions') < at && at < text.indexOf('same muscle'));
  await context.close();
  assert.deepEqual(errors, []);
});

test('All exercises: regions collapsed, search opens matches, excluded stay hidden, nothing listed twice', async () => {
  const { context, page, errors } = await phone();
  await page.goto(`${BASE}/#/log/s3`);
  await visible(page).getByRole('button', { name: 'Swap' }).click();
  const sheet = page.getByRole('dialog');
  await sheet.getByRole('button', { name: /^Core/ }).waitFor();
  assert.equal(await sheet.getByRole('button', { name: /^Core/ }).getAttribute('aria-expanded'), 'false');
  await sheet.getByRole('button', { name: /^Core/ }).click();
  assert.match(await sheet.innerText(), /Dead Bug/);
  const names = await sheetNames(page);
  assert.equal(new Set(names).size, names.length, 'no name twice across all sections');
  assert.ok(!names.includes('Seated Cable Row'), 'not the exercise being swapped out');
  for (const hidden of ['upright', 'behind']) {
    await sheet.getByRole('searchbox', { name: 'Search all exercises' }).fill(hidden);
    assert.match(await sheet.innerText(), /No exercise matches/);
  }
  await sheet.getByRole('searchbox', { name: 'Search all exercises' }).fill('pallof');
  assert.deepEqual(await sheet.locator('section .option-name').allInnerTexts(), ['Pallof Press']);
  await context.close();
  assert.deepEqual(errors, []);
});

test('picking from All exercises swaps it in for today, logs under it, and survives a reload offline', async () => {
  const { context, page, errors } = await phone();
  await page.goto(`${BASE}/#/log/s3`);
  await visible(page).getByRole('button', { name: 'Swap' }).click();
  const sheet = page.getByRole('dialog');
  await sheet.getByRole('searchbox', { name: 'Search all exercises' }).fill('pushdown');
  await sheet.getByRole('button', { name: /Rope Pushdown/ }).click();
  await sheet.waitFor({ state: 'detached' });
  const p = visible(page);
  assert.match(await p.locator('h1').innerText(), /Rope Pushdown/);
  await p.getByRole('button', { name: 'Log set 1', exact: true }).click();
  await page.reload();
  await page.waitForSelector('.pager-count');
  assert.match(await visible(page).locator('h1').innerText(), /Rope Pushdown/);
  await page.getByRole('link', { name: 'Today' }).click();
  const row = page.locator('.hr-exrow', { hasText: 'Rope Pushdown' });
  assert.match(await row.innerText(), /Swapped from Seated Cable Row/);
  assert.match(await row.innerText(), /1 of 3 sets/);
  await context.close();
  assert.deepEqual(errors, []);
});

// ---------- Automatic workout timing ----------

// A fresh phone on a fake clock (so minutes can pass in an instant), demo data, offline.
async function phoneAt(time) {
  const context = await browser.newContext({ viewport: { width: 360, height: 780 } });
  await context.addInitScript(() => localStorage.setItem('hr-demo', '1'));
  const page = await context.newPage();
  await page.clock.install({ time: new Date(time) });
  const errors = [];
  page.on('pageerror', (e) => errors.push(e.message));
  page.on('request', (r) => r.url().includes('/api/') && errors.push(`API request in demo mode: ${r.url()}`));
  await page.goto(`${BASE}/#/`);
  await page.waitForSelector('.app__bar');
  await context.setOffline(true);
  return { context, page, errors };
}

test('workout time is automatic: Today, Progress and the exercise card show it, offline and after a reload', async () => {
  const { context, page, errors } = await phoneAt('2026-11-23T18:00:00');
  await page.goto(`${BASE}/#/log/s3`);
  await visible(page).getByRole('button', { name: 'Log set 1', exact: true }).click();
  await page.clock.fastForward('20:00'); // 20 minutes later
  await visible(page).getByRole('button', { name: 'Log set 2', exact: true }).click();
  await page.getByRole('link', { name: 'Today' }).click();
  await page.getByRole('button', { name: 'Finish workout' }).click();
  await page.getByRole('dialog').getByRole('button', { name: 'Finish' }).click();
  await page.locator('.workout-time').waitFor();
  assert.equal(await page.locator('.workout-time').innerText(), 'Workout time 20 min');
  await page.reload(); // saved with the session
  await page.waitForSelector('.app__bar');
  assert.equal(await page.locator('.workout-time').innerText(), 'Workout time 20 min');
  await page.goto(`${BASE}/#/progress`);
  const times = page.locator('section', { has: page.getByText(/Workout time/) });
  assert.match(await times.innerText(), /Today\s+20 min/);
  await page.goto(`${BASE}/#/exercise/row`);
  const today = page.locator('.session-row', { hasText: 'today' });
  assert.match(await today.innerText(), /20 min/); // Seated Cable Row: first to last set
  await context.close();
  assert.deepEqual(errors, []);
});

test('no time is shown until there is something to time', async () => {
  const { context, page, errors } = await phoneAt('2026-11-23T18:00:00');
  await page.goto(`${BASE}/#/progress`);
  assert.equal(await page.getByText(/Workout time/).count(), 0); // the demo's seeded sets carry no times
  await context.close();
  assert.deepEqual(errors, []);
});

// ---------- Cardio: what was actually done ----------

const stepperValue = (page, label) => page.getByRole('textbox', { name: new RegExp(`^${label}`) }).inputValue();

test('cardio: one tap on Done logs the values prefilled from the program; Today and a reload show them', async () => {
  const { context, page, errors } = await phone();
  await page.goto(`${BASE}/#/log/cardio1`);
  const p = visible(page);
  assert.equal(await p.getByRole('button', { name: 'Incline walk', exact: true }).getAttribute('aria-pressed'), 'true');
  assert.equal(await stepperValue(p, 'Minutes'), '20');
  assert.equal(await stepperValue(p, 'Incline'), '8');
  assert.equal(await stepperValue(p, 'Speed'), '3');
  assert.equal(await p.getByRole('textbox', { name: /^Level/ }).count(), 0); // a walk has no level
  await p.getByRole('button', { name: 'Done', exact: true }).click();
  await p.locator('.hr-chip--done').waitFor();
  assert.match(await p.innerText(), /20 min · incline 8 · 3 mph/);
  await page.reload();
  await page.waitForSelector('.pager-count');
  await visible(page).locator('.hr-chip--done').waitFor();
  await page.getByRole('link', { name: 'Today' }).click();
  assert.match(await page.locator('.hr-exrow', { hasText: 'Incline walk' }).innerText(), /20 min · incline 8 · 3 mph/);
  await context.close();
  assert.deepEqual(errors, []);
});

test('cardio: switch the type and adjust the steppers; a bike shows level, the values are kept offline', async () => {
  const { context, page, errors } = await phone();
  await page.goto(`${BASE}/#/log/cardio1`);
  const p = visible(page);
  await p.getByRole('button', { name: 'Air bike', exact: true }).click();
  assert.equal(await p.getByRole('textbox', { name: /^Incline/ }).count(), 0);
  await p.getByRole('button', { name: 'More minutes' }).click();
  await p.getByRole('button', { name: 'More minutes' }).click();
  await p.getByRole('button', { name: 'More level' }).click(); // from empty: 1
  await p.getByRole('textbox', { name: /^Level/ }).fill('7');
  await p.getByRole('textbox', { name: /^Level/ }).press('Enter'); // a typed value counts too
  await p.getByRole('textbox', { name: /^Level/ }).blur();
  assert.equal(await stepperValue(p, 'Minutes'), '22');
  await p.getByRole('button', { name: 'Done', exact: true }).click();
  await page.reload();
  await page.waitForSelector('.pager-count');
  assert.equal(await visible(page).getByRole('button', { name: 'Air bike', exact: true }).getAttribute('aria-pressed'), 'true');
  assert.equal(await stepperValue(visible(page), 'Level'), '7');
  await page.getByRole('link', { name: 'Today' }).click();
  assert.match(await page.locator('.hr-exrow', { hasText: 'Incline walk' }).innerText(), /Air bike · 22 min · level 7/);
  await context.close();
  assert.deepEqual(errors, []);
});

test('cardio: Skip and Undo skip, with no dialog', async () => {
  const { context, page, errors } = await phone();
  await page.goto(`${BASE}/#/log/cardio1`);
  const p = visible(page);
  await p.getByRole('button', { name: 'Skip Incline walk' }).click();
  assert.equal(await page.getByRole('dialog').count(), 0);
  await p.locator('.hr-chip', { hasText: 'Skipped' }).waitFor();
  await p.getByRole('button', { name: 'Undo skip Incline walk' }).click();
  assert.match(await p.innerText(), /Not logged yet/);
  await context.close();
  assert.deepEqual(errors, []);
});

// ---------- Progress charts ----------

test('chart headline: the latest value until a point is tapped; the change line compares first to last', async () => {
  const { context, page, errors } = await phone();
  await page.goto(`${BASE}/#/progress`);
  await page.getByRole('tab', { name: 'Weight' }).click();
  const value = page.locator('.readout__value');
  const detail = page.locator('.readout__detail');
  const change = page.locator('.readout__change');
  assert.match(await detail.innerText(), /^Latest · /);
  const latest = await value.innerText();
  const before = await change.innerText();
  assert.match(before, /^(▲ Up|▼ Down|No change)/);
  assert.match(before, /from first to last/);
  await page.locator('svg.hr-chart circle.chart-hit').first().click({ force: true });
  assert.match(await detail.innerText(), /^Selected · /);
  assert.notEqual(await value.innerText(), latest);
  assert.equal(await change.innerText(), before); // still first to last
  await context.close();
  assert.deepEqual(errors, []);
});

test('Lift tab: no chart and no view toggle, just Your lifts, most recent first, in words', async () => {
  const { context, page, errors } = await phone();
  await page.goto(`${BASE}/#/progress`);
  await page.getByRole('tab', { name: 'Lift' }).click();
  assert.equal(await page.locator('.chart-panel svg.hr-chart').count(), 0);
  assert.equal(await page.getByRole('button', { name: '% gain' }).count(), 0);
  assert.equal(await page.getByRole('button', { name: 'Pounds' }).count(), 0);
  await page.getByRole('button', { name: 'Year', exact: true }).click();
  const rows = page.locator('.lift-row');
  const names = await rows.locator('.option-name').allInnerTexts();
  assert.equal(names[0], 'Assisted Pull-up'); // logged today in the demo
  assert.ok(names.includes('Lat Pulldown') && names.includes('Hammer Curl'));
  assert.match(await rows.first().innerText(), /lower is better/);
  assert.match(await rows.first().innerText(), /One session/);
  const lat = rows.filter({ hasText: 'Lat Pulldown' });
  assert.match(await lat.innerText(), /▲ Up [\d.]+ lb/); // a word and an arrow, not color alone
  assert.match(await lat.innerText(), /PR/);
  assert.match(await lat.locator('svg.sparkline').getAttribute('aria-label'), /^Lat Pulldown: \d+ sessions, from/);
  await context.close();
  assert.deepEqual(errors, []);
});

test('Lift tab: lifts grouped by region with counts; PR regions and the most recent start open; others collapsed', async () => {
  const { context, page, errors } = await phone();
  // Today: a Hips lift (no PR, one session), then a Back lift last, so Back is the most recent.
  for (const id of ['s6', 's4']) {
    await page.goto(`${BASE}/#/log/${id}`);
    await visible(page).getByRole('button', { name: 'Log set 1', exact: true }).click();
  }
  await page.goto(`${BASE}/#/progress`);
  await page.getByRole('tab', { name: 'Lift' }).click();
  await page.getByRole('button', { name: 'Year', exact: true }).click();
  // One summary line for the period, in words.
  assert.match(await page.locator('.lift-summary').innerText(), /^\d+ PRs? · \d+ improving · \d+ flat( · \d+ down)?$/);
  const heads = page.locator('.chart-panel .region-head');
  assert.deepEqual(await heads.locator('.region-head__name').allInnerTexts(), ['Back · 4', 'Arms · 1', 'Hips · 1']); // Library order
  const head = (name) => heads.filter({ hasText: name });
  assert.equal(await head('Back').getAttribute('aria-expanded'), 'true'); // PR and most recent
  assert.equal(await head('Arms').getAttribute('aria-expanded'), 'true'); // Hammer Curl has a PR
  assert.equal(await head('Hips').getAttribute('aria-expanded'), 'false');
  assert.equal(await page.locator('.lift-row', { hasText: 'Cable Hip Abduction' }).count(), 0);
  await head('Hips').click();
  assert.equal(await head('Hips').getAttribute('aria-expanded'), 'true');
  assert.equal(await page.locator('.lift-row', { hasText: 'Cable Hip Abduction' }).count(), 1);
  await head('Back').click();
  assert.equal(await page.locator('.lift-row', { hasText: 'Lat Pulldown' }).count(), 0);
  // Month: only this month's lifts (all logged today).
  await page.getByRole('button', { name: 'Month', exact: true }).click();
  assert.equal(await page.locator('.lift-row', { hasText: 'Hammer Curl' }).count(), 0);
  await context.close();
  assert.deepEqual(errors, []);
});

test('Lift tab: tapping a lift opens its card, where its history chart is', async () => {
  const { context, page, errors } = await phone();
  await page.goto(`${BASE}/#/progress`);
  await page.getByRole('tab', { name: 'Lift' }).click();
  await page.getByRole('button', { name: 'Year', exact: true }).click();
  await page.locator('.lift-row', { hasText: 'Lat Pulldown' }).click();
  assert.equal(await page.evaluate(() => location.hash), '#/exercise/lat');
  assert.match(await page.locator('h1').first().innerText(), /Lat Pulldown/);
  assert.equal(await page.locator('svg.hr-chart').count(), 1); // the history chart lives here
  assert.equal(await page.evaluate(() => localStorage.getItem('hr-lift-one')), null); // no per-device choice
  await context.close();
  assert.deepEqual(errors, []);
});

test('Progress order: This week (tiles, then Sets per muscle group), Calendar, the measurement tabs, Records last', async () => {
  const { context, page, errors } = await phone();
  await page.goto(`${BASE}/#/progress`);
  const y = async (locator) => (await locator.first().boundingBox()).y;
  const order = [
    await y(page.locator('.week-cards')),
    await y(page.locator('#muscles-h')),
    await y(page.locator('#cal-h')),
    await y(page.getByRole('tablist', { name: 'Measurement' })),
    await y(page.locator('#records-h')),
  ];
  assert.deepEqual([...order].sort((a, b) => a - b), order, `top to bottom: ${order.join(', ')}`);
  // Sets per muscle group sits directly under the tiles: nothing else between them.
  const between = await page.evaluate(() => {
    const tiles = document.querySelector('.week-cards');
    return tiles.nextElementSibling?.querySelector('#muscles-h') ? 'muscles' : tiles.nextElementSibling?.outerHTML.slice(0, 60);
  });
  assert.equal(between, 'muscles');
  await context.close();
  assert.deepEqual(errors, []);
});

// ---------- Delete a logged set from history ----------

test('delete a set from history: no dialog, an Undo toast brings it back', async () => {
  const { context, page, errors } = await phone();
  await page.goto(`${BASE}/#/exercise/lat`);
  const past = page.locator('.session-row').filter({ hasNot: page.getByText('today') }).first();
  const before = await past.locator('.set-list__row').count();
  await past.getByRole('button', { name: /^Delete set 1:/ }).click();
  assert.equal(await page.getByRole('dialog').count(), 0);
  const toast = page.locator('.toast');
  assert.match(await toast.innerText(), /Set 1 deleted/);
  assert.equal(await past.locator('.set-list__row').count(), before - 1);
  await toast.getByRole('button', { name: 'Undo' }).click();
  assert.equal(await page.locator('.toast').count(), 0);
  assert.equal(await past.locator('.set-list__row').count(), before);
  await context.close();
  assert.deepEqual(errors, []);
});

test("deleting a session's sets removes it everywhere and PRs are worked out again, offline and after a reload", async () => {
  const { context, page, errors } = await phone();
  await page.goto(`${BASE}/#/exercise/lat`);
  // The most recent past session that holds a PR.
  const withPr = page.locator('.session-row').filter({ has: page.locator('.hr-pr') }).filter({ hasNot: page.getByText('today') }).first();
  const date = (await withPr.locator('.hr-eyebrow').first().textContent()).split(' · ')[0];
  const prRow = page.locator('.session-row').filter({ hasText: date }); // pinned by date: its PR mark goes as sets go
  const prDates = async () => (await page.locator('.session-row').filter({ has: page.locator('.hr-pr') }).locator('.hr-eyebrow').allTextContents()).join('|');
  const prsBefore = await prDates();
  while ((await prRow.getByRole('button', { name: /^Delete set/ }).count()) > 0) {
    await prRow.getByRole('button', { name: /^Delete set/ }).first().click();
  }
  const dates = async () => (await page.locator('.session-row .hr-eyebrow').allTextContents()).join('|');
  assert.ok(!(await dates()).includes(date), `${date} is gone`);
  assert.notEqual(await prDates(), prsBefore); // the PR mark moved or went
  await page.reload();
  await page.waitForSelector('.session-row');
  assert.ok(!(await dates()).includes(date), `${date} is still gone after a reload`);
  // The Lift tab follows: Lat Pulldown's year no longer has that session.
  await page.goto(`${BASE}/#/progress`);
  await page.getByRole('tab', { name: 'Lift' }).click();
  await page.getByRole('button', { name: 'Year', exact: true }).click();
  const spark = await page.locator('.lift-row', { hasText: 'Lat Pulldown' }).locator('svg.sparkline').getAttribute('aria-label');
  const n = Number(spark.match(/: (\d+) session/)[1]);
  await context.close();
  const fresh = await phone();
  await fresh.page.goto(`${BASE}/#/progress`);
  await fresh.page.getByRole('tab', { name: 'Lift' }).click();
  await fresh.page.getByRole('button', { name: 'Year', exact: true }).click();
  const full = await fresh.page.locator('.lift-row', { hasText: 'Lat Pulldown' }).locator('svg.sparkline').getAttribute('aria-label');
  assert.equal(n, Number(full.match(/: (\d+) session/)[1]) - 1); // a fresh phone still has it
  await fresh.context.close();
  assert.deepEqual(errors, []);
  assert.deepEqual(fresh.errors, []);
});

test('chart y-axes never go below 0', async () => {
  const { context, page, errors } = await phone();
  await page.goto(`${BASE}/#/progress`);
  for (const tab of ['Weight', 'Waist']) {
    await page.getByRole('tab', { name: tab }).click();
    const yTicks = await page.locator('svg.hr-chart text.hr-axis[text-anchor="end"]').allTextContents();
    assert.ok(yTicks.length >= 2, `${tab}: has y ticks`);
    assert.ok(yTicks.every((t) => Number(t) >= 0), `${tab}: ${yTicks.join(', ')}`);
  }
  await context.close();
  assert.deepEqual(errors, []);
});

// ---------- Today's set count: + Add set / Remove set (all offline) ----------

test('+ Add set adds a prefilled set for today: one tap to add, one tap to log', async () => {
  const { context, page, errors } = await phone();
  await page.goto(`${BASE}/#/log/s3`);
  const p = visible(page);
  for (const k of [1, 2, 3]) await p.getByRole('button', { name: `Log set ${k}`, exact: true }).click();
  await p.locator('.hr-chip--done').waitFor();
  const add = p.getByRole('button', { name: 'Add set' });
  const box = await add.boundingBox();
  const row = await p.locator('.hr-set').first().boundingBox();
  assert.ok(box.height >= 44 && Math.abs(box.width - row.width) < 2, '44 px tall, full width');
  await add.click();
  assert.equal(await setsText(p), '3 of 4 sets');
  assert.equal(await p.locator('.hr-chip--done').count(), 0); // open again until it is logged
  // Prefilled from the set before it: the one-tap Log is ready, not "Enter weight".
  const log = p.getByRole('button', { name: 'Log set 4', exact: true });
  const set3 = await p.locator('.hr-set').nth(2).locator('.hr-set__v').first().innerText();
  assert.equal(await p.locator('.hr-set').nth(3).locator('.hr-set__v').first().innerText(), set3);
  await log.click();
  assert.equal(await setsText(p), '4 of 4 sets');
  await p.locator('.hr-chip--done').waitFor();
  await context.close();
  assert.deepEqual(errors, []);
});

test('Remove set N takes an unlogged set off today; logged sets have no remove; one set always stays', async () => {
  const { context, page, errors } = await phone();
  await page.goto(`${BASE}/#/log/s3`);
  const p = visible(page);
  await p.getByRole('button', { name: 'Log set 1', exact: true }).click();
  assert.equal(await p.getByRole('button', { name: 'Remove set 1' }).count(), 0); // logged: use undo
  await p.getByRole('button', { name: 'Remove set 3' }).click();
  assert.equal(await setsText(p), '1 of 2 sets');
  assert.equal(await p.locator('.hr-set').count(), 2);
  // Removing the last set still to do completes the exercise.
  await p.getByRole('button', { name: 'Remove set 2' }).click();
  assert.equal(await setsText(p), '1 of 1 sets');
  await p.locator('.hr-chip--done').waitFor();
  // Undo the logged set: one unlogged set is left, and it cannot be removed.
  await p.getByRole('button', { name: /^Set 1 done, tap to undo/ }).click();
  assert.equal(await p.locator('.hr-set').count(), 1);
  assert.equal(await p.getByRole('button', { name: /^Remove set/ }).count(), 0);
  await context.close();
  assert.deepEqual(errors, []);
});

test("today's set count shows on Today and the jump sheet, and survives a reload offline", async () => {
  const { context, page, errors } = await phone();
  await page.goto(`${BASE}/#/log/s2`); // two of four sets logged in the demo
  const p = visible(page);
  await p.getByRole('button', { name: 'Remove set 4' }).click();
  await p.getByRole('button', { name: 'Remove set 3' }).click();
  await p.locator('.hr-chip--done').waitFor();
  await page.goto(`${BASE}/#/log/s5`);
  await visible(page).getByRole('button', { name: 'Add set' }).click();
  await page.reload(); // offline: from this device's copy
  await page.waitForSelector('.pager-count');
  assert.equal(await setsText(visible(page)), '0 of 4 sets');
  await page.getByRole('button', { name: /Show all exercises/ }).click();
  assert.match(await page.getByRole('dialog').innerText(), /0 of 4 sets|Not started/);
  await page.getByRole('link', { name: 'Today' }).click();
  const row = page.locator('.hr-exrow', { hasText: 'Lat Pulldown' });
  assert.match(await row.innerText(), /2 of 2 sets/);
  await row.locator('.exrow-open').click();
  await visible(page).locator('.hr-chip--done').waitFor();
  assert.equal(await page.locator('.pager-page:not([inert]) .hr-set').count(), 2);
  await context.close();
  assert.deepEqual(errors, []);
});

test("Finish workout uses today's count: an added set reopens a Done exercise, removed sets complete one", async () => {
  const { context, page, errors } = await phone();
  await page.goto(`${BASE}/#/log/s1`); // all four sets logged in the demo
  const p = visible(page);
  await p.locator('.hr-chip--done').waitFor();
  await p.getByRole('button', { name: 'Add set' }).click();
  assert.equal(await setsText(p), '4 of 5 sets');
  await p.getByRole('button', { name: 'Log set 5', exact: true }).waitFor(); // a planned set, not "extra"
  await page.goto(`${BASE}/#/log/s2`); // two of four logged
  await visible(page).getByRole('button', { name: 'Remove set 4' }).click();
  await visible(page).getByRole('button', { name: 'Remove set 3' }).click();
  await page.getByRole('link', { name: 'Today' }).click();
  const pull = (await page.locator('.hr-exrow').first().innerText()).split('\n')[0];
  assert.match(await page.locator('.hr-exrow').first().innerText(), /4 of 5 sets/);
  await page.getByRole('button', { name: 'Finish workout' }).click();
  const sheet = await page.getByRole('dialog').innerText();
  assert.ok(sheet.includes(pull), `${pull} is started and not done`);
  assert.doesNotMatch(sheet, /Lat Pulldown/); // done by its two remaining sets
  await context.close();
  assert.deepEqual(errors, []);
});

// ---------- Rest timer: Settings choice, Default rest, today's toggle (all offline) ----------

const timerShown = (page) => page.locator('.hr-timer, [role="timer"]').count();
const restMode = (page, name) => page.getByRole('radio', { name: new RegExp(`^${name}`) });

async function chooseRestMode(page, name) {
  await page.goto(`${BASE}/#/settings`);
  await restMode(page, name).click();
  assert.equal(await restMode(page, name).getAttribute('aria-checked'), 'true');
}

test('rest timer default is After every set: each set starts the countdown, the last one too', async () => {
  const { context, page, errors } = await phone();
  await page.goto(`${BASE}/#/settings`);
  assert.equal(await restMode(page, 'After every set').getAttribute('aria-checked'), 'true');
  await page.goto(`${BASE}/#/log/s4`);
  const p = visible(page);
  await p.getByRole('button', { name: 'Log set 1', exact: true }).click();
  await p.getByRole('timer').waitFor();
  await p.getByRole('button', { name: 'Log set 2', exact: true }).click();
  await p.getByRole('button', { name: 'Log set 3', exact: true }).click(); // the last planned set
  await p.locator('.hr-chip--done').waitFor();
  await p.getByRole('timer').waitFor();
  await context.close();
  assert.deepEqual(errors, []);
});

test('rest timer Off: no countdown, pill or ring anywhere, and it stays off after a reload', async () => {
  const { context, page, errors } = await phone();
  // The demo starts mid-rest; choosing Off ends that countdown too.
  await chooseRestMode(page, 'Off');
  await page.goto(`${BASE}/#/log/s2`);
  await page.waitForSelector('.pager-count');
  assert.equal(await page.locator('.hr-timer').count(), 0);
  await visible(page).getByRole('button', { name: 'Log set 3', exact: true }).click();
  await swipe(page, 300, 60);
  await visible(page).getByRole('button', { name: 'Log set 1', exact: true }).click();
  await page.waitForTimeout(300);
  assert.equal(await timerShown(page), 0);
  assert.ok(await visible(page).getByRole('button', { name: 'Rest timer off' }).isVisible());
  await page.reload();
  await page.waitForSelector('.pager-count');
  await visible(page).getByRole('button', { name: 'Log set 2', exact: true }).click();
  assert.equal(await page.locator('.hr-timer').count(), 0);
  await page.goto(`${BASE}/#/settings`);
  assert.equal(await restMode(page, 'Off').getAttribute('aria-checked'), 'true');
  await context.close();
  assert.deepEqual(errors, []);
});

test('rest timer After each exercise: no countdown between sets, one after the last planned set', async () => {
  const { context, page, errors } = await phone();
  await chooseRestMode(page, 'After each exercise');
  await page.goto(`${BASE}/#/log/s4`);
  const p = visible(page);
  for (const k of [1, 2]) {
    await p.getByRole('button', { name: `Log set ${k}`, exact: true }).click();
    await page.waitForTimeout(200);
    assert.equal(await timerShown(page), 0, `no countdown after set ${k}`);
  }
  await p.getByRole('button', { name: 'Log set 3', exact: true }).click();
  await p.locator('.hr-chip--done').waitFor();
  await p.getByRole('timer').waitFor();
  assert.match(await p.locator('.hr-timer__label').innerText(), /1:00/); // s4's own rest from the program
  // Logging on the next exercise means the rest is over.
  await swipe(page, 300, 60);
  await visible(page).getByRole('button', { name: 'Log set 1', exact: true }).click();
  await page.waitForTimeout(200);
  assert.equal(await timerShown(page), 0);
  await context.close();
  assert.deepEqual(errors, []);
});

test('rest length: the program rest when given, else Default rest (15 s steps), kept after a reload', async () => {
  const { context, page, errors } = await phone();
  await page.goto(`${BASE}/#/settings`);
  await page.getByRole('button', { name: /^Longer default rest/ }).click();
  await page.getByRole('button', { name: /^Longer default rest/ }).click(); // 90 -> 120 s
  assert.equal(await page.getByRole('textbox', { name: /^Default rest/ }).inputValue(), '120');
  await page.reload();
  await page.getByRole('textbox', { name: /^Default rest/ }).waitFor();
  assert.equal(await page.getByRole('textbox', { name: /^Default rest/ }).inputValue(), '120');
  // s6 has no rest in the program: Default rest. s3 has 90 s in the program: that.
  await page.goto(`${BASE}/#/log/s6`);
  const p6 = visible(page);
  assert.match(await p6.locator('.hr-exh__meta').innerText(), /rest 2:00/);
  await p6.getByRole('button', { name: 'Log set 1', exact: true }).click();
  assert.match(await p6.locator('.hr-timer__label').innerText(), /2:00/);
  await p6.getByRole('button', { name: 'Add 15 seconds' }).click();
  await p6.getByRole('button', { name: 'Skip', exact: true }).click();
  assert.equal(await timerShown(page), 0);
  await page.goto(`${BASE}/#/log/s3`);
  assert.match(await visible(page).locator('.hr-exh__meta').innerText(), /rest 1:30/);
  await context.close();
  assert.deepEqual(errors, []);
});

test("the pager's timer button turns rest off for today only, without changing Settings", async () => {
  const { context, page, errors } = await phone();
  await page.goto(`${BASE}/#/log/s3`);
  const toggle = visible(page).getByRole('button', { name: 'Rest timer on' });
  assert.match(await toggle.innerText(), /Timer on/);
  const box = await toggle.boundingBox();
  assert.ok(box.height >= 44 && box.width >= 44, '44 px target');
  await toggle.click(); // the demo's running countdown ends with it
  const off = visible(page).getByRole('button', { name: 'Rest timer off' });
  assert.match(await off.innerText(), /Timer off/);
  assert.equal(await timerShown(page), 0);
  await visible(page).getByRole('button', { name: 'Log set 1', exact: true }).click();
  await page.waitForTimeout(200);
  assert.equal(await timerShown(page), 0);
  // Every page shows today's state; Settings keeps its default.
  await swipe(page, 300, 60);
  assert.ok(await visible(page).getByRole('button', { name: 'Rest timer off' }).isVisible());
  await page.goto(`${BASE}/#/settings`);
  assert.equal(await restMode(page, 'After every set').getAttribute('aria-checked'), 'true');
  // Still off after a reload (offline): it is saved with today's session.
  await page.goto(`${BASE}/#/log/s3`);
  await page.reload();
  await page.waitForSelector('.pager-count');
  await visible(page).getByRole('button', { name: 'Rest timer off' }).click();
  await visible(page).getByRole('button', { name: 'Log set 2', exact: true }).click();
  await visible(page).getByRole('timer').waitFor();
  await context.close();
  assert.deepEqual(errors, []);
});

test('the timer button turns rest on for today when Settings says Off; choosing in Settings again resets today', async () => {
  const { context, page, errors } = await phone();
  await chooseRestMode(page, 'Off');
  await page.goto(`${BASE}/#/log/s3`);
  await visible(page).getByRole('button', { name: 'Rest timer off' }).click();
  await visible(page).getByRole('button', { name: 'Log set 1', exact: true }).click();
  await visible(page).getByRole('timer').waitFor(); // on today runs after every set
  await chooseRestMode(page, 'Off');
  await page.goto(`${BASE}/#/log/s3`);
  assert.ok(await visible(page).getByRole('button', { name: 'Rest timer off' }).isVisible());
  await context.close();
  assert.deepEqual(errors, []);
});

test('a stopped exercise never shows an ended state: Undo stop and logging are both there', async () => {
  const { context, page, errors } = await phone();
  await page.goto(`${BASE}/#/log/s3`);
  await stopHere(page);
  await page.reload(); // as the phone opens it later
  await page.waitForSelector('.pager-count');
  const p = visible(page);
  assert.doesNotMatch(await page.locator('body').innerText(), /has ended/i);
  await p.getByRole('button', { name: 'Undo stop' }).waitFor();
  await p.getByRole('button', { name: 'Log set 2', exact: true }).waitFor();
  assert.equal(await p.locator('.hr-stepper').count(), 2);
  await context.close();
  assert.deepEqual(errors, []);
});

test('Settings > About shows the version and the build commit', async () => {
  const { context, page, errors } = await phone();
  await page.goto(`${BASE}/#/settings`);
  assert.match(await page.locator('.about-card').innerText(), /Heavenly Restriction \d+\.\d+\.\d+ · build [0-9a-f]{7,}(\+changes)? · MIT License/);
  await context.close();
  assert.deepEqual(errors, []);
});

// ---------- Rest timer, from the clock ----------

test('the rest countdown and its ring move every second, and are right after the phone was locked', async () => {
  const { page, errors } = await phone({ prefs: (p) => p.clock.install() });
  await page.getByRole('button', { name: /^Continue: Lat Pulldown/ }).click();
  const here = visible(page);
  const logButton = here.getByRole('button', { name: /^Log set/ }).last();
  await logButton.click();
  const time = here.locator('.hr-timer__time');
  const ring = () => here.locator('.hr-timer .hr-prog').evaluate((c) => Number(c.getAttribute('stroke-dashoffset')));
  await page.clock.runFor(300);
  const seen = [];
  const rings = [];
  for (let k = 0; k < 4; k++) {
    seen.push(await time.innerText());
    rings.push(await ring());
    await page.clock.runFor(1000);
  }
  const seconds = seen.map((t) => Number(t.split(':')[0]) * 60 + Number(t.split(':')[1]));
  for (let k = 1; k < 4; k++) {
    assert.equal(seconds[k], seconds[k - 1] - 1);
    assert.ok(rings[k] > rings[k - 1]);
  }
  // Locked for 40 s: no tick runs, the clock moves on.
  await page.clock.fastForward(40_000);
  const left = (await time.innerText()).split(':').map(Number);
  assert.ok(Math.abs(left[0] * 60 + left[1] - (seconds[3] - 41)) <= 1);
  await page.clock.fastForward(10 * 60_000);
  assert.equal(await time.innerText(), 'Rest done');
  await here.getByRole('timer', { name: 'Rest done' }).waitFor();
  await here.getByRole('button', { name: 'Close' }).click();
  assert.equal(await here.locator('.hr-timer').count(), 0);
  assert.deepEqual(errors, []);
});

// ---------- Appearance ----------

const look = (page) => page.evaluate(() => [document.documentElement.dataset.theme, document.documentElement.dataset.accent]);

test('theme and accent survive the app being killed right after the change, and later reloads', async () => {
  const dir = await mkdtemp(join(tmpdir(), 'hr-profile-'));
  const options = { viewport: { width: 360, height: 780 }, colorScheme: 'dark' };
  let app;
  try {
    app = await launchProfile(dir, options);
    let page = app.context.pages()[0];
    await page.goto(`${BASE}/#/settings`); // mode 'demo' has no API: the settings screen opens offline-style
    await page.evaluate(() => localStorage.setItem('hr-demo', '1'));
    await page.reload();
    await page.getByRole('button', { name: 'Light', exact: true }).click();
    await page.getByRole('radio', { name: /^Plum/ }).click();
    await page.waitForTimeout(300);
    await app.kill();
    app = await launchProfile(dir, options);
    page = app.context.pages()[0];
    await page.goto(`${BASE}/#/settings`);
    await page.waitForFunction(() => document.documentElement.dataset.accent === 'plum');
    assert.deepEqual(await look(page), ['light', 'plum']);
    // Repaired for the next launch: applied before the app's own code runs.
    await page.route('**/assets/*.js', (route) => route.abort());
    await page.reload();
    assert.deepEqual(await look(page), ['light', 'plum']);
  } finally {
    await app?.kill();
    await rm(dir, { recursive: true, force: true, maxRetries: 10, retryDelay: 200 });
  }
});

// ---------- Travel mode ----------

const travelSwitch = (page) => page.getByRole('switch', { name: /^Travel/ });
const names = (page) => page.locator('.hr-exrow__name').allInnerTexts();

async function openMove(page, name) {
  await page.getByRole('link', { name: new RegExp(`^${name}`) }).click();
  await visible(page).getByRole('heading', { name }).waitFor();
}

test('Travel: one tap swaps the workout offline, stays on after a reload, and one tap brings the gym day back', async () => {
  const { context, page, errors } = await phone();
  const gym = await names(page);
  await travelSwitch(page).click();
  assert.equal(await travelSwitch(page).getAttribute('aria-checked'), 'true');
  assert.deepEqual((await names(page)).slice(0, 5), ['Hip Circles', 'Arm Swings', 'Ankle Rocks', 'Backpack Row', 'Bench Push-up']);
  assert.equal((await names(page)).length, 11); // no gym exercises, no cardio
  await page.getByRole('heading', { name: "Today's workout: Travel" }).waitFor();
  await page.waitForTimeout(300); // IndexedDB
  await context.setOffline(false); // the preview server serves the page itself
  await page.reload();
  await travelSwitch(page).waitFor();
  await context.setOffline(true);
  assert.equal(await travelSwitch(page).getAttribute('aria-checked'), 'true');
  await travelSwitch(page).click();
  assert.deepEqual(await names(page), gym);
  await page.getByText('2 of 4 sets').waitFor(); // the gym day's own sets were never touched
  assert.deepEqual(errors, []);
});

test('Travel: rounds log as sets, the core slot changes exercise every round, and it survives a reload', async () => {
  const { context, page, errors } = await phone();
  await travelSwitch(page).click();
  await openMove(page, 'Dead Bug');
  const here = visible(page);
  assert.deepEqual(await here.locator('.round-name').allInnerTexts(), ['Dead Bug', 'Forearm Plank', 'Side Plank']);
  await here.getByRole('button', { name: 'Log round 1', exact: true }).click(); // one tap: 0 lb, 8 reps
  await here.getByRole('heading', { name: 'Forearm Plank' }).waitFor();
  await here.getByRole('button', { name: 'Log round 2', exact: true }).click();
  await here.getByRole('heading', { name: 'Side Plank' }).waitFor();
  await here.getByRole('button', { name: 'Log round 3', exact: true }).click();
  await here.getByText('3 of 3 rounds').waitFor();
  const rows = () =>
    page.evaluate(async () => {
      const open = indexedDB.open('heavenly-restriction');
      const idb = await new Promise((ok) => (open.onsuccess = () => ok(open.result)));
      const all = idb.transaction('sets').objectStore('sets').getAll();
      return new Promise((ok) => (all.onsuccess = () => ok(all.result.filter((s) => s.slotId === 'T-6').map((s) => [s.exerciseId, s.w, s.r, s.s]))));
    });
  const expected = [['deadBug', 0, 8, null], ['forearmPlank', 0, null, 30], ['sidePlank', 0, null, 20]];
  assert.deepEqual(await rows(), expected);
  await context.setOffline(false);
  await page.reload();
  await visible(page).getByText('3 of 3 rounds').waitFor();
  assert.deepEqual((await visible(page).locator('.hr-set__v').allInnerTexts()).map((t) => t.replace(/\s+/g, ' ')), ['0lb', '8reps / side', '0lb', '30s', '0lb', '20s / side']);
  assert.deepEqual(await rows(), expected);
  assert.deepEqual(errors, []);
});

test('Travel: Next goes round the circuit, and Continue picks up at the movement whose turn it is', async () => {
  const { page, errors } = await phone();
  await travelSwitch(page).click();
  await page.getByRole('switch', { name: /^Short on time/ }).click();
  await openMove(page, 'Backpack Row');
  const order = ['Bench Push-up, round 1', 'Tempo Squat, round 1', 'Dead Bug, round 1', 'Backpack Row, round 2'];
  for (const next of order) {
    await visible(page).getByRole('button', { name: /^Log round/ }).last().click();
    await visible(page).getByRole('button', { name: `Next: ${next}` }).click();
  }
  assert.equal(await hash(page), '#/log/T-1');
  await visible(page).getByText('1 of 3 rounds').waitFor();
  await visible(page).getByRole('button', { name: /^Log round/ }).last().click();
  await page.getByRole('link', { name: 'Today', exact: true }).click();
  await page.getByRole('button', { name: 'Continue: Bench Push-up' }).waitFor();
  assert.deepEqual(errors, []);
});

test('Short on time keeps movements 1, 2, 3 and 6 only, and never hides one already started', async () => {
  const { page, errors } = await phone();
  await travelSwitch(page).click();
  const short = page.getByRole('switch', { name: /^Short on time/ });
  await short.click();
  assert.deepEqual(await names(page), ['Backpack Row', 'Bench Push-up', 'Tempo Squat', 'Dead Bug']);
  await page.getByText('0 of 4 done').waitFor();
  await short.click();
  await openMove(page, 'Reverse Snow Angel');
  await visible(page).getByRole('button', { name: 'Log round 1', exact: true }).click();
  await page.getByRole('link', { name: 'Today', exact: true }).click();
  await short.click();
  assert.deepEqual(await names(page), ['Backpack Row', 'Bench Push-up', 'Tempo Squat', 'Reverse Snow Angel', 'Dead Bug']);
  assert.deepEqual(errors, []);
});

test('Travel: the row swaps to its ranked alternative and logs under it', async () => {
  const { page, errors } = await phone();
  await travelSwitch(page).click();
  await page.getByRole('button', { name: 'Swap Backpack Row' }).click();
  await page.getByText('Your substitutions').waitFor();
  await page.getByRole('button', { name: /^Band Row/ }).click();
  await page.getByText('Swapped from Backpack Row').waitFor();
  await openMove(page, 'Band Row');
  assert.deepEqual(errors, []);
});

test('Travel screens fit 360 px with no sideways scroll, in both themes', async () => {
  const { page, errors } = await phone();
  await travelSwitch(page).click();
  const fits = () => page.evaluate(() => document.documentElement.scrollWidth <= 360 && [...document.querySelectorAll('.app button, .app a')].every((b) => b.closest('[inert]') || b.getBoundingClientRect().right <= 361));
  for (const colorScheme of ['dark', 'light']) {
    await page.emulateMedia({ colorScheme });
    assert.ok(await fits(), `Today, ${colorScheme}`);
  }
  await openMove(page, 'Dead Bug');
  assert.ok(await fits(), 'the rotating page');
  assert.deepEqual(errors, []);
});

test('Interval timer: off by default, ticks, is right after a locked screen and a reload, and pauses', async () => {
  const { context, page, errors } = await phone({ prefs: (p) => p.clock.install() });
  await travelSwitch(page).click();
  await openMove(page, 'Backpack Row');
  const here = visible(page);
  const pill = here.locator('.interval');
  assert.equal(await pill.count(), 0);
  await here.getByRole('button', { name: /^Interval timer, 40 seconds work, 20 seconds rest, off/ }).click();
  await here.getByRole('button', { name: 'Start the interval timer' }).click();
  await page.clock.runFor(300);
  await pill.getByText('Get ready · round 1').waitFor();
  await page.clock.runFor(5000);
  await pill.getByText('Work · round 1').waitFor();
  const secs = async () => {
    const [m, s] = (await pill.locator('.hr-timer__time').innerText()).split(':').map(Number);
    return m * 60 + s;
  };
  const before = await secs();
  await page.clock.runFor(1000);
  assert.equal(await secs(), before - 1);
  // The screen is locked for 70 s: 40 work + 20 rest, then well into the second movement.
  await page.clock.fastForward(70_000);
  await pill.getByText('Now: Bench Push-up').waitFor();
  const left = await secs();
  assert.ok(left >= 25 && left <= 31, `${left}`);
  await here.getByRole('button', { name: 'Pause the interval timer' }).click();
  await page.clock.fastForward(60_000);
  assert.ok(Math.abs((await secs()) - left) <= 1);
  await here.getByRole('button', { name: 'Resume the interval timer' }).click();
  await page.clock.runFor(1000);
  assert.ok((await secs()) < left);
  await context.setOffline(false);
  await page.reload();
  await visible(page).locator('.interval').getByText(/Bench Push-up/).waitFor();
  assert.deepEqual(errors, []);
});

test('Interval timer: logging goes on to the next movement and starts no rest countdown', async () => {
  const { page, errors } = await phone();
  await travelSwitch(page).click();
  await openMove(page, 'Backpack Row');
  await visible(page).getByRole('button', { name: /^Interval timer,/ }).click();
  await visible(page).getByRole('button', { name: 'Start the interval timer' }).click();
  await visible(page).getByRole('button', { name: 'Log round 1', exact: true }).click();
  await visible(page).getByRole('heading', { name: 'Bench Push-up' }).waitFor();
  assert.equal(await visible(page).locator('.hr-timer').count(), 1); // the interval timer only
  await visible(page).getByRole('button', { name: 'End the interval timer' }).click();
  await visible(page).getByRole('button', { name: 'Log round 1', exact: true }).click();
  await visible(page).getByText('Rest · 0:20').waitFor(); // and the rest timer is back
  assert.deepEqual(errors, []);
});

test('Travel sets are marked travel on the calendar and the card, and are never a PR', async () => {
  const { page, errors } = await phone();
  await travelSwitch(page).click();
  await openMove(page, 'Backpack Row');
  const here = visible(page);
  await here.getByRole('textbox', { name: /weight/i }).fill('200');
  await here.getByRole('button', { name: 'Log round 1', exact: true }).click();
  await here.getByText('1 of 3 rounds').waitFor();
  assert.equal(await page.locator('.hr-set--pr, .hr-pr').count(), 0);
  await page.goto(`${BASE}/#/exercise/backpackRow`);
  const rows = page.locator('.session-row');
  await rows.first().waitFor();
  assert.equal(await rows.count(), 3);
  for (const row of await rows.all()) await row.getByText('Travel', { exact: true }).waitFor();
  await page.goto(`${BASE}/#/progress`);
  await page.locator('.hr-day--today[aria-label*="travel workout"]').waitFor();
  await page.getByText('Travel workout', { exact: true }).waitFor(); // the legend
  await page.getByRole('tab', { name: 'Lift' }).click();
  assert.equal(await page.locator('.lift-row', { hasText: 'Backpack Row' }).count(), 0);
  assert.deepEqual(errors, []);
});

// ---------- Add an exercise to today ----------

const addSheet = (page) => page.getByRole('dialog', { name: 'Add exercise' });

async function addFromToday(page, name) {
  await page.getByRole('button', { name: 'Add exercise' }).click();
  await addSheet(page).getByRole('searchbox').fill(name);
  await addSheet(page).getByRole('button', { name: new RegExp(`^${name}`) }).click();
  await addSheet(page).waitFor({ state: 'detached' });
}

test('Add exercise on Today: joins the list before cardio, is logged offline and survives a reload', async () => {
  const { context, page, errors } = await phone();
  await addFromToday(page, 'Leg Press');
  const list = await names(page);
  assert.equal(list.at(-2), 'Leg Press'); // then cardio
  await page.getByText('Added today', { exact: true }).waitFor();
  await page.locator('.hr-exrow', { hasText: 'Leg Press' }).locator('.exrow-open').click();
  const here = visible(page);
  await here.getByText('0 of 1 sets').waitFor(); // as many as last time
  await here.getByRole('button', { name: 'Add set' }).click();
  await here.getByRole('button', { name: 'Log set 1', exact: true }).click(); // last time's 230 x 12
  await here.getByText('1 of 2 sets').waitFor();
  assert.equal(await here.getByRole('button', { name: /^Remove Leg Press/ }).count(), 0);
  await page.waitForTimeout(300);
  await context.setOffline(false);
  await page.reload();
  await visible(page).getByText('1 of 2 sets').waitFor();
  assert.deepEqual((await visible(page).locator('.hr-set--done .hr-set__v').allInnerTexts()).map((t) => t.replace(/\s+/g, ' ')), ['230lb', '12reps']);
  assert.deepEqual(errors, []);
});

test('Add exercise in the pager: the last page before cardio; 3 sets the first time; Remove while nothing is logged', async () => {
  const { page, errors } = await phone();
  await page.goto(`${BASE}/#/log/s6`);
  await page.getByRole('button', { name: 'Next exercise' }).click();
  assert.equal(await hash(page), '#/log/add');
  assert.equal(await count(page), 'Add');
  await visible(page).getByRole('button', { name: 'Add exercise' }).click();
  await addSheet(page).getByRole('searchbox').fill('band row');
  await addSheet(page).getByRole('button', { name: /^Band Row/ }).click();
  assert.equal(await hash(page), '#/log/A-1');
  assert.equal(await count(page), '7 of 8');
  await visible(page).getByText('0 of 3 sets').waitFor();
  await visible(page).getByRole('button', { name: 'Remove Band Row from today' }).click();
  await page.waitForFunction(() => document.querySelector('.pager-count').innerText === 'Add');
  await page.getByRole('link', { name: 'Today', exact: true }).click();
  assert.equal((await names(page)).includes('Band Row'), false);
  // And from Today's own row.
  await addFromToday(page, 'Band Row');
  await page.getByRole('button', { name: 'Remove Band Row from today' }).click();
  assert.equal((await names(page)).includes('Band Row'), false);
  assert.deepEqual(errors, []);
});

test('Add exercise hides what today already has, and excluded ones', async () => {
  const { page, errors } = await phone();
  await page.getByRole('button', { name: 'Add exercise' }).click();
  const box = addSheet(page).getByRole('searchbox');
  await box.fill('lat pulldown');
  await addSheet(page).getByText('No exercise matches.').waitFor();
  await box.fill('');
  await addSheet(page).getByRole('button', { name: /^Back/ }).waitFor(); // regions
  assert.deepEqual(errors, []);
});

// ---------- Switch today's workout ----------

async function switchTo(page, name) {
  await page.getByRole('button', { name: 'Menu' }).click();
  await page.getByRole('dialog', { name: 'Menu' }).getByRole('button', { name }).click();
  await page.getByRole('dialog').waitFor({ state: 'detached' });
}

test("Switch today's workout: another day's plan offline, kept after a reload, and back with nothing lost", async () => {
  const { context, page, errors } = await phone();
  const own = await names(page);
  await switchTo(page, /^Wednesday/);
  await page.getByRole('heading', { name: "Wednesday's workout · switched" }).waitFor();
  assert.deepEqual(await names(page), ['Goblet Box Squat', 'Leg Press', 'Dumbbell Romanian Deadlift', 'Standing Calf Raise', 'Bike']);
  await page.getByRole('button', { name: 'Mark Bike done' }).click();
  await page.locator('.hr-exrow', { hasText: 'Leg Press' }).locator('.exrow-open').click();
  assert.equal(await hash(page), '#/log/D2-2');
  await visible(page).getByRole('button', { name: 'Log set 1', exact: true }).click();
  await visible(page).getByText('1 of 3 sets').waitFor();
  await page.waitForTimeout(300);
  await context.setOffline(false);
  await page.reload();
  await visible(page).getByText('1 of 3 sets').waitFor();
  await context.setOffline(true);
  await page.getByRole('link', { name: 'Today', exact: true }).click();
  await page.getByRole('heading', { name: "Wednesday's workout · switched" }).waitFor();
  await page.getByRole('button', { name: 'Bike done, tap to undo' }).waitFor();
  await switchTo(page, /^Friday/);
  await page.getByRole('heading', { name: "Today's workout: Pull A" }).waitFor();
  assert.deepEqual(await names(page), own);
  await page.getByText('2 of 4 sets').waitFor(); // logged before switching
  await switchTo(page, /^Wednesday/);
  await page.getByText('1 of 3 sets').waitFor();
  assert.deepEqual(errors, []);
});

test('Switching to Travel is for today only; a day picked while Travel is on wins for today', async () => {
  const { page, errors } = await phone();
  await switchTo(page, /^Travel/);
  await page.getByRole('heading', { name: 'Travel workout · switched' }).waitFor();
  const setting = () =>
    page.evaluate(async () => {
      const open = indexedDB.open('heavenly-restriction');
      const idb = await new Promise((ok) => (open.onsuccess = () => ok(open.result)));
      const get = idb.transaction('prefs').objectStore('prefs').get('account');
      return new Promise((ok) => (get.onsuccess = () => ok(!!get.result?.value.travel)));
    });
  assert.equal(await setting(), false);
  await travelSwitch(page).click(); // off
  await page.getByRole('heading', { name: "Today's workout: Pull A" }).waitFor();
  await travelSwitch(page).click(); // on until switched off
  await page.getByRole('heading', { name: "Today's workout: Travel" }).waitFor();
  await switchTo(page, /^Monday/);
  await page.getByRole('heading', { name: "Monday's workout · switched" }).waitFor();
  await page.waitForTimeout(200);
  assert.equal(await setting(), true);
  assert.equal(await travelSwitch(page).getAttribute('aria-checked'), 'false');
  assert.deepEqual(errors, []);
});

test("Today's menu leads to Settings, and an added exercise follows a switch", async () => {
  const { page, errors } = await phone();
  await addFromToday(page, 'Leg Press');
  await switchTo(page, /^Monday/);
  assert.deepEqual((await names(page)).slice(-2), ['Leg Press', 'Bike']);
  await page.getByRole('button', { name: 'Menu' }).click();
  await page.getByRole('dialog').getByRole('link', { name: 'Settings' }).click();
  await page.getByRole('heading', { name: 'Settings' }).waitFor();
  assert.equal(await page.getByRole('dialog').count(), 0);
  assert.deepEqual(errors, []);
});

// ---------- Real mode: sync, and opening on data an older version left ----------

// The app against a made-up API answered here: nothing leaves the browser. `refuse`: dates whose
// session state the server answers with a 422. `writes`: every write it accepted, 'METHOD /path'. `broken`: the program lacks its exercise's details.
// `profile`: a context that outlives a restart; `writes` and `net` then carry on from the last one.
async function realPhone({ refuse = [], broken = false, profile = null, writes = [], net = { down: false } } = {}) {
  const context = profile ?? (await browser.newContext({ viewport: { width: 360, height: 780 } }));
  await context.addInitScript(() => delete Navigator.prototype.serviceWorker); // it would answer instead of the routes below
  const page = await context.newPage();
  await page.clock.setFixedTime(new Date('2026-12-04T18:00:00')); // the day 0.7.0 came out
  const errors = [];
  const puts = [];
  page.on('pageerror', (e) => errors.push(e.message));
  const names = { 1: 'Made-up Row', 2: 'Made-up Primer', 3: 'Made-up Hip Primer', 4: 'Made-up Recovery' };
  const exercises = Object.fromEntries(
    Object.entries(names).map(([id, name]) => [
      id,
      { id: Number(id), name, region: 'Back', muscle: 'Lats', last: [], swaps: [], same: [], pinned: [], routine: id !== '1' },
    ]),
  );
  const item = (key, block, id) => ({
    key, block, exercise_id: id, code: key, loggable: false, optional: false, sets_text: '1 round', measure: 'reps', display_name: names[id],
  });
  const lift = { ...item('1', 'main', 1), loggable: true, sets_min: 3, sets_max: 3, sets_text: '3', target_min: 8, target_max: 10, target_text: '8-10' };
  // The warm-up is two items now; it was one when the workout was saved.
  const slots = [item('WU', 'warmup', 2), item('WU.2', 'warmup', 3), lift, item('CD', 'cooldown', 4)];
  const day = { key: 'd', weekday: 4, name: 'Made-up day', notes: [] };
  const cardio = [{ mode: 'Bike', minutes_min: 20, minutes_max: 20, settings: {} }];
  const replies = {
    '/api/auth/status': { authenticated: true, setup_required: false },
    '/api/today': { version: 'v1', day, slots, cardio, travel: null, exercises: broken ? {} : exercises, session: null },
    '/api/plans': { days: [{ ...day, slots, cardio }], exercises },
    '/api/exercises': { exercises: [] },
    '/api/progress': {
      lifting_weekdays: [0, 2, 4], calendar: {}, week: [], durations: {}, records: [], pr_days: [], muscle_sets: [], lifts: [],
      cardio: { target: 100, week: ['M', 'T', 'W', 'T', 'F', 'S', 'S'].map((d) => [d, 0, null]), month: [], year: [] }, body_entries: [],
    },
    '/api/exercises/1': {
      ...exercises[1],
      sessions: [{ date: '2026-12-01', sets: [{ weight_lb: 50, reps: 10, seconds: null, client_id: 'old/1/0' }], stop: null }],
    },
  };
  await context.route('**/api/**', (route) => {
    const request = route.request();
    const { pathname } = new URL(request.url());
    if (net.down) return route.abort();
    if (request.method() === 'PUT') puts.push({ pathname, body: request.postDataJSON() });
    if (refuse.some((date) => pathname.endsWith(date))) return route.fulfill({ status: 422, json: { detail: 'no' } });
    if (request.method() !== 'GET') writes.push(`${request.method()} ${pathname}`);
    return route.fulfill({ json: replies[pathname] ?? {} });
  });
  const sent = (date) => puts.filter((p) => p.pathname === `/api/sessions/${date}`);
  const until = async (ok) => {
    for (let k = 0; k < 50 && !ok(); k++) await page.waitForTimeout(100);
    assert.ok(ok());
  };
  // Session rows as 0.6.2 wrote them, put on the phone before the app starts again.
  const seed = async (rows) => {
    await page.goto(`${BASE}/#/settings`);
    await page.getByRole('heading', { name: 'Settings' }).waitFor();
    await page.waitForTimeout(300);
    await page.goto(`${BASE}/manifest.webmanifest`); // same origin, app not running
    await page.evaluate(async (list) => {
      const open = indexedDB.open('heavenly-restriction-live');
      const idb = await new Promise((ok) => (open.onsuccess = () => ok(open.result)));
      const tx = idb.transaction(['sessions', 'prefs'], 'readwrite');
      tx.objectStore('prefs').clear();
      for (const row of list) tx.objectStore('sessions').put(row);
      await new Promise((ok) => (tx.oncomplete = ok));
      idb.close();
    }, rows);
  };
  const stored = (date) =>
    page.evaluate(async (d) => {
      const open = indexedDB.open('heavenly-restriction-live');
      const idb = await new Promise((ok) => (open.onsuccess = () => ok(open.result)));
      const get = idb.transaction('sessions').objectStore('sessions').get(d);
      return new Promise((ok) => (get.onsuccess = () => ok(get.result)));
    }, date);
  return { context, page, errors, sent, until, seed, stored, writes, net };
}

// A finished day as 0.6.2 left it: Done and Skip, a swap, cardio, times and Finish, never sent.
const oldDay = (date, more = {}) => ({
  date,
  program: 'v1/d',
  order: ['WU', '1', 'CD'],
  gear: { Bands: true },
  finished: true,
  restToday: null,
  startedAt: `${date}T17:00:00.000Z`,
  finishedAt: `${date}T18:00:00.000Z`,
  cardio: { cardio1: 'done' },
  cardioLog: { cardio1: { type: 'air_bike', minutes: 20, incline: null, mph: null, level: null } },
  slots: {
    WU: { status: 'done', swappedTo: null, doneAs: null, later: false, planned: null },
    1: { status: 'done', swappedTo: 1, doneAs: 1, later: false, planned: 4 },
    CD: { status: 'skipped', swappedTo: null, doneAs: null, later: false, planned: null },
  },
  rest: { running: false, endsAt: 0, total: 0 },
  ...more,
});

test("the day's state reaches the server as it changes", async () => {
  const { page, errors, sent, until } = await realPhone();
  await page.goto(`${BASE}/#/`);
  await page.getByRole('button', { name: 'Mark Bike done' }).click();
  await until(() => sent('2026-12-04').some((p) => p.body.cardio.cardio1 === 'done'));
  assert.deepEqual(errors, []);
});

// 0.7.0 opened as a blank page here: the new warm-up item went after the cool-down.
for (const [what, order] of [
  ['as 0.6.2 saved it', ['WU', '1', 'CD']],
  ['as 0.7.0 saved it again', ['WU', '1', 'CD', 'WU.2']],
]) {
  test(`Today opens on a workout saved before the program changed, ${what}`, async () => {
    const { page, errors, sent, until, seed, stored } = await realPhone();
    await seed([oldDay('2026-12-04', { order }), oldDay('2026-12-03'), oldDay('2026-12-02', { finished: false, startedAt: null, cardio: {}, slots: {} })]);
    await page.goto(`${BASE}/#/`);
    await page.waitForSelector('.hr-exrow');
    assert.deepEqual((await names(page)).slice(0, 3), ['Made-up Primer', 'Made-up Hip Primer', 'Made-up Row']);
    await until(() => sent('2026-12-03').length === 1 && sent('2026-12-04').length >= 1);
    for (const date of ['2026-12-03', '2026-12-04']) {
      const { body } = sent(date).at(-1);
      assert.equal(body.finished, true);
      assert.equal(body.started_at, `${date}T17:00:00.000Z`);
      assert.equal(body.cardio_log.cardio1.minutes, 20);
      assert.deepEqual([body.slots['1'].swapped_to, body.slots['1'].planned_sets, body.slots.CD.status], [1, 4, 'skipped']);
    }
    assert.equal(sent('2026-12-02').length, 0); // nothing done that day
    await page.waitForTimeout(300);
    await page.reload();
    await page.waitForSelector('.hr-exrow');
    await page.waitForTimeout(500);
    assert.equal(sent('2026-12-03').length, 1); // once
    assert.deepEqual(await stored('2026-12-03'), oldDay('2026-12-03')); // the phone's copy is untouched
    assert.deepEqual(errors, []);
  });
}

test('a refused or unreadable old day never blocks the app: it opens, says so, keeps the day and tries again', async () => {
  const { page, errors, sent, until, seed, stored } = await realPhone({ refuse: ['2026-12-02'] });
  const odd = { date: '2026-12-01', order: 5, slots: { 1: null }, finished: true };
  await seed([oldDay('2026-12-02'), oldDay('2026-12-03'), odd]);
  await page.goto(`${BASE}/#/`);
  await page.waitForSelector('.hr-exrow');
  await page.getByText(/Sync problem · \d+ kept on this phone/).waitFor();
  await until(() => sent('2026-12-03').length === 1); // the good one still goes
  assert.deepEqual(await stored('2026-12-02'), oldDay('2026-12-02'));
  assert.deepEqual(await stored('2026-12-01'), odd);
  await page.reload();
  await until(() => sent('2026-12-02').length === 2);
  assert.equal(sent('2026-12-03').length, 1);
  assert.deepEqual(errors, []);
});

test('a screen that cannot be drawn shows a message and the menu, not a blank page', async () => {
  const { page, errors } = await realPhone({ broken: true });
  await page.goto(`${BASE}/#/`);
  await page.getByRole('heading', { name: "This screen couldn't open" }).waitFor();
  await page.getByRole('link', { name: 'Library' }).click();
  await page.getByRole('heading', { name: 'Exercise library' }).waitFor();
  assert.deepEqual(errors, []);
});

// Each kind of change, made on the real screens. `sent`: the write that must reach the server.
const CHANGES = {
  set: {
    sent: /^POST .*\/sets$/,
    at: '#/log/1',
    shown: (page) => visible(page).getByRole('button', { name: /^Set 1 done/ }).isVisible(),
    async make(page) {
      await page.evaluate(() => (location.hash = '#/log/1'));
      const boxes = visible(page).getByRole('textbox');
      await boxes.first().fill('50');
      await boxes.nth(1).fill('10');
      await visible(page).getByRole('button', { name: /^Log set 1/ }).last().click();
    },
  },
  undo: {
    sent: /^DELETE .*\/sessions\/.*\/sets\//,
    at: '#/log/1',
    shown: async (page) => !(await visible(page).getByRole('button', { name: /^Set 1 done/ }).isVisible()),
    async make(page) {
      await page.evaluate(() => (location.hash = '#/log/1'));
      await visible(page).getByRole('button', { name: /^Set 1 done.*tap to undo$/ }).click();
    },
  },
  stop: {
    sent: /^POST .*\/stops$/,
    at: '#/log/1',
    shown: (page) => visible(page).getByRole('button', { name: 'Undo stop' }).isVisible(),
    async make(page) {
      await page.evaluate(() => (location.hash = '#/log/1'));
      await stopHere(page);
    },
  },
  unstop: {
    sent: /^DELETE .*\/stops\//,
    at: '#/log/1',
    shown: async (page) => !(await visible(page).getByRole('button', { name: 'Undo stop' }).isVisible()),
    async make(page) {
      await page.evaluate(() => (location.hash = '#/log/1'));
      await visible(page).getByRole('button', { name: 'Undo stop' }).click();
    },
  },
  state: {
    sent: /^PUT \/api\/sessions\//,
    at: '#/',
    shown: async (page) => !(await page.getByRole('button', { name: 'Mark Bike done' }).isVisible()),
    make: (page) => page.getByRole('button', { name: 'Mark Bike done' }).click(),
  },
  prefs: {
    sent: /^PUT \/api\/settings$/,
    at: '#/settings',
    shown: (page) => page.getByRole('radio', { name: /^After each exercise/, checked: true }).isVisible(),
    async make(page) {
      await page.evaluate(() => (location.hash = '#/settings'));
      await page.getByRole('radio', { name: /^After each exercise/ }).click();
    },
  },
  metric: {
    sent: /^PUT \/api\/body-metrics\//,
    at: '#/progress',
    shown: (page) => page.locator('.readout__value', { hasText: '180' }).isVisible(),
    async make(page) {
      await page.evaluate(() => (location.hash = '#/progress'));
      await page.getByRole('tab', { name: 'Weight' }).click();
      await page.getByRole('button', { name: 'Log weight and waist' }).first().click();
      await page.getByRole('textbox', { name: 'Bodyweight in pounds' }).fill('180');
      await page.getByRole('textbox', { name: 'Bodyweight in pounds' }).blur();
      await page.getByRole('dialog').getByRole('button', { name: /^Save/ }).click();
    },
  },
  'delete-set': {
    sent: /^DELETE \/api\/sets\//,
    at: '#/exercise/1',
    shown: async (page) => !(await page.getByRole('button', { name: /^Delete set 1:/ }).isVisible()),
    async make(page) {
      await page.evaluate(() => (location.hash = '#/exercise/1'));
      await page.getByRole('button', { name: /^Delete set 1:/ }).click();
    },
  },
};

// Opens the app once with a connection, so every screen the changes need also opens without one.
async function visitAll(page) {
  await page.goto(`${BASE}/#/`);
  await page.waitForSelector('.hr-exrow');
  await page.evaluate(() => (location.hash = '#/exercise/1'));
  await page.getByRole('button', { name: /^Delete set 1:/ }).waitFor();
  await page.evaluate(() => (location.hash = '#/progress'));
  await page.getByRole('button', { name: 'Log weight and waist' }).first().waitFor();
  await page.evaluate(() => (location.hash = '#/'));
}

// Goes to the screen a change is made on, and waits for it to show the change (or not to).
const anchors = { '#/log/1': '.pager-page:not([inert]) .hr-exh', '#/': '.hr-exrow', '#/settings': '[role=radio]', '#/progress': '.period-title', '#/exercise/1': '.stat-row' };
async function expectShown(page, change, kind, want) {
  await page.evaluate((to) => (location.hash = to), change.at);
  await page.locator(anchors[change.at]).first().waitFor();
  for (let k = 0; k < 40 && (await change.shown(page)) !== want; k++) await page.waitForTimeout(50);
  assert.equal(await change.shown(page), want, `${kind}: ${want ? 'made, but not shown' : 'shown, but not made'}`);
}

async function waiting(page, kind) {
  await page.evaluate(() => (location.hash = '#/'));
  await page.locator('.save-status').waitFor();
  await page.waitForTimeout(300);
  assert.match(await page.locator('.save-status').innerText(), /[1-9]\d* waiting/, `${kind}: unsent, but not shown as waiting`);
}

const saved = (page) => page.locator('.save-status').getByText('Saved', { exact: true }).waitFor();
const online = (page) => page.evaluate(() => window.dispatchEvent(new Event('online')));

test('a change of any kind never looks saved before the server has it', async () => {
  assert.deepEqual(Object.keys(CHANGES).sort(), [...CHANGE_KINDS].sort());
  const { page, errors, until, writes, net } = await realPhone();
  await visitAll(page);
  for (const [kind, change] of Object.entries(CHANGES)) {
    await saved(page);
    net.down = true;
    const before = writes.length;
    await change.make(page);
    await waiting(page, kind);
    assert.equal(writes.length, before);
    net.down = false;
    if (kind === 'delete-set') await page.waitForTimeout(5200); // its Undo window
    await online(page);
    await until(() => writes.slice(before).some((w) => change.sent.test(w)));
  }
  await saved(page);
  assert.deepEqual(errors, []);
});

test('a change of any kind made without a connection survives the app being killed, and is then sent', async () => {
  const dir = await mkdtemp(join(tmpdir(), 'hr-unsent-'));
  const options = { viewport: { width: 360, height: 780 } };
  const writes = [];
  const net = { down: false };
  let app;
  const start = async () => {
    app = await launchProfile(dir, options);
    return realPhone({ profile: app.context, writes, net });
  };
  try {
    let phone = await start();
    await visitAll(phone.page);
    for (const [kind, change] of Object.entries(CHANGES)) {
      await saved(phone.page);
      net.down = true;
      const before = writes.length;
      await change.make(phone.page);
      for (let k = 0; k < 200 && !(await change.shown(phone.page)); k++) await phone.page.waitForTimeout(10);
      assert.ok(await change.shown(phone.page), kind);
      await app.kill(); // the moment it shows, with no time to finish anything
      phone = await start();
      await phone.page.goto(`${BASE}/#/`);
      await waiting(phone.page, kind);
      await expectShown(phone.page, change, kind, true);
      assert.equal(writes.length, before);
      net.down = false;
      await online(phone.page);
      await phone.until(() => writes.slice(before).some((w) => change.sent.test(w)));
      await phone.page.evaluate(() => (location.hash = '#/'));
      await saved(phone.page);
      assert.deepEqual(phone.errors, []);
    }
  } finally {
    await app?.kill();
    await rm(dir, { recursive: true, force: true, maxRetries: 10, retryDelay: 200 });
  }
});

test('a change of any kind that cannot be stored is not made, and blocks with a message until answered', async () => {
  const { context, page, errors, until, writes } = await realPhone();
  await context.addInitScript(() => {
    for (const name of ['add', 'put']) {
      const real = IDBObjectStore.prototype[name];
      IDBObjectStore.prototype[name] = function (...args) {
        if (window.full) throw new DOMException('full', 'QuotaExceededError');
        return real.apply(this, args);
      };
    }
  });
  const problem = page.getByRole('dialog', { name: 'Not saved' });
  await visitAll(page);
  for (const [kind, change] of Object.entries(CHANGES)) {
    await saved(page);
    const before = writes.length;
    await page.evaluate(() => (window.full = true));
    await change.make(page);
    await problem.waitFor();
    assert.equal(await change.shown(page), false, `${kind}: shown, but not stored`);
    await page.keyboard.press('Escape'); // not a way past it
    await problem.getByRole('button', { name: 'Try again' }).click();
    await problem.waitFor(); // still no room
    await page.evaluate(() => (window.full = false));
    if (kind === 'set') {
      await problem.getByRole('button', { name: 'Continue without it' }).click();
      await problem.waitFor({ state: 'detached' });
      await expectShown(page, change, kind, false);
      assert.equal(await visible(page).getByRole('textbox').first().inputValue(), '50'); // what was typed is kept
      assert.equal(writes.length, before);
      await change.make(page);
    } else {
      await problem.getByRole('button', { name: 'Try again' }).click();
      await problem.waitFor({ state: 'detached' });
    }
    await expectShown(page, change, kind, true);
    await until(() => writes.slice(before).some((w) => change.sent.test(w)));
    await page.evaluate(() => (location.hash = '#/'));
  }
  assert.deepEqual(errors, []);
});

test('nothing shows as done while it is still being stored; a long wait says so', async () => {
  const { page, errors, until, writes } = await realPhone();
  await visitAll(page);
  await page.evaluate(() => (location.hash = '#/log/1'));
  await visible(page).getByRole('textbox').first().waitFor();
  // Another writer holds the database: the change has to wait for it.
  await page.evaluate(async () => {
    const open = indexedDB.open('heavenly-restriction-live');
    const idb = await new Promise((ok) => (open.onsuccess = () => ok(open.result)));
    const store = idb.transaction('outbox', 'readwrite').objectStore('outbox');
    const spin = () => !window.release && (store.count().onsuccess = spin);
    spin();
  });
  await CHANGES.set.make(page);
  await page.waitForTimeout(500);
  assert.equal(await CHANGES.set.shown(page), false);
  await page.getByRole('dialog', { name: 'Still saving' }).waitFor();
  assert.equal(writes.length, 0);
  await page.evaluate(() => (window.release = true));
  await page.getByRole('dialog', { name: 'Still saving' }).waitFor({ state: 'detached' });
  await expectShown(page, CHANGES.set, 'set', true);
  await until(() => writes.some((w) => CHANGES.set.sent.test(w)));
  assert.deepEqual(errors, []);
});

test('a refused change is kept, shown as a problem after a restart too, and tried again', async () => {
  const { page, errors, sent, until } = await realPhone({ refuse: ['2026-12-04'] });
  await page.goto(`${BASE}/#/`);
  await page.getByRole('button', { name: 'Mark Bike done' }).click();
  await page.getByText(/Sync problem · 1 kept on this phone/).waitFor();
  const tries = sent('2026-12-04').length;
  await page.reload();
  await page.getByText(/Sync problem · 1 kept on this phone/).waitFor();
  await until(() => sent('2026-12-04').length > tries);
  assert.deepEqual(errors, []);
});

// ---------- App icon ----------

test('icons: "any" is transparent and fills 90%, "maskable" is the padded one on the dark background; installable', async () => {
  const context = await browser.newContext();
  const page = await context.newPage();
  await page.goto(`${BASE}/#/`);
  const manifest = await page.evaluate(async () => (await fetch('/manifest.webmanifest')).json());
  assert.deepEqual([manifest.background_color, manifest.theme_color], ['#0b0d0c', '#0b0d0c']);
  for (const icon of manifest.icons) {
    const got = await page.evaluate(async (src) => {
      const img = new Image();
      img.src = src;
      await img.decode();
      const n = img.naturalWidth;
      const ctx = Object.assign(document.createElement('canvas'), { width: n, height: n }).getContext('2d');
      ctx.drawImage(img, 0, 0);
      const { data } = ctx.getImageData(0, 0, n, n);
      let [x0, y0, x1, y1] = [n, n, 0, 0];
      for (let i = 0; i < data.length; i += 4) {
        const drawn = data[i + 3] > 8 && Math.max(data[i], data[i + 1], data[i + 2]) > 40;
        if (!drawn) continue;
        const [x, y] = [(i / 4) % n, Math.floor(i / 4 / n)];
        [x0, y0, x1, y1] = [Math.min(x0, x), Math.min(y0, y), Math.max(x1, x + 1), Math.max(y1, y + 1)];
      }
      return { n, corner: [...data.slice(0, 4)], fill: Math.max(x1 - x0, y1 - y0) / n };
    }, icon.src);
    assert.equal(`${got.n}x${got.n}`, icon.sizes);
    if (icon.purpose === 'any') {
      assert.equal(got.corner[3], 0, icon.src);
      assert.ok(Math.abs(got.fill - 0.9) < 0.02, `${icon.src} fills ${got.fill}`);
    } else {
      assert.deepEqual(got.corner, [11, 13, 12, 255], icon.src);
      assert.ok(got.fill < 0.8, `${icon.src} fills ${got.fill}`);
    }
  }
  const cdp = await context.newCDPSession(page);
  const { installabilityErrors } = await cdp.send('Page.getInstallabilityErrors');
  // A test browser's contexts are private windows; that is the only complaint allowed.
  assert.deepEqual(installabilityErrors.filter((e) => e.errorId !== 'in-incognito'), []);
});
