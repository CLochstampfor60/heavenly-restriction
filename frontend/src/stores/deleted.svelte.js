// Sets deleted from history (the exercise card's recent sessions). Kept on this device (Dexie)
// so every view drops them at once, offline included: the card, its chart, PRs, and the Lift tab.
// In real mode the server is told after the 5 s Undo window (see deleteSet); a delete that was
// still waiting when the app closed is sent at the next launch.
import { db } from '../db.js';
import { isDemo } from '../mode.js';
import { change, enqueue, track, write } from './commit.svelte.js';
import { countAlso } from './sync.svelte.js';

const KEY = 'deletedSets';
// id -> { date, sent }: date is the session's date (the API path needs it).
export const deleted = $state({ ids: {} });
track(deleted);
const timers = {};

// Deleted here, not sent yet (the Undo window): counts as waiting.
countAlso(() => Object.values(deleted.ids).filter((d) => !d.sent).length);

function save() {
  const value = $state.snapshot(deleted.ids);
  write(() => db.prefs.put({ key: KEY, value }));
}

// Quiet: the deletion itself is stored already; if this fails it stays waiting and goes at the next start.
function send(id) {
  return change(
    () => {
      const entry = deleted.ids[id];
      if (!entry || entry.sent) return;
      enqueue({ kind: 'delete-set', method: 'DELETE', path: `/api/sets/${encodeURIComponent(id)}` });
      deleted.ids[id] = { ...entry, sent: true };
      save();
    },
    { quiet: true },
  );
}

export async function loadDeleted() {
  try {
    const row = await db.prefs.get(KEY);
    if (row) deleted.ids = row.value;
  } catch {
    // IndexedDB unavailable: nothing deleted on this device
  }
  for (const id of Object.keys(deleted.ids)) send(id); // left waiting when the app closed
}

export const isDeleted = (id) => id in deleted.ids;

// Hides the set everywhere now; tells the server when the Undo window ends.
export async function deleteSet(id, date, undoMs = 5000) {
  const saved = await change(() => {
    deleted.ids[id] = { date, sent: false };
    save();
  });
  if (!saved) return false;
  clearTimeout(timers[id]);
  timers[id] = setTimeout(() => send(id), undoMs);
  return true;
}

// Undo, within the window: nothing was sent, so the set simply comes back.
export async function undoDelete(id) {
  const back = await change(() => {
    if (!deleted.ids[id] || deleted.ids[id].sent) return false;
    delete deleted.ids[id];
    save();
  });
  if (back) clearTimeout(timers[id]);
  return back;
}
