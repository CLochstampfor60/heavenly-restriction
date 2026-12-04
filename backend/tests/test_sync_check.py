"""scripts/windows/sync_check.py: doctor's check that workouts arrive whole. Made-up data."""

import importlib.util
import sqlite3
from datetime import UTC, datetime
from pathlib import Path

SCRIPT = Path(__file__).resolve().parents[2] / "scripts" / "windows" / "sync_check.py"
spec = importlib.util.spec_from_file_location("sync_check", SCRIPT)
sync_check = importlib.util.module_from_spec(spec)
spec.loader.exec_module(sync_check)

NOW = datetime(2026, 12, 10, 18, 0, tzinfo=UTC)


def test_workouts_with_sets_only_are_found(tmp_path) -> None:
    path = tmp_path / "t.db"
    db = sqlite3.connect(path)
    db.execute(
        "CREATE TABLE workout_session (id INTEGER, date TEXT, started_at TEXT,"
        " finished INTEGER DEFAULT 0, cardio TEXT DEFAULT '{}')"
    )
    db.execute("CREATE TABLE session_slot (session_id INTEGER, status TEXT)")
    db.execute("CREATE TABLE set_log (session_id INTEGER, logged_at TEXT)")

    def add(id_, date, started, *sets):
        db.execute(
            "INSERT INTO workout_session (id, date, started_at) VALUES (?, ?, ?)",
            (id_, date, started),
        )
        db.executemany("INSERT INTO set_log VALUES (?, ?)", [(id_, s) for s in sets])
        db.commit()

    add(1, "2026-12-06", None, "2026-12-06 17:00:00.000000")  # whole: Start was never tapped
    db.execute("INSERT INTO session_slot VALUES (1, 'active'), (1, 'done')")
    add(2, "2026-11-24", None, "2026-11-24 17:00:00.000000")  # the 0.6.x bug
    add(3, "2026-12-08", "2026-12-08 17:00:00", "2026-12-08 17:00:00.000000")  # whole
    add(4, "2026-12-09", None)  # opened, nothing logged
    add(5, "2026-12-10", None, "2026-12-10 17:55:00.000000")  # minutes ago: may be on its way
    assert sync_check.incomplete(str(path), NOW) == (0, 1)
    add(6, "2026-12-07", None, "2026-12-07 17:00:00.000000")
    db.close()
    assert sync_check.incomplete(str(path), NOW) == (1, 1)
