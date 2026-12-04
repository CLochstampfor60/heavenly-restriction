"""Did every workout arrive whole? Read-only; used by `server.ps1 doctor`.

    python scripts/windows/sync_check.py <database>

The phone sends a workout's sets one by one and everything else (Done and Skip, swaps, cardio,
times, Finish) as the day's state. A workout with sets and nothing that only the state brings never
got it: what happened from 0.6.0 until 0.7.1.

Prints "<recent> <older>": workouts with sets only, since that fix and before it. Exits 0
if there is no recent one, 1 if there is, 2 if the check itself failed. A workout counts once its
first set is 10 minutes old (the state may still be on its way).
"""

import sqlite3
import sys
from datetime import UTC, datetime, timedelta
from pathlib import Path

FIXED = "2026-12-05"

QUERY = """
SELECT w.date FROM workout_session w JOIN set_log s ON s.session_id = w.id
WHERE w.started_at IS NULL AND w.finished = 0 AND COALESCE(w.cardio, '{}') IN ('{}', 'null')
  AND NOT EXISTS (SELECT 1 FROM session_slot x
                  WHERE x.session_id = w.id AND x.status IN ('done', 'skipped'))
GROUP BY w.id HAVING MIN(s.logged_at) < ?
"""


def incomplete(database: str, now: datetime | None = None) -> tuple[int, int]:
    limit = ((now or datetime.now(UTC)) - timedelta(minutes=10)).strftime("%Y-%m-%d %H:%M:%S")
    db = sqlite3.connect(f"file:{Path(database).as_posix()}?mode=ro", uri=True)
    try:
        dates = [r[0] for r in db.execute(QUERY, (limit,))]
    finally:
        db.close()
    recent = sum(d >= FIXED for d in dates)
    return recent, len(dates) - recent


if __name__ == "__main__":
    try:
        recent, older = incomplete(sys.argv[1])
    except (IndexError, OSError, sqlite3.Error) as error:
        print(f"could not check: {error}")
        raise SystemExit(2) from None
    print(recent, older)
    raise SystemExit(1 if recent else 0)
