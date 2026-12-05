// Server sync. Every change is stored in IndexedDB, with its entry in the outbox, before it is shown
// (commit.svelte.js); the outbox then sends it to the API in order. With no signal the outbox waits
// and retries when the phone is back online, or at the next start.
import { db } from '../db.js';
import { outboxDisposition, queueCounts } from '../logic.js';
import { isDemo } from '../mode.js';

// pending: every change made here that the server has not confirmed, of any kind; pendingSets: how
// many of them are logged sets.
// failed: those the server refused. Still in `pending`.
// authRequired: the server answered 401, so the queue is paused until you sign in.
export const sync = $state({ pending: 0, pendingSets: 0, offline: false, authRequired: false, failed: 0 });

const refused = new Set(); // outbox seq of what was refused this run; tried again at the next start
const others = []; // functions counting changes that are not queued yet on purpose (an Undo window)
let stored = []; // the outbox, as last read
let problems = 0; // changes that could not even be read to send them (resend.js)

export function count() {
  const all = queueCounts(stored);
  sync.pending = all.total + problems + others.reduce((n, waiting) => n + waiting(), 0);
  sync.pendingSets = all.sets;
  sync.failed = problems + refused.size;
}

export async function recount() {
  if (isDemo()) return;
  try {
    stored = await db.outbox.toArray();
    for (const seq of refused) if (!stored.some((e) => e.seq === seq)) refused.delete(seq); // replaced by a newer one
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

// Is a change with this `coalesce` key still waiting (other than the entry `except`)?
export async function isWaiting(coalesce, except = null) {
  return (await db.outbox.filter((e) => e.coalesce === coalesce && e.seq !== except).count()) > 0;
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

let running = null;

// Sends queued changes in order. Calls made while a run is in progress share that run.
export function run() {
  if (isDemo()) return Promise.resolve();
  running ??= drain().finally(() => (running = null));
  return running;
}

// Forces a sync now (Finish workout) and reports what is still waiting.
export async function syncNow() {
  if (isDemo()) return { total: 0, sets: 0, offline: false, failed: 0 };
  await run();
  await run(); // anything queued while the first run was finishing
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
  window.addEventListener('online', run);
  setInterval(() => sync.pending && !sync.authRequired && run(), 30000);
  recount().then(run);
}
