// Versions 0.6.0 to 0.6.2 failed to queue a day's state (statuses, swaps, cardio, times, Finish) for
// the server; only its sets got through. The days still on this phone are sent again. Runs after the
// app is on screen and never throws. A day counts as sent only when the server confirms it; until
// then it is tried again at every start. Nothing here changes or deletes the phone's copy of a day.
import { dateKey, db } from '../db.js';
import { missedState } from '../logic.js';
import { isDemo } from '../mode.js';
import { change, enqueue } from './commit.svelte.js';
import { isWaiting, onResult, reportProblem } from './sync.svelte.js';
import { todayState } from './workout.svelte.js';

const FIRST = '2026-11-23';
const LAST = '2026-12-04';
const key = (date) => `resent/${date}`;

onResult('state', (_reply, entry) => {
  if (entry.resend) db.prefs.put({ key: key(entry.resend), value: true }).catch(() => {});
});

export async function resendMissedDays() {
  if (isDemo()) return;
  try {
    const today = dateKey();
    for (const row of await db.sessions.where('date').between(FIRST, LAST, true, true).toArray()) {
      if (await db.prefs.get(key(row.date))) continue;
      try {
        const body = row.date === today ? todayState() : missedState(row);
        if (!body) continue;
        const coalesce = `state/${row.date}`;
        if (await isWaiting(coalesce)) continue; // a newer copy, or one the server refused before
        const saved = await change(
          () => enqueue({ kind: 'state', method: 'PUT', path: `/api/sessions/${row.date}`, body, coalesce, resend: row.date }),
          { quiet: true },
        );
        if (!saved) reportProblem();
      } catch (error) {
        console.warn('Could not send an earlier day again; it stays on this phone.', error);
        reportProblem();
      }
    }
  } catch (error) {
    console.warn('Could not read the earlier days; trying at the next start.', error);
    reportProblem();
  }
}
