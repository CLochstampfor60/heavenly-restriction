"""The travel routine that ships with the app: off until turned on in Settings."""

from sqlalchemy import func, select

from app import importer
from app.models import Exclusion, Exercise, ProgramVersion, SetLog, Swap
from tests.conftest import FIXTURES, make_client
from tests.test_api import MON


def today(client) -> dict:
    return client.get("/api/today", params={"date": MON.isoformat()}).json()


def turn(client, on: bool) -> dict:
    r = client.put("/api/travel-routine", json={"enabled": on})
    assert r.status_code == 200, r.text
    return r.json()


def test_off_by_default_and_one_call_turns_it_on(client, db) -> None:
    assert client.get("/api/settings").json()["travel_routine"] is False
    assert today(client)["travel"] is None
    assert turn(client, True)["travel_routine"] is True
    t = today(client)["travel"]
    blocks = [s["block"] for s in t["slots"]]
    assert [blocks.count(b) for b in ("warmup", "main", "cooldown")] == [3, 6, 4]
    assert t["circuit"] == {"rounds": 3, "work_s": 40, "rest_s": 20, "round_rest_s": 60}
    main = [s for s in t["slots"] if s["block"] == "main"]
    assert [s["code"] for s in main if s["short"]] == ["1", "2", "3", "6"]
    assert len(main[5]["rotation"]) == 3
    version = db.scalar(select(ProgramVersion).where(ProgramVersion.kind == "travel"))
    count = lambda model: db.scalar(  # noqa: E731
        select(func.count()).where(model.program_version_id == version.id)
    )
    assert (count(Swap), count(Exclusion)) == (5, 6)
    assert today(client)["version"] == "v9.1"  # the gym program is not touched


def test_turning_it_off_keeps_what_was_logged_and_on_again_adds_nothing(client, db) -> None:
    turn(client, True)
    slot = next(s for s in today(client)["travel"]["slots"] if s["key"] == "T-1")
    body = {"client_id": "x", "slot_key": "T-1", "exercise_id": slot["exercise_id"],
            "set_index": 0, "weight_lb": 0, "reps": 10}  # fmt: skip
    assert client.post(f"/api/sessions/{MON}/sets", json=body).status_code == 201
    client.put("/api/settings", json={"travel": True})
    exercises = db.scalar(select(func.count(Exercise.id)))
    off = turn(client, False)
    assert (off["travel_routine"], off["travel"]) == (False, False)
    later = client.get("/api/today", params={"date": "2026-11-23"}).json()
    assert later["travel"] is None
    assert db.scalar(select(func.count(SetLog.id))) == 1
    turn(client, True)
    turn(client, True)
    assert db.scalar(select(func.count(Exercise.id))) == exercises
    assert db.scalar(select(func.count()).where(ProgramVersion.kind == "travel")) == 1


def test_an_imported_travel_workbook_is_kept(client, db) -> None:
    importer.run(db, FIXTURES / "demo_travel.xlsx", None)
    turn(client, False)
    turn(client, True)
    assert today(client)["travel"]["circuit"]["work_s"] == 30  # the workbook's, not the shipped


def test_it_works_without_a_gym_program(engine) -> None:
    client = make_client(engine, signed_in=True)
    turn(client, True)
    data = today(client)
    assert data["version"] is None and len(data["travel"]["slots"]) == 13
    slot = next(s for s in data["travel"]["slots"] if s["key"] == "T-1")
    body = {"client_id": "x", "slot_key": "T-1", "exercise_id": slot["exercise_id"],
            "set_index": 0, "weight_lb": 0, "reps": 10}  # fmt: skip
    assert client.post(f"/api/sessions/{MON}/sets", json=body).status_code == 201
    progress = client.get("/api/progress", params={"date": MON.isoformat()}).json()
    assert progress["calendar"][MON.isoformat()] == "partial"
