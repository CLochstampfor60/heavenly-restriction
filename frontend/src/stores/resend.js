// Versions 0.6.0 to 0.6.2 failed to queue a day's state (statuses, swaps, cardio, times, Finish) for
// the server; only its sets got through. This phone still has each day, so it sends them again, once.
import { db } from '../db.js';
import { missedState } from '../logic.js';
import { isDemo } from '../mode.js';
import { enqueue } from './sync.svelte.js';

const KEY = 'stateResent';

export async function resendMissedDays() {
  if (isDemo()) return;
  try {
    if (await db.prefs.get(KEY)) return;
    for (const row of await db.sessions.where('date').aboveOrEqual('2026-11-23').toArray()) {
      const body = missedState(row);
      if (body) {
        await enqueue({ kind: 'state', method: 'PUT', path: `/api/sessions/${row.date}`, body, coalesce: `state/${row.date}` });
      }
    }
    await db.prefs.put({ key: KEY, value: true });
  } catch (error) {
    console.warn('Could not send earlier days again; trying at the next start.', error);
  }
}
