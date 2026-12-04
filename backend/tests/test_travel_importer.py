"""Travel importer tests, on tests/fixtures/demo_travel.xlsx: made-up data only."""

import shutil

import pytest
from sqlalchemy import func, select

from app import importer, travel_importer
from app.models import (
    Exclusion,
    Exercise,
    Note,
    ProgramSlot,
    ProgramVersion,
    Swap,
)
from tests.conftest import FIXTURES

GYM = FIXTURES / "demo_program.xlsx"
TRAVEL = FIXTURES / "demo_travel.xlsx"


def by_name(db, name):
    return db.scalar(select(Exercise).where(Exercise.name == name))


@pytest.fixture
def imported(db, tmp_path):
    report = tmp_path / "obstacles.md"
    importer.run(db, GYM, report)
    version, parsed = importer.run(db, TRAVEL, report)  # recognized by its tabs
    return version, parsed, report


def slots(version):
    return {s.key: s for s in version.days[0].slots}


def test_lead_target() -> None:
    def read(dose):
        t = travel_importer.lead_target(dose)
        return (t.measure, t.lo, t.hi, t.per_side)

    assert read("10-15") == ("reps", 10, 15, False)
    assert read("8 each letter") == ("reps", 8, 8, False)
    assert read("8 slow") == ("reps", 8, 8, False)  # "slow" is not seconds
    assert read("8/side slow") == ("reps", 8, 8, True)
    assert read("30 s") == ("seconds", 30, 30, False)
    assert read("25 s/side") == ("seconds", 25, 25, True)
    assert travel_importer.lead_target("see note") is None


def test_its_own_version_beside_the_gym_program(db, imported) -> None:
    version, _, _ = imported
    assert (version.label, version.kind, version.active) == ("Travel", "travel", True)
    gym = db.scalar(select(ProgramVersion).where(ProgramVersion.kind == "gym"))
    assert gym.label == "v9.1" and gym.active
    importer.run(db, GYM, None)  # and the gym program's import leaves it alone
    db.refresh(version)
    assert version.active


def test_a_dated_file_is_a_version_of_its_own(db, imported, tmp_path) -> None:
    old, _, _ = imported
    dated = tmp_path / "Demo_Travel_1-2-2026.xlsx"
    shutil.copy(TRAVEL, dated)
    new, _ = importer.run(db, dated, None)
    db.refresh(old)
    assert new.label == "Travel 1-2-2026" and new.active and not old.active
    assert len(old.days[0].slots) == len(new.days[0].slots)  # old logs keep their version
    assert by_name(db, "Demo Bench Drop").exclusion.program_version_id == new.id


def test_parts_rounds_and_short(imported) -> None:
    version, _, _ = imported
    s = slots(version)
    assert list(s) == ["T-W1", "T-W2", "T-1", "T-2", "T-3", "T-4", "T-C1"]
    assert [x.block for x in s.values()] == ["warmup"] * 2 + ["main"] * 4 + ["cooldown"]
    assert [x.loggable for x in s.values()] == [False] * 2 + [True] * 4 + [False]
    assert version.days[0].circuit == {
        "rounds": 3,
        "work_s": 30,
        "rest_s": 15,
        "round_rest_s": 60,
    }
    row = s["T-1"]
    assert (row.sets_min, row.sets_max, row.target_min, row.target_max) == (3, 3, 9, 11)
    assert row.rest_s == 15
    assert (s["T-3"].target_min, s["T-3"].target_text) == (6, "6 each way")
    assert [k for k, x in s.items() if x.short] == ["T-1", "T-4"]


def test_the_core_slot_rotates_by_round_and_reuses_the_library(db, imported) -> None:
    version, _, _ = imported
    rotation = slots(version)["T-4"].rotation
    names = [db.get(Exercise, r["exercise_id"]).name for r in rotation]
    assert names == ["Demo Pallof Press", "Demo Plank", "Demo Side Bridge"]
    assert [(r["measure"], r["target_min"], r["per_side"]) for r in rotation] == [
        ("reps", 9, True),
        ("seconds", 35, False),
        ("seconds", 12, True),
    ]


def test_library_exercises_are_reused_unchanged(db, tmp_path) -> None:
    importer.run(db, GYM, None)
    fields = ["id", "name", "region", "muscle", "equipment", "measure", "per_side", "assisted"]

    def snapshot():
        db.expire_all()
        return {e.id: [getattr(e, f) for f in fields] for e in db.scalars(select(Exercise))}

    before = snapshot()
    importer.run(db, TRAVEL, None)
    after = snapshot()
    assert {k: after[k] for k in before} == before
    assert by_name(db, "Demo Wake-up Sequence").routine
    push = by_name(db, "Demo Incline Push")  # added: the parenthesis is setup, not the name
    assert (push.region, push.equipment) == ("Chest", "Bodyweight")


def test_the_same_words_in_another_order_match(db) -> None:
    db.add(Exercise(name="Seated Demo Reach"))
    db.commit()
    version, _ = importer.run(db, TRAVEL, None)
    assert slots(version)["T-C1"].exercise.name == "Seated Demo Reach"
    assert by_name(db, "Demo Reach") is None


def test_ranked_alternatives_become_swaps(db, imported) -> None:
    version, _, _ = imported
    row = slots(version)["T-1"].exercise
    swaps = db.scalars(
        select(Swap).where(Swap.program_version_id == version.id).order_by(Swap.rank)
    ).all()
    assert {s.exercise_id for s in swaps} == {row.id}
    assert [(s.rank, s.substitute.name) for s in swaps] == [
        (1, "Demo Bag Row"),
        (2, "Demo Row"),  # already in the library
        (3, "Demo Prone Fan"),  # "Twice the ...": that movement
    ]
    bag = by_name(db, "Demo Bag Row")
    assert bag.per_side and bag.muscle == row.muscle
    assert db.scalar(select(Note.text).where(Note.exercise_id == bag.id)).startswith("Made-up how")


def test_setup_steps_are_pinned_to_their_movement(db, imported) -> None:
    version, _, _ = imported
    slot = slots(version)["T-1"]
    notes = db.scalars(select(Note.text).where(Note.program_slot_id == slot.id)).all()
    assert notes == [
        "Demo strap cue.",
        "1. Demo check: Made-up step one. 2. Demo pull: Made-up step two.",
    ]


def test_movements_off_the_list_are_excluded_with_reasons(db, imported) -> None:
    version, _, _ = imported
    mine = db.scalars(select(Exclusion).where(Exclusion.program_version_id == version.id)).all()
    found = {e.exercise.name: (e.label, e.reason) for e in mine}
    assert found == {
        "Demo Leaps, demo skips": (
            "DEMO JOINT",
            "Demo joint — made-up reason. Instead: Demo walk.",
        ),
        "Demo Bench Drop": (
            "TRAVEL",
            "Made-up reason without a body part. Instead: Demo Incline Push.",
        ),
    }
    assert by_name(db, "Demo Row").exclusion is None  # in the gym program
    assert by_name(db, "Demo Shrug").exclusion.reason == "Made-up goal reason."  # kept


def test_the_report_keeps_both_parts_and_manual_notes(db, imported) -> None:
    _, _, report = imported
    body = report.read_text(encoding="utf-8")
    for expected in [
        "Demo Extras",  # the gym program's part
        "# Travel routine",
        "PACKING (weighs a made-up amount)",
        "A place, not a movement",
        "Logged as 'Demo Prone Fan'",
        "Two movements in one line",
        "Names several movements",
        "Already excluded",
        "In a program or a swap",
        "Added to the library: Demo Strap Row",
    ]:
        assert expected in body, expected
    assert "Demo band" not in body  # under its own heading, not read as an alternative
    report.write_text(body + "\nMy own note.\n", encoding="utf-8")
    importer.run(db, GYM, report)
    importer.run(db, TRAVEL, report)
    again = report.read_text(encoding="utf-8")
    assert again.count("# Travel routine") == 1 and again.count("Demo Extras") == 1
    assert again.endswith("My own note.\n")


def test_reimport_updates_in_place(db, imported) -> None:
    version, _, _ = imported

    def counts():
        return [
            db.scalar(select(func.count()).select_from(m))
            for m in (ProgramVersion, ProgramSlot, Swap, Exclusion, Note, Exercise)
        ]

    before, ids = counts(), {s.id for s in version.days[0].slots}
    again, _ = importer.run(db, TRAVEL, None)
    assert counts() == before
    assert {s.id for s in again.days[0].slots} == ids  # stable for old logs


def test_the_gym_program_stays_the_one_the_app_uses(client, db) -> None:
    version, _ = importer.run(db, TRAVEL, None)
    assert version.active
    assert client.get("/api/program").json()["version"] == "v9.1"
    assert client.get("/api/today", params={"date": "2026-11-16"}).json()["version"] == "v9.1"
