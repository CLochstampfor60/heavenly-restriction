"""Travel mode over the API, on the made-up demo program and demo travel routine."""

from datetime import timedelta

import pytest

from app import importer
from tests.conftest import FIXTURES
from tests.test_api import MON

TUE = MON + timedelta(days=1)  # nothing planned in the demo gym program


@pytest.fixture
def travel(client, db):
    importer.run(db, FIXTURES / "demo_travel.xlsx", None)
    return client


def today(client, on=MON) -> dict:
    r = client.get("/api/today", params={"date": on.isoformat()})
    assert r.status_code == 200
    return r.json()


def exercise(data: dict, name: str) -> int:
    return next(e["id"] for e in data["exercises"].values() if e["name"] == name)


def log_travel(client, key, ex, k, on=MON, **values):
    body = {"client_id": f"{on}/{key}/{k}", "slot_key": key, "exercise_id": ex, "set_index": k}
    r = client.post(f"/api/sessions/{on}/sets", json={**body, "weight_lb": 0, **values})
    assert r.status_code == 201, r.text
    return r.json()


def test_without_a_travel_routine_nothing_changes(client) -> None:
    assert today(client)["travel"] is None
    assert client.put(f"/api/sessions/{MON}", json={"short": False}).status_code == 200


def test_today_always_carries_the_travel_routine(travel) -> None:
    data = today(travel)
    assert data["version"] == "v9.1" and not any(s["key"].startswith("T-") for s in data["slots"])
    t = data["travel"]
    assert (t["version"], t["circuit"]["rounds"], t["circuit"]["work_s"]) == ("Travel", 3, 30)
    assert [s["key"] for s in t["slots"] if s["short"]] == ["T-1", "T-4"]
    # Everything needed with no signal: each round's exercise, and the ranked swaps.
    for r in t["slots"][5]["rotation"]:
        assert str(r["exercise_id"]) in data["exercises"]
    row = data["exercises"][str(t["slots"][2]["exercise_id"])]
    assert [s["rank"] for s in row["swaps"]] == [1, 2, 3]
    assert all(str(s["id"]) in data["exercises"] for s in row["swaps"])
    assert today(travel, TUE)["travel"]["version"] == "Travel"  # on a rest day too


def test_travel_slots_join_the_session_only_when_used(travel) -> None:
    travel.put(f"/api/sessions/{MON}", json={"gear": {"Bands": True}})
    assert not any(k.startswith("T-") for k in today(travel)["session"]["order"])
    s = travel.put(
        f"/api/sessions/{MON}", json={"short": True, "slots": {"T-W1": {"status": "done"}}}
    ).json()
    assert s["short"] and s["slots"]["T-W1"]["status"] == "done"
    assert len([k for k in s["order"] if k.startswith("T-")]) == 7
    # An older app copy that knows nothing about travel leaves it all as it is.
    gym = [k for k in s["order"] if not k.startswith("T-")]
    s = travel.put(f"/api/sessions/{MON}", json={"order": gym[::-1]}).json()
    assert s["short"] and s["slots"]["T-W1"]["status"] == "done"
    assert s["order"][: len(gym)] == gym[::-1]


def test_rounds_log_as_sets_and_the_core_slot_takes_a_new_exercise_each_round(travel) -> None:
    data = today(travel)
    rotation = next(s for s in data["travel"]["slots"] if s["key"] == "T-4")["rotation"]
    log_travel(travel, "T-4", rotation[0]["exercise_id"], 0, reps=9)
    log_travel(travel, "T-4", rotation[1]["exercise_id"], 1, seconds=35)
    log_travel(travel, "T-4", rotation[2]["exercise_id"], 2, seconds=12)
    session = today(travel)["session"]
    assert [x["exercise_id"] for x in session["sets"]] == [r["exercise_id"] for r in rotation]
    assert session["slots"]["1"]["status"] == "todo"  # the gym day is untouched


def test_gym_and_travel_each_have_their_own_last_time(travel) -> None:
    data = today(travel)
    core = next(s for s in data["travel"]["slots"] if s["key"] == "T-4")["rotation"][0]
    ex = core["exercise_id"]
    log_travel(travel, "T-4", ex, 0, reps=9)
    later = today(travel, MON + timedelta(days=7))["exercises"][str(ex)]
    assert later["last"] == []
    assert later["last_travel"] == [{"w": 0, "r": 9, "s": None}]


def test_a_rest_day_can_be_a_travel_day(travel) -> None:
    ex = exercise(today(travel, TUE), "Demo Strap Row")
    log_travel(travel, "T-1", ex, 0, on=TUE, reps=10)
    session = today(travel, TUE)["session"]
    assert session["slots"]["T-1"]["status"] == "active"


def test_a_session_keeps_the_travel_version_it_was_logged_with(travel, db, tmp_path) -> None:
    import shutil

    ex = exercise(today(travel), "Demo Strap Row")
    log_travel(travel, "T-1", ex, 0, reps=10)
    newer = tmp_path / "Demo_Travel_1-2-2027.xlsx"
    shutil.copy(FIXTURES / "demo_travel.xlsx", newer)
    importer.run(db, newer, None)
    assert today(travel)["travel"]["version"] == "Travel"
    assert today(travel, TUE)["travel"]["version"] == "Travel 1-2-2027"


def test_the_travel_switch_is_an_account_setting(travel) -> None:
    assert travel.get("/api/settings").json()["travel"] is False
    assert travel.put("/api/settings", json={"travel": True}).json()["travel"] is True
    travel.put("/api/settings", json={"rest_default_s": 60})  # left out: unchanged
    assert travel.get("/api/settings").json()["travel"] is True
    assert travel.put("/api/settings", json={"travel": False}).json()["travel"] is False


def test_library_and_card_name_the_travel_routine(travel) -> None:
    rows = {e["name"]: e for e in travel.get("/api/exercises").json()["exercises"]}
    assert rows["Demo Strap Row"]["days"] == ["Travel"]
    assert rows["Demo Bag Row"]["substitute"]
    assert "Travel" in rows["Demo Plank"]["days"]  # one round of the core slot
    card = travel.get(f"/api/exercises/{rows['Demo Plank']['id']}").json()
    assert {"day": "Travel", "code": "4", "sets_text": "1", "target_text": "35 s",
            "optional": False} in card["plan"]  # fmt: skip


def log_gym(client, key, ex, k, on, **values):
    body = {"client_id": f"{on}/{key}/{k}", "slot_key": key, "exercise_id": ex, "set_index": k}
    r = client.post(f"/api/sessions/{on}/sets", json={**body, **values})
    assert r.status_code == 201, r.text
    return r.json()


def test_travel_sets_are_never_prs_and_gym_sets_ignore_them(travel) -> None:
    ex = today(travel)["slots"][1]["exercise_id"]
    key = today(travel)["slots"][1]["key"]
    week = [MON + timedelta(days=7 * k) for k in range(4)]
    log_gym(travel, key, ex, 0, week[0], weight_lb=50, reps=10)
    assert not log_travel(travel, "T-1", ex, 0, on=week[1], weight_lb=90, reps=10)["is_pr"]
    better = log_gym(travel, key, ex, 0, week[2], weight_lb=55, reps=10)
    assert better["is_pr"]  # better than the gym's 50, whatever was done while away
    # Worked out again after a delete: the same answer.
    log_gym(travel, key, ex, 1, week[2], weight_lb=55, reps=8)
    travel.delete(f"/api/sets/{week[2]}/{key}/1")
    card = travel.get(f"/api/exercises/{ex}").json()
    assert [(s["travel"], [x["is_pr"] for x in s["sets"]]) for s in card["sessions"]] == [
        (False, [False]),
        (True, [False]),
        (False, [True]),
    ]
    data = travel.get("/api/progress", params={"date": week[3].isoformat()}).json()
    lift = next(x for x in data["lifts"] if x["exercise_id"] == ex)
    assert [s["date"] for s in lift["sessions"]] == [week[0].isoformat(), week[2].isoformat()]
    assert data["records"][0]["set"]["w"] == 55
    assert data["travel_days"] == [week[1].isoformat()]


def test_one_exercise_in_both_workouts_of_a_day_is_two_entries(travel) -> None:
    slot = today(travel)["slots"][1]
    log_gym(travel, slot["key"], slot["exercise_id"], 0, MON, weight_lb=50, reps=10)
    log_travel(travel, "T-1", slot["exercise_id"], 0, reps=12)
    sessions = travel.get(f"/api/exercises/{slot['exercise_id']}").json()["sessions"]
    assert [(s["travel"], len(s["sets"])) for s in sessions] == [(False, 1), (True, 1)]


def progress_on(client, on) -> dict:
    return client.get("/api/progress", params={"date": on.isoformat()}).json()


def test_a_travel_day_is_judged_by_the_travel_routine(travel) -> None:
    slots = [s for s in today(travel)["travel"]["slots"] if s["loggable"]]
    log_travel(travel, slots[0]["key"], slots[0]["exercise_id"], 0, reps=10)
    data = progress_on(travel, MON)
    assert (data["calendar"][MON.isoformat()], data["travel_days"]) == ("partial", [f"{MON}"])
    # Short on time: the key movements are the whole workout.
    done = {s["key"]: {"status": "done"} for s in slots if s["short"]}
    travel.put(f"/api/sessions/{MON}", json={"slots": done})
    assert progress_on(travel, MON)["calendar"][MON.isoformat()] == "partial"
    travel.put(f"/api/sessions/{MON}", json={"short": True})
    assert progress_on(travel, MON)["calendar"][MON.isoformat()] == "done"


def test_a_travel_workout_on_a_day_without_a_gym_one_counts_too(travel) -> None:
    ex = exercise(today(travel, TUE), "Demo Strap Row")
    log_travel(travel, "T-1", ex, 0, on=TUE, reps=10)
    assert progress_on(travel, TUE)["calendar"][TUE.isoformat()] == "partial"
    travel.put(f"/api/sessions/{TUE}", json={"finished": True})
    data = progress_on(travel, TUE)
    assert data["calendar"][TUE.isoformat()] == "done"
    assert data["lift"] is None and data["lifts"] == []  # nothing to compare in the gym
