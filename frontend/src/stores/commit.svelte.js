// Every change made in the app goes through change(): it is worked out, stored on this phone together
// with its message to the server (one transaction, flushed to disk), and only then shown. So what the
// screen shows as done survives closing the app, and is sent at the next start if it was not before.
// A change that cannot be stored is not made: StorageProblem.svelte says so and blocks until answered.
import { db } from '../db.js';
import { isDemo } from '../mode.js';
import { count, recount, run } from './sync.svelte.js';

// problem: null, 'slow' (not stored yet after SLOW_MS) or 'failed'. busy: a change is being stored.
export const storage = $state({ problem: null, busy: false });
const SLOW_MS = 3000;

const stores = []; // the $state objects changes are made to
const hooks = []; // run at the end of every change; may add writes and requests; may return a function to call once stored
let open = null; // the change being worked out: { writes, entries }
let answer = null;
let turn = Promise.resolve();

export function track(...states) {
  stores.push(...states);
}

export function onChange(hook) {
  hooks.push(hook);
}

// Inside change(): a Dexie write that belongs to it.
export function write(fn) {
  if (!open) throw new Error('A write outside change()');
  open.writes.push(fn);
}

// Inside change(): a request for the server. `coalesce`: a later entry with the same key replaces an
// unsent earlier one.
export function enqueue(entry) {
  if (!open) throw new Error('Queued outside change()');
  // A plain copy of exactly what is sent: IndexedDB refuses Svelte's state objects.
  if (!isDemo()) open.entries.push(JSON.parse(JSON.stringify(entry)));
}

// Runs fn when no change is under way.
export function inTurn(fn) {
  const done = turn.then(fn);
  turn = done.catch((error) => console.error('A change went wrong.', error));
  return done;
}

// fn makes the change, synchronously, to the tracked states. Resolves to what fn returned (true for
// nothing), or false if the change could not be stored and was not made. Inside another change it is
// part of that one. `quiet`: no message, for what the app does by itself.
export function change(fn, { quiet = false } = {}) {
  return open ? fn() : inTurn(() => make(fn, quiet));
}

async function make(fn, quiet) {
  const work = (open = { writes: [], entries: [] });
  const before = stores.map((s) => $state.snapshot(s));
  let value;
  let stored;
  let after;
  try {
    value = fn();
    stored = hooks.map((hook) => hook());
  } finally {
    // Taken back before anything is drawn; made again below, once stored.
    open = null;
    after = stores.map((s) => $state.snapshot(s));
    stores.forEach((s, k) => patch(s, after[k], before[k]));
  }
  if (work.writes.length || work.entries.length) {
    storage.busy = true;
    try {
      while (!(await store(work, quiet))) {
        if (quiet && isDemo()) break;
        if (quiet || !(await ask())) return false;
      }
    } finally {
      storage.busy = false;
    }
    if (work.entries.length) await recount();
  }
  for (const done of stored) done?.();
  stores.forEach((s, k) => patch(s, before[k], after[k]));
  count();
  if (work.entries.length) run();
  return value ?? true;
}

async function store({ writes, entries }, quiet) {
  const slow = setTimeout(() => !quiet && (storage.problem = 'slow'), SLOW_MS);
  try {
    await db.transaction('rw', [db.sessions, db.sets, db.stops, db.metrics, db.prefs, db.outbox], async () => {
      for (const fn of writes) await fn();
      for (const entry of entries) {
        if (entry.coalesce) await db.outbox.filter((e) => e.coalesce === entry.coalesce).delete();
        await db.outbox.add({ ...entry });
      }
    });
    return true;
  } catch (error) {
    console.warn('Could not store a change on this device.', error);
    return false;
  } finally {
    clearTimeout(slow);
    storage.problem = null;
  }
}

function ask() {
  storage.problem = 'failed';
  return new Promise((resolve) => (answer = resolve));
}

// The message's buttons: store it again, or go on without the change.
export function answerStorage(again) {
  storage.problem = null;
  answer?.(again);
  answer = null;
}

const isObject = (v) => v !== null && typeof v === 'object';

// Makes in `target` only what differs between two copies of it, so nothing else on screen moves and
// what happened meanwhile (a timer's tick) stays.
function patch(target, from, to) {
  for (const key of new Set([...Object.keys(from), ...Object.keys(to)])) {
    const [a, b] = [from[key], to[key]];
    if (!(key in to)) delete target[key];
    else if (isObject(a) && isObject(b) && isObject(target[key]) && Array.isArray(a) === Array.isArray(b) && (!Array.isArray(a) || a.length === b.length)) {
      patch(target[key], a, b);
    } else if (a !== b || !(key in from)) target[key] = isObject(b) ? structuredClone(b) : b;
  }
}
