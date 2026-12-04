// Server sync. Every write lands in IndexedDB first; the outbox then sends it to the API in
// order. With no signal the outbox waits and retries when the phone is back online.
import { db } from '../db.js';
import { outboxDisposition, queueCounts } from '../logic.js';
import { isDemo } from '../mode.js';

// pending: every change made here that the server has not confirmed, of any kind; pendingSets: how
// many of them are logged sets. A change counts from the moment enqueue() is called, not from when it
// is stored, so one that cannot be stored or is refused can never look saved.
// failed: those that hit a problem (refused, or this phone could not store them). Still in `pending`.
// authRequired: the server answered 401, so the queue is paused until you sign in.
export const sync = $state({ pending: 0, pendingSets: 0, offline: false, authRequired: false, failed: 0 });

const held = []; // not in the outbox yet, in order: on their way there, or it would not take them
const refused = new Set(); // refused this run: outbox seq, or the held entry itself; tried again next start
const others = []; // functions counting changes that are not queued yet on purpose (an Undo window)
let stored = []; // the outbox, as last read
let storeFailed = false;
let problems = 0; // changes that could not even be read to send them (resend.js)

function count() {
  const all = queueCounts([...stored, ...held]);
  sync.pending = all.total + problems + others.reduce((n, waiting) => n + waiting(), 0);
  sync.pendingSets = all.sets;
  sync.failed = problems + refused.size + (storeFailed ? held.filter((e) => !refused.has(e)).length : 0);
}

export async function recount() {
  if (isDemo()) return;
  try {
    stored = await db.outbox.toArray();
    for (const key of refused) {
      if (typeof key === 'number' && !stored.some((e) => e.seq === key)) refused.delete(key); // replaced by a newer one
    }
  } catch {
    // IndexedDB unavailable: keep the last counts
  }
  count();
}

// Local changes that will be queued later count as pending too.
export function countAlso(waiting) {
  others.push(waiting);
}

export function reportProblem() {
  problems += 1;
  count();
}

// Is a change with this `coalesce` key still waiting?
export async function isWaiting(coalesce) {
  return held.some((e) => e.coalesce === coalesce) || (await db.outbox.filter((e) => e.coalesce === coalesce).count()) > 0;
}

const handlers = {};

export class HttpError extends Error {
  constructor(status, message, detail = '') {
    super(message);
    this.status = status;
    this.detail = detail; // the server's explanation, safe to show
  }
}

export async function api(method, path, body) {
  const res = await fetch(path, {
    method,
    headers: body === undefined ? {} : { 'Content-Type': 'application/json' },
    body: body === undefined ? undefined : JSON.stringify(body),
    signal: AbortSignal.timeout(8000),
  });
  if (!res.ok) {
    const detail = await res.json().then(
      (b) => (typeof b.detail === 'string' ? b.detail : ''),
      () => '',
    );
    throw new HttpError(res.status, `${method} ${path}: ${res.status}`, detail);
  }
  return res.status === 204 ? null : res.json();
}

// GET with an IndexedDB fallback: returns { data, cached } or throws if neither is available.
export async function cachedGet(path) {
  try {
    const data = await api('GET', path);
    db.cache.put({ key: path, data, at: new Date().toISOString() }).catch(() => {});
    sync.offline = false;
    return { data, cached: false };
  } catch (error) {
    if (error instanceof HttpError) throw error;
    sync.offline = true;
    const row = await db.cache.get(path);
    if (!row) throw error;
    return { data: row.data, cached: true };
  }
}

// A handler runs with the server's reply after an outbox entry of that kind is sent.
export function onResult(kind, fn) {
  handlers[kind] = fn;
}

// Writes to the outbox, in call order; syncNow() waits for them.
let queued = Promise.resolve();

// `coalesce`: a later entry with the same key replaces an unsent earlier one.
export function enqueue(entry) {
  if (isDemo()) return Promise.resolve();
  // A plain copy, taken now, of exactly what is sent: IndexedDB refuses Svelte's state objects.
  held.push(JSON.parse(JSON.stringify(entry)));
  count();
  queued = queued.then(store);
  return queued;
}

// Moves held changes to the outbox. One it will not take is sent straight from memory, after
// everything stored before it.
async function store() {
  for (let k = 0; k < held.length; ) {
    const entry = held[k];
    if (refused.has(entry)) {
      k += 1;
      continue;
    }
    try {
      await db.transaction('rw', db.outbox, async () => {
        if (entry.coalesce) await db.outbox.filter((e) => e.coalesce === entry.coalesce).delete();
        await db.outbox.add(entry);
      });
      storeFailed = false;
    } catch (error) {
      console.warn('Could not store a change for the server; sending it directly.', error);
      storeFailed = true;
      await run();
      const result = await send(entry);
      if (result === 'keep') break;
      if (result === 'refused') {
        refused.add(entry);
        continue;
      }
    }
    held.splice(k, 1);
  }
  await recount();
  run();
}

let running = null;

function run() {
  running ??= drain().finally(() => (running = null));
  return running;
}

// Sends queued changes in order. Calls made while a run is in progress share that run.
export async function flush() {
  if (isDemo()) return;
  if (held.length) await (queued = queued.then(store));
  await run();
}

// Forces a sync now (Finish workout) and reports what is still waiting.
export async function syncNow() {
  if (isDemo()) return { total: 0, sets: 0, offline: false, failed: 0 };
  await queued;
  await flush();
  await flush(); // anything queued while the first run was finishing
  return { total: sync.pending, sets: sync.pendingSets, offline: sync.offline, failed: sync.failed };
}

// 'sent', 'keep' (stop; try again later) or 'refused' (go on with the next; never thrown away).
async function send(entry) {
  let reply;
  try {
    reply = await api(entry.method, entry.path, entry.body);
  } catch (error) {
    const status = error instanceof HttpError ? error.status : null;
    const what = outboxDisposition(status);
    sync.offline = status === null;
    if (what === 'auth') sync.authRequired = true;
    if (what !== 'refused') return 'keep';
    console.warn('The server refused a change; keeping it.', entry, error);
    return 'refused';
  }
  sync.offline = false;
  sync.authRequired = false;
  try {
    handlers[entry.kind]?.(reply, entry);
  } catch (error) {
    console.warn('The change was saved, but its reply could not be used.', error);
  }
  return 'sent';
}

async function drain() {
  try {
    for (;;) {
      const entry = await db.outbox.orderBy('seq').filter((e) => !refused.has(e.seq)).first();
      if (!entry) break;
      const result = await send(entry);
      if (result === 'keep') break;
      if (result === 'refused') refused.add(entry.seq);
      else await db.outbox.delete(entry.seq);
    }
  } catch (error) {
    console.warn('Could not read the changes waiting on this phone.', error);
  } finally {
    await recount();
  }
}

export function startSync() {
  if (isDemo()) return;
  window.addEventListener('online', flush);
  setInterval(() => sync.pending && !sync.authRequired && flush(), 30000);
  recount().then(flush);
}
