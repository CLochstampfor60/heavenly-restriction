"""HTTP API for today's session, the library and exercise cards.

Dates are the phone's local calendar date (YYYY-MM-DD); the server never guesses a time zone.
Writes are idempotent where the phone may retry them: sets and stops carry a client_id.
"""

import re
from collections import defaultdict
from datetime import date as Date
from datetime import datetime
from typing import Annotated, Literal

from fastapi import APIRouter, Depends, HTTPException, Response
from pydantic import BaseModel, Field
from sqlalchemy import select
from sqlalchemy.orm import Session

from app import travel_importer
from app.db import get_db
from app.models import (
    TRAVEL_PREFIX,
    AccountSetting,
    BodyMetric,
    CardioEntry,
    Exclusion,
    Exercise,
    Note,
    NoteKind,
    ProgramDay,
    ProgramKind,
    ProgramSlot,
    ProgramVersion,
    SessionSlot,
    SetLog,
    StopEvent,
    Swap,
    WorkoutSession,
)
from app.prs import SetValue, is_pr
from app.timing import client_time, iso, session_seconds, span_seconds, to_db

router = APIRouter(prefix="/api")
DB = Annotated[Session, Depends(get_db)]

DAY_NAMES = ["Mon", "Tue", "Wed", "Thu", "Fri", "Sat", "Sun"]
SLOT_STATUSES = {"todo", "active", "done", "skipped", "stopped"}
GEAR = ["Bands", "Hip Halo", "Straps"]
# Exercises added to one day have keys like "A-1", or "T-A-1" when added in travel mode. They have
# no program slot; swapped_to_id holds the exercise.
ADDED = re.compile(r"(T-)?A-\d{1,3}")
# The slots (and cardio items) of another program day, when a day was switched to it: the weekday,
# then that day's own key. "D2-1" is Wednesday's slot 1.
SWITCHED = re.compile(r"D([0-6])-.+")


# ---------------------------------------------------------------- helpers


def active_version(db: Session, kind: ProgramKind = ProgramKind.GYM) -> ProgramVersion | None:
    return db.scalar(
        select(ProgramVersion).where(ProgramVersion.active, ProgramVersion.kind == kind.value)
    )


def day_for(db: Session, version: ProgramVersion | None, on: Date) -> ProgramDay | None:
    if version is None:
        return None
    return db.scalar(
        select(ProgramDay).where(
            ProgramDay.program_version_id == version.id, ProgramDay.weekday == on.weekday()
        )
    )


def travel_day(db: Session, session: WorkoutSession | None) -> ProgramDay | None:
    """The travel routine: the one this session already uses, else the active version's."""
    for s in session.slots if session else []:
        if s.travel and s.program_slot_id:
            return db.get(ProgramSlot, s.program_slot_id).day
    version = active_version(db, ProgramKind.TRAVEL)
    return version.days[0] if version and version.days else None


def add_travel_slots(db: Session, session: WorkoutSession) -> None:
    """Puts the travel routine's slots in the session, after the gym day's. Done on the first
    write to one of them, so a session only has them when travel mode was used that day."""
    day = travel_day(db, session)
    if day is None or any(s.travel and s.program_slot_id for s in session.slots):
        return
    for slot in day.slots:
        session.slots.append(
            SessionSlot(
                slot_key=slot.key,
                program_slot_id=slot.id,
                position=len(session.slots),
                status="todo",
            )
        )
    db.flush()


def program_day(db: Session, session: WorkoutSession, weekday: int) -> ProgramDay | None:
    """That weekday's plan, from the program version the session uses."""
    version = (
        db.get(ProgramVersion, session.program_version_id)
        if session.program_version_id
        else active_version(db)
    )
    return next((d for d in version.days if d.weekday == weekday), None) if version else None


def add_switched_slots(db: Session, session: WorkoutSession, weekday: int) -> None:
    """Puts another program day's slots in the session, on the first write to one of them."""
    prefix = f"D{weekday}-"
    day = program_day(db, session, weekday)
    if day is None or any(s.slot_key.startswith(prefix) for s in session.slots):
        return
    for slot in day.slots:
        session.slots.append(
            SessionSlot(
                slot_key=prefix + slot.key,
                program_slot_id=slot.id,
                position=len(session.slots),
                status="todo",
            )
        )
    db.flush()


def get_session(db: Session, on: Date, create: bool = True) -> WorkoutSession | None:
    session = db.scalar(select(WorkoutSession).where(WorkoutSession.date == on))
    if session is not None or not create:
        return session
    version = active_version(db)
    day = day_for(db, version, on)
    session = WorkoutSession(
        date=on,
        program_version_id=version.id if version else None,
        program_day_id=day.id if day else None,
        gear={g: False for g in GEAR},
    )
    db.add(session)
    for k, slot in enumerate(day.slots if day else []):
        session.slots.append(
            SessionSlot(slot_key=slot.key, program_slot_id=slot.id, position=k, status="todo")
        )
    db.flush()
    return session


def session_slot(
    db: Session, session: WorkoutSession, key: str, exercise_id: int | None = None
) -> SessionSlot:
    """The slot with this key. One for an added exercise is made here if a set (or a stop) for it
    arrives before the session state that names it; that needs the exercise."""
    if key.startswith(TRAVEL_PREFIX):
        add_travel_slots(db, session)
    if m := SWITCHED.fullmatch(key):
        add_switched_slots(db, session, int(m[1]))
    for s in session.slots:
        if s.slot_key == key:
            return s
    if exercise_id is not None and ADDED.fullmatch(key):
        slot = SessionSlot(
            slot_key=key, position=len(session.slots), status="todo", swapped_to_id=exercise_id
        )
        session.slots.append(slot)
        db.flush()
        return slot
    raise HTTPException(404, f"No slot {key} in this session")


def exercise_or_404(db: Session, exercise_id: int) -> Exercise:
    ex = db.get(Exercise, exercise_id)
    if ex is None:
        raise HTTPException(404, "No such exercise")
    return ex


def set_dict(s: SetLog) -> dict:
    return {
        "client_id": s.client_id,
        "slot_key": s.slot_key,
        "exercise_id": s.exercise_id,
        "set_index": s.set_index,
        "weight_lb": s.weight_lb,
        "reps": s.reps,
        "seconds": s.seconds,
        "rir": s.rir,
        "is_pr": s.is_pr,
        "logged_at": iso(s.logged_at),
    }


def stop_dict(s: StopEvent) -> dict:
    return {
        "client_id": s.client_id,
        "slot_key": s.slot_key,
        "exercise_id": s.exercise_id,
        "set_index": s.set_index,
        "weight_lb": s.weight_lb,
        "symptom": s.symptom,
        "note": s.note,
    }


def note_dict(n: Note, day_names: dict[int, str] | None = None) -> dict:
    return {
        "id": n.id,
        "kind": n.kind,
        "text": n.text,
        "cap_lb": n.cap_lb,
        "source": "program" if n.program_version_id else "own",
        "day": (day_names or {}).get(n.program_slot_id) if n.program_slot_id else None,
    }


def last_sets(db: Session, exercise_id: int, before: Date, travel: bool = False) -> list[dict]:
    """The most recent earlier session's sets for this exercise, by set number. Gym and travel
    sets each have their own last time."""
    same_kind = SetLog.travel if travel else ~SetLog.travel
    row = db.execute(
        select(WorkoutSession.id)
        .join(SetLog, SetLog.session_id == WorkoutSession.id)
        .where(SetLog.exercise_id == exercise_id, WorkoutSession.date < before, same_kind)
        .order_by(WorkoutSession.date.desc())
        .limit(1)
    ).first()
    if row is None:
        return []
    sets = db.scalars(
        select(SetLog)
        .where(SetLog.session_id == row[0], SetLog.exercise_id == exercise_id, same_kind)
        .order_by(SetLog.set_index, SetLog.logged_at)
    )
    return [{"w": s.weight_lb, "r": s.reps, "s": s.seconds} for s in sets]


def active_versions(db: Session) -> list[ProgramVersion]:
    """The gym program and the travel routine in use, those that exist."""
    return [v for v in (active_version(db, kind) for kind in ProgramKind) if v is not None]


def day_label(day: ProgramDay) -> str:
    return "Travel" if day.version.kind == ProgramKind.TRAVEL.value else DAY_NAMES[day.weekday]


def slot_names(versions: list[ProgramVersion]) -> dict[int, str]:
    """program_slot id -> 'Mon', 'Travel' etc., for labeling program cues by day."""
    return {s.id: day_label(d) for v in versions for d in v.days for s in d.slots}


def exercise_summary(
    db: Session, ex: Exercise, versions: list[ProgramVersion], on: Date, day_names
) -> dict:
    version_ids = [v.id for v in versions]
    notes = db.scalars(
        select(Note).where(Note.exercise_id == ex.id, Note.kind != NoteKind.SESSION.value)
    ).all()
    # Pinned: your own notes, then program caps and cues (one copy of each text).
    seen, pinned = set(), []
    for n in sorted(notes, key=lambda n: (n.program_version_id is not None, n.kind != "cap")):
        if n.program_version_id not in (None, *version_ids):
            continue
        if n.text in seen:
            continue
        seen.add(n.text)
        pinned.append(note_dict(n, day_names))
    swaps = [
        {"id": sw.substitute_id, "rank": sw.rank, "note": sw.note}
        for sw in db.scalars(
            select(Swap)
            .where(Swap.program_version_id.in_(version_ids), Swap.exercise_id == ex.id)
            .order_by(Swap.rank)
        )
    ]
    same = []
    if ex.muscle:
        same = [
            e.id
            for e in db.scalars(
                select(Exercise)
                .outerjoin(Exclusion)
                .where(
                    Exercise.muscle == ex.muscle,
                    Exercise.id != ex.id,
                    Exercise.routine.is_(False),
                    Exclusion.id.is_(None),
                )
                .order_by(Exercise.name)
            )
        ]
    return {
        "id": ex.id,
        "name": ex.name,
        "region": ex.region,
        "muscle": ex.muscle,
        "equipment": ex.equipment,
        "assisted": ex.is_assisted,
        "assisted_override": ex.assisted_override,
        "measure": ex.measure,
        "per_side": ex.per_side,
        "routine": ex.routine,
        "pinned": pinned,
        "swaps": swaps,
        "same": same,
        "last": last_sets(db, ex.id, on),
        "last_travel": last_sets(db, ex.id, on, travel=True),
    }


def slot_dict(slot: ProgramSlot, notes: list[Note]) -> dict:
    return {
        "key": slot.key,
        "code": slot.code,
        "block": slot.block,
        "pattern": slot.pattern,
        "exercise_id": slot.exercise_id,
        "alt_exercise_id": slot.alt_exercise_id,
        "display_name": slot.display_name,
        "target_muscle": slot.target_muscle,
        "sets_min": slot.sets_min,
        "sets_max": slot.sets_max,
        "sets_text": slot.sets_text,
        "measure": slot.measure,
        "target_min": slot.target_min,
        "target_max": slot.target_max,
        "target_text": slot.target_text,
        "per_side": slot.per_side,
        "optional": slot.optional,
        "loggable": slot.loggable,
        "rest_s": slot.rest_s,  # the program's rest, when it gives one
        "rotation": slot.rotation,  # travel: a different exercise each round
        "short": slot.short,  # travel: kept when short on time
        "notes": [{"kind": n.kind, "text": n.text, "cap_lb": n.cap_lb} for n in notes],
    }


def session_dict(db: Session, session: WorkoutSession) -> dict:
    sets = list(
        db.scalars(select(SetLog).where(SetLog.session_id == session.id).order_by(SetLog.logged_at))
    )
    stops = db.scalars(select(StopEvent).where(StopEvent.session_id == session.id))
    notes = db.scalars(select(Note).where(Note.session_id == session.id))
    return {
        "date": session.date.isoformat(),
        "gear": session.gear,
        "cardio": session.cardio or {},
        "cardio_log": session.cardio_log or {},
        "finished": session.finished,
        "short": session.short,
        "plan": session.plan,
        "rest_timer": session.rest_timer,  # today's override: on | off | None (the setting)
        "started_at": iso(session.started_at),
        "finished_at": iso(session.finished_at),
        "duration_s": session_seconds(
            session.started_at, session.finished_at, session.finished, [s.logged_at for s in sets]
        ),
        "order": [s.slot_key for s in session.slots],
        "slots": {
            s.slot_key: {
                "status": s.status,
                "swapped_to": s.swapped_to_id,
                "done_as": s.done_as_id,
                "later": s.later,
                "planned_sets": s.planned_sets,  # today's set count, None = the program's
            }
            for s in session.slots
        },
        "sets": [set_dict(s) for s in sets],
        "stops": [stop_dict(s) for s in stops],
        "notes": [{"id": n.id, "text": n.text, "exercise_id": n.exercise_id} for n in notes],
    }


# ---------------------------------------------------------------- program and today


@router.get("/program")
def program(db: DB) -> dict:
    version = active_version(db)
    if version is None:
        return {"version": None, "days": []}
    return {
        "version": version.label,
        "title": version.title,
        "days": [
            {"key": d.key, "weekday": d.weekday, "day": DAY_NAMES[d.weekday], "name": d.name}
            for d in version.days
        ],
    }


def slot_dicts(db: Session, day: ProgramDay) -> list[dict]:
    notes_by_slot = defaultdict(list)
    for n in db.scalars(select(Note).where(Note.program_slot_id.in_([s.id for s in day.slots]))):
        notes_by_slot[n.program_slot_id].append(n)
    return [slot_dict(slot, notes_by_slot[slot.id]) for slot in day.slots]


def day_dict(day: ProgramDay) -> dict:
    return {
        "key": day.key,
        "weekday": day.weekday,
        "day": DAY_NAMES[day.weekday],
        "name": day.name,
        "title": day.title,
        "subtitle": day.subtitle,
        "notes": day.notes,
    }


def cardio_dicts(db: Session, day: ProgramDay) -> list[dict]:
    return [
        {
            "mode": c.mode,
            "minutes_min": c.minutes_min,
            "minutes_max": c.minutes_max,
            "settings": c.settings,
            "text": c.text,
        }
        for c in db.scalars(
            select(CardioEntry)
            .where(CardioEntry.program_day_id == day.id)
            .order_by(CardioEntry.position)
        )
    ]


def exercise_dicts(
    db: Session, ids: set[int], versions: list[ProgramVersion], before: Date
) -> dict[int, dict]:
    """These exercises, then their swaps and same-muscle options (one level, no recursion)."""
    day_names = slot_names(versions)
    out = {}
    queue = list(ids)
    for ex_id in queue:
        ex = db.get(Exercise, ex_id)
        if ex is None:
            continue
        summary = exercise_summary(db, ex, versions, before, day_names)
        out[ex.id] = summary
        if ex_id in ids:
            for other in [s["id"] for s in summary["swaps"]] + summary["same"]:
                if other not in ids and other not in queue:
                    queue.append(other)
    return out


def slot_exercise_ids(day: ProgramDay) -> set[int]:
    ids = set()
    for s in day.slots:
        ids.update(i for i in (s.exercise_id, s.alt_exercise_id) if i)
        ids.update(r["exercise_id"] for r in s.rotation or [])
    return ids


@router.get("/today")
def today(date: Date, db: DB) -> dict:
    """Today's plan from the program plus whatever has been logged today. The travel routine
    always comes along, so the phone can switch to it with no signal."""
    session = get_session(db, date, create=False)
    version = (
        db.get(ProgramVersion, session.program_version_id)
        if session and session.program_version_id
        else active_version(db)
    )
    day = (
        db.get(ProgramDay, session.program_day_id)
        if session and session.program_day_id
        else day_for(db, version, date)
    )
    travel = travel_day(db, session)
    versions = [v for v in (version, travel.version if travel else None) if v is not None]
    ids = set()
    for d in (day, travel):
        if d is not None:
            ids |= slot_exercise_ids(d)
    if session is not None:
        for s in session.slots:
            ids.update(i for i in (s.swapped_to_id, s.done_as_id) if i)
    return {
        "date": date.isoformat(),
        "version": version.label if version else None,
        "day": day_dict(day) if day else None,
        "slots": slot_dicts(db, day) if day else [],
        "cardio": cardio_dicts(db, day) if day else [],
        "travel": None
        if travel is None
        else {
            "version": travel.version.label,
            "name": travel.name,
            "circuit": travel.circuit,
            "slots": slot_dicts(db, travel),
        },
        "gear_options": GEAR,
        "exercises": exercise_dicts(db, ids, versions, date),
        "session": session_dict(db, session) if session else None,
    }


@router.get("/plans")
def plans(date: Date, db: DB) -> dict:
    """Every day of the program, for "Switch today's workout". Apart from /today, so opening the
    app stays quick: the phone fetches it in the background and keeps it for when it is offline."""
    session = get_session(db, date, create=False)
    version = (
        db.get(ProgramVersion, session.program_version_id)
        if session and session.program_version_id
        else active_version(db)
    )
    days = sorted(version.days, key=lambda d: d.weekday) if version else []
    ids = set().union(*(slot_exercise_ids(d) for d in days))
    return {
        "days": [
            {**day_dict(d), "slots": slot_dicts(db, d), "cardio": cardio_dicts(db, d)} for d in days
        ],
        "exercises": exercise_dicts(db, ids, [version] if version else [], date),
    }


# ---------------------------------------------------------------- session writes


class SlotState(BaseModel):
    status: str = "todo"
    swapped_to: int | None = None
    done_as: int | None = None
    later: bool = False
    # Today's planned set count (Add set / Remove set); null = the program's. Left out (older
    # app copies): unchanged.
    planned_sets: int | None = Field(default=None, ge=1, le=30)


class CardioLog(BaseModel):
    # What was done on one cardio item; every field optional (a bike has no incline).
    type: Literal["bike", "air_bike", "incline_walk", "stair_climber"]
    minutes: float | None = Field(default=None, ge=0, le=600)
    incline: float | None = Field(default=None, ge=0, le=30)
    mph: float | None = Field(default=None, ge=0, le=20)
    level: float | None = Field(default=None, ge=0, le=40)


class SessionState(BaseModel):
    gear: dict[str, bool] = Field(default_factory=dict)
    cardio: dict[str, str] = Field(default_factory=dict)  # cardio1: done | skipped | todo
    # cardio1: what was done. Left out (older app copies): unchanged.
    cardio_log: dict[str, CardioLog] | None = None
    finished: bool = False
    # Switched for today: "travel", a weekday "0" to "6", or null for the day's own workout. Left
    # out (older app copies): unchanged.
    plan: Literal["travel", "0", "1", "2", "3", "4", "5", "6"] | None = None
    # Short on time (travel). Left out (older app copies): unchanged.
    short: bool | None = None
    order: list[str] = Field(default_factory=list)
    slots: dict[str, SlotState] = Field(default_factory=dict)
    # Every exercise added to today (its slot's `swapped_to` is the exercise); others with nothing
    # logged are removed. Left out (older app copies): unchanged.
    added: list[str] | None = None
    # Today's rest timer, overriding the setting for this session only. Left out (older app
    # copies): unchanged. null: follow the setting.
    rest_timer: Literal["on", "off"] | None = None
    # When Start workout / Finish workout were tapped, from the phone. Left out: unchanged.
    started_at: datetime | None = None
    finished_at: datetime | None = None


def sync_added(db: Session, session: WorkoutSession, body: SessionState) -> None:
    for key in body.added:
        state = body.slots.get(key)
        if state and state.swapped_to and ADDED.fullmatch(key):
            exercise_or_404(db, state.swapped_to)
            session_slot(db, session, key, state.swapped_to)
    for slot in list(session.slots):
        if slot.slot_key in body.added or not ADDED.fullmatch(slot.slot_key):
            continue
        logged = any(
            db.scalar(
                select(model.id).where(
                    model.session_id == session.id, model.slot_key == slot.slot_key
                )
            )
            for model in (SetLog, StopEvent)
        )
        if not logged:
            session.slots.remove(slot)
    db.flush()


@router.put("/sessions/{date}")
def put_session(date: Date, body: SessionState, db: DB) -> dict:
    """Session-level state from the phone: order, gear, statuses, swaps. Last write wins."""
    session = get_session(db, date)
    session.gear = {g: bool(body.gear.get(g, session.gear.get(g, False))) for g in GEAR}
    session.finished = body.finished
    if body.short is not None:
        session.short = body.short
    if "plan" in body.model_fields_set:
        session.plan = body.plan
    if "rest_timer" in body.model_fields_set:
        session.rest_timer = body.rest_timer
    for key in ("started_at", "finished_at"):
        if key in body.model_fields_set:
            value = getattr(body, key)
            setattr(session, key, to_db(value) if value else None)
    if body.cardio:
        bad = {v for v in body.cardio.values()} - {"todo", "done", "skipped"}
        if bad:
            raise HTTPException(422, f"Unknown cardio status {sorted(bad)}")
        session.cardio = dict(body.cardio)
    if "cardio_log" in body.model_fields_set and body.cardio_log is not None:
        session.cardio_log = {k: v.model_dump() for k, v in body.cardio_log.items()}
    if any(key.startswith(TRAVEL_PREFIX) for key in body.slots):
        add_travel_slots(db, session)
    for weekday in {int(m[1]) for m in map(SWITCHED.fullmatch, body.slots) if m}:
        add_switched_slots(db, session, weekday)
    if body.added is not None:
        sync_added(db, session, body)
    by_key = {s.slot_key: s for s in session.slots}
    for key, state in body.slots.items():
        if key not in by_key:
            continue
        if state.status not in SLOT_STATUSES:
            raise HTTPException(422, f"Unknown status {state.status}")
        for ex_id in (state.swapped_to, state.done_as):
            if ex_id is not None:
                exercise_or_404(db, ex_id)
        s = by_key[key]
        s.status, s.swapped_to_id, s.done_as_id, s.later = (
            state.status,
            state.swapped_to,
            state.done_as,
            state.later,
        )
        if "planned_sets" in state.model_fields_set:
            s.planned_sets = state.planned_sets
    # The day's own keys, and those of any other workout once it is in use. Keys the phone did not
    # send keep their places after the ones it did.
    known = {
        s.slot_key
        for s in session.slots
        if not (s.travel or ADDED.fullmatch(s.slot_key) or SWITCHED.fullmatch(s.slot_key))
    }
    if body.order and known <= set(body.order) <= set(by_key):
        rest = [s.slot_key for s in session.slots if s.slot_key not in body.order]
        for k, key in enumerate([*dict.fromkeys(body.order), *rest]):
            by_key[key].position = k
    db.commit()
    db.refresh(session)
    session.slots.sort(key=lambda s: s.position)
    return session_dict(db, session)


class SetIn(BaseModel):
    client_id: str = Field(min_length=1, max_length=80)
    slot_key: str
    exercise_id: int
    set_index: int = Field(ge=0)
    weight_lb: float | None = None
    reps: int | None = Field(default=None, ge=0)
    seconds: int | None = Field(default=None, ge=0)
    rir: int | None = Field(default=None, ge=0, le=10)
    # When the phone logged it (it may sync much later); see app/timing.client_time.
    logged_at: datetime | None = None


@router.post("/sessions/{date}/sets", status_code=201)
def log_set(date: Date, body: SetIn, response: Response, db: DB) -> dict:
    existing = db.scalar(select(SetLog).where(SetLog.client_id == body.client_id))
    if existing is not None:
        response.status_code = 200
        return set_dict(existing)
    session = get_session(db, date)
    ex = exercise_or_404(db, body.exercise_id)
    slot = session_slot(db, session, body.slot_key, ex.id)
    clash = db.scalar(
        select(SetLog).where(
            SetLog.session_id == session.id,
            SetLog.slot_key == body.slot_key,
            SetLog.set_index == body.set_index,
        )
    )
    if clash is not None:
        raise HTTPException(409, "That set is already logged; undo it first")
    program_slot = db.get(ProgramSlot, slot.program_slot_id) if slot.program_slot_id else None
    if program_slot is not None and not program_slot.loggable:
        raise HTTPException(422, "This item is a checklist item; mark it done instead")
    stopped = db.scalar(
        select(StopEvent).where(StopEvent.session_id == session.id, StopEvent.exercise_id == ex.id)
    )
    prior = [
        SetValue(p.weight_lb, p.reps, p.seconds)
        for p in db.scalars(select(SetLog).where(SetLog.exercise_id == ex.id, ~SetLog.travel))
    ]
    new = SetValue(body.weight_lb, body.reps, body.seconds)
    # Travel sets are never PRs, and gym sets are not measured against them.
    pr = (
        not slot.travel
        and stopped is None
        and is_pr(
            new,
            prior,
            assisted=ex.is_assisted,
            measure=ex.measure,
            rep_floor=program_slot.target_min if program_slot else None,
        )
    )
    row = SetLog(
        client_id=body.client_id,
        session_id=session.id,
        slot_key=body.slot_key,
        exercise_id=ex.id,
        set_index=body.set_index,
        weight_lb=body.weight_lb,
        reps=body.reps,
        seconds=body.seconds,
        rir=body.rir,
        is_pr=pr,
        logged_at=client_time(body.logged_at),
    )
    db.add(row)
    slot.done_as_id = ex.id
    # Workouts are never linear: logging works in any state and reopens an ended exercise.
    # (A Done exercise taking an extra set stays Done.)
    if slot.status in {"todo", "skipped", "stopped"}:
        slot.status = "active"
    db.commit()
    return set_dict(row)


@router.delete("/sessions/{date}/sets/{client_id:path}", status_code=204)
def undo_set(date: Date, client_id: str, db: DB) -> Response:
    session = get_session(db, date, create=False)
    row = db.scalar(select(SetLog).where(SetLog.client_id == client_id))
    if session is not None and row is not None and row.session_id == session.id:
        slot = session_slot(db, session, row.slot_key)
        db.delete(row)
        db.flush()
        left = db.scalar(
            select(SetLog).where(SetLog.session_id == session.id, SetLog.slot_key == row.slot_key)
        )
        if left is None:
            slot.done_as_id = None
        if slot.status == "done":
            slot.status = "active"
        db.commit()
    return Response(status_code=204)  # already gone is fine: the phone may retry


def recompute_prs(db: Session, exercise_id: int) -> None:
    """Every set of one exercise, oldest first, re-marked PR or not by the same rule as when it
    was logged (log_set): better than every earlier set, never in a session with a stop for it.
    Travel sets are left out on both sides."""
    ex = db.get(Exercise, exercise_id)
    if ex is None:
        return
    rows = db.execute(
        select(SetLog, WorkoutSession.date)
        .join(WorkoutSession, WorkoutSession.id == SetLog.session_id)
        .where(SetLog.exercise_id == exercise_id, ~SetLog.travel)
        .order_by(WorkoutSession.date, SetLog.logged_at, SetLog.set_index)
    ).all()
    stopped = set(
        db.scalars(select(StopEvent.session_id).where(StopEvent.exercise_id == exercise_id))
    )
    floors: dict[tuple[int, str], int | None] = {}
    prior: list[SetValue] = []
    for s, _ in rows:
        key = (s.session_id, s.slot_key)
        if key not in floors:
            slot = db.scalar(
                select(SessionSlot).where(
                    SessionSlot.session_id == s.session_id, SessionSlot.slot_key == s.slot_key
                )
            )
            program_slot = (
                db.get(ProgramSlot, slot.program_slot_id) if slot and slot.program_slot_id else None
            )
            floors[key] = program_slot.target_min if program_slot else None
        value = SetValue(s.weight_lb, s.reps, s.seconds)
        s.is_pr = s.session_id not in stopped and is_pr(
            value, prior, assisted=ex.is_assisted, measure=ex.measure, rep_floor=floors[key]
        )
        prior.append(value)


@router.delete("/sets/{client_id:path}", status_code=204)
def delete_set(client_id: str, db: DB) -> Response:
    """Deletes a logged set from history (the exercise card), on any date. The session's state
    (Done, Skipped, ...) is left as it was; the exercise's PRs are worked out again, so records
    and charts follow. Already gone is fine: the phone may send it twice."""
    row = db.scalar(select(SetLog).where(SetLog.client_id == client_id))
    if row is not None:
        exercise_id = row.exercise_id
        db.delete(row)
        db.flush()
        recompute_prs(db, exercise_id)
        db.commit()
    return Response(status_code=204)


class StopIn(BaseModel):
    client_id: str = Field(min_length=1, max_length=80)
    slot_key: str
    exercise_id: int
    set_index: int = Field(ge=0)
    weight_lb: float | None = None
    symptom: str = Field(min_length=1, max_length=60)
    note: str | None = None


@router.post("/sessions/{date}/stops", status_code=201)
def stop(date: Date, body: StopIn, response: Response, db: DB) -> dict:
    """Records a stop. One per slot and day: stopping again after the exercise was reopened
    replaces the earlier stop (a retry of the same stop changes nothing)."""
    session = get_session(db, date)
    slot = session_slot(db, session, body.slot_key)
    exercise_or_404(db, body.exercise_id)
    existing = db.scalar(
        select(StopEvent).where(
            (StopEvent.client_id == body.client_id)
            | ((StopEvent.session_id == session.id) & (StopEvent.slot_key == body.slot_key))
        )
    )
    if existing is not None:
        for field, value in body.model_dump().items():
            setattr(existing, field, value)
        row = existing
        response.status_code = 200
    else:
        row = StopEvent(session_id=session.id, **body.model_dump())
        db.add(row)
    slot.status = "stopped"
    slot.done_as_id = body.exercise_id
    db.commit()
    return stop_dict(row)


@router.delete("/sessions/{date}/stops/{client_id:path}", status_code=204)
def undo_stop(date: Date, client_id: str, db: DB) -> Response:
    """Undo stop: deletes the stop event everywhere (history, calendar, records) and reopens
    the exercise. Already gone is fine: the phone may retry."""
    session = get_session(db, date, create=False)
    row = db.scalar(select(StopEvent).where(StopEvent.client_id == client_id))
    if session is not None and row is not None and row.session_id == session.id:
        slot = session_slot(db, session, row.slot_key)
        db.delete(row)
        db.flush()
        if slot.status == "stopped":
            logged = db.scalar(
                select(SetLog).where(
                    SetLog.session_id == session.id, SetLog.slot_key == row.slot_key
                )
            )
            slot.status = "active" if logged is not None else "todo"
            if logged is None:
                slot.done_as_id = None
        db.commit()
    return Response(status_code=204)


class SwapIn(BaseModel):
    exercise_id: int | None = None


@router.post("/sessions/{date}/slots/{slot_key}/swap")
def swap(date: Date, slot_key: str, body: SwapIn, db: DB) -> dict:
    session = get_session(db, date)
    slot = session_slot(db, session, slot_key)
    if body.exercise_id is not None:
        exercise_or_404(db, body.exercise_id)
    planned = db.get(ProgramSlot, slot.program_slot_id) if slot.program_slot_id else None
    slot.swapped_to_id = (
        None if planned and body.exercise_id == planned.exercise_id else body.exercise_id
    )
    db.commit()
    return session_dict(db, session)


@router.post("/sessions/{date}/slots/{slot_key}/later")
def later(date: Date, slot_key: str, db: DB) -> dict:
    """Moves the slot to the bottom of today's order."""
    session = get_session(db, date)
    slot = session_slot(db, session, slot_key)
    others = [s for s in session.slots if s is not slot]
    for k, s in enumerate(others):
        s.position = k
    slot.position = len(others)
    slot.later = True
    if slot.status == "active":
        slot.status = "todo"
    db.commit()
    session.slots.sort(key=lambda s: s.position)
    return session_dict(db, session)


# ---------------------------------------------------------------- notes


class NoteIn(BaseModel):
    kind: str
    text: str = Field(min_length=1, max_length=2000)
    exercise_id: int | None = None
    date: Date | None = None  # required for session notes
    cap_lb: float | None = None


@router.post("/notes", status_code=201)
def add_note(body: NoteIn, db: DB) -> dict:
    if body.kind not in {k.value for k in NoteKind}:
        raise HTTPException(422, f"Unknown note kind {body.kind}")
    if body.exercise_id is not None:
        exercise_or_404(db, body.exercise_id)
    session_id = None
    if body.kind == NoteKind.SESSION.value:
        if body.date is None:
            raise HTTPException(422, "A session note needs the session date")
        session_id = get_session(db, body.date).id
    elif body.exercise_id is None:
        raise HTTPException(422, "A pinned note needs an exercise")
    note = Note(
        kind=body.kind,
        text=body.text,
        exercise_id=body.exercise_id,
        session_id=session_id,
        cap_lb=body.cap_lb,
    )
    db.add(note)
    db.commit()
    return note_dict(note)


@router.delete("/notes/{note_id}", status_code=204)
def delete_note(note_id: int, db: DB) -> Response:
    note = db.get(Note, note_id)
    if note is not None:
        if note.program_version_id is not None:
            raise HTTPException(409, "Program notes change through the program, not here")
        db.delete(note)
        db.commit()
    return Response(status_code=204)


# ---------------------------------------------------------------- account settings

# Every setting and its default for a new account.
#   rest_timer_mode: off | set (after every set) | exercise (once the exercise's last planned
#                    set is logged)
#   rest_default_s:  rest length when the program gives none; 15 s steps
#   travel:          Today shows the travel routine until this is switched off
SETTINGS = {"rest_timer_mode": "set", "rest_default_s": 90, "travel": False}
REST_MODES = ("off", "set", "exercise")


def settings_dict(db: Session) -> dict:
    out = dict(SETTINGS)
    for row in db.scalars(select(AccountSetting)):
        if row.key in SETTINGS:
            out[row.key] = row.value.get("v", SETTINGS[row.key])
    # Older app copies (still cached on a phone until it updates) read an on/off flag.
    out["rest_timer"] = out["rest_timer_mode"] != "off"
    # Whether there is a travel routine to switch to (see put_travel_routine).
    out["travel_routine"] = active_version(db, ProgramKind.TRAVEL) is not None
    return out


class SettingsIn(BaseModel):
    # A field left out is unchanged.
    rest_timer_mode: Literal["off", "set", "exercise"] | None = None
    rest_default_s: int | None = Field(default=None, ge=15, le=600, multiple_of=15)
    travel: bool | None = None
    # Sent by older app copies: off, or on (after every set unless a mode is already chosen).
    rest_timer: bool | None = None


def save_setting(db: Session, key: str, value) -> None:
    row = db.get(AccountSetting, key)
    if row is None:
        db.add(AccountSetting(key=key, value={"v": value}))
    else:
        row.value = {"v": value}


@router.get("/settings")
def get_settings(db: DB) -> dict:
    return settings_dict(db)


@router.put("/settings")
def put_settings(body: SettingsIn, db: DB) -> dict:
    if body.rest_timer is not None and body.rest_timer_mode is None:
        current = settings_dict(db)["rest_timer_mode"]
        mode = "off" if not body.rest_timer else (current if current != "off" else "set")
        save_setting(db, "rest_timer_mode", mode)
    for key in SETTINGS:
        value = getattr(body, key)
        if value is not None:
            save_setting(db, key, value)
    db.commit()
    return settings_dict(db)


class TravelRoutineIn(BaseModel):
    enabled: bool


@router.put("/travel-routine")
def put_travel_routine(body: TravelRoutineIn, db: DB) -> dict:
    """Turns the travel routine on (the shipped one, unless one was imported) or off."""
    travel_importer.enable(db, body.enabled)
    if not body.enabled:
        save_setting(db, "travel", False)
        db.commit()
    return settings_dict(db)


# ---------------------------------------------------------------- body metrics

# kind -> (API field, unit)
METRICS = {"bodyweight": ("bodyweight_lb", "lb"), "waist": ("waist_in", "in")}


def metrics_for(db: Session, on: Date) -> dict:
    rows = db.scalars(select(BodyMetric).where(BodyMetric.date == on))
    out = {"date": on.isoformat(), "bodyweight_lb": None, "waist_in": None}
    for m in rows:
        if m.kind in METRICS:
            out[METRICS[m.kind][0]] = m.value
    return out


class MetricsIn(BaseModel):
    # A field left out is unchanged; null removes that measurement for the day.
    bodyweight_lb: float | None = Field(default=None, gt=0, lt=1000)
    waist_in: float | None = Field(default=None, gt=0, lt=200)


@router.get("/body-metrics")
def list_metrics(db: DB, start: Date | None = None, end: Date | None = None) -> dict:
    q = select(BodyMetric).order_by(BodyMetric.date)
    if start is not None:
        q = q.where(BodyMetric.date >= start)
    if end is not None:
        q = q.where(BodyMetric.date <= end)
    by_date: dict[Date, dict] = {}
    for m in db.scalars(q):
        if m.kind not in METRICS:
            continue
        entry = by_date.setdefault(
            m.date, {"date": m.date.isoformat(), "bodyweight_lb": None, "waist_in": None}
        )
        entry[METRICS[m.kind][0]] = m.value
    return {"entries": list(by_date.values())}


@router.put("/body-metrics/{date}")
def put_metrics(date: Date, body: MetricsIn, db: DB) -> dict:
    for kind, (field, unit) in METRICS.items():
        if field not in body.model_fields_set:
            continue
        value = getattr(body, field)
        row = db.scalar(select(BodyMetric).where(BodyMetric.date == date, BodyMetric.kind == kind))
        if value is None:
            if row is not None:
                db.delete(row)
        elif row is None:
            db.add(BodyMetric(date=date, kind=kind, value=value, unit=unit))
        else:
            row.value = value
    db.commit()
    return metrics_for(db, date)


@router.delete("/body-metrics/{date}", status_code=204)
def delete_metrics(date: Date, db: DB) -> Response:
    for row in db.scalars(select(BodyMetric).where(BodyMetric.date == date)):
        db.delete(row)
    db.commit()
    return Response(status_code=204)


# ---------------------------------------------------------------- library and cards


@router.get("/exercises")
def library(db: DB) -> dict:
    version = active_version(db)
    versions = active_versions(db)
    days: dict[int, list[str]] = defaultdict(list)
    for day in (d for v in versions for d in v.days):
        for ex_id in slot_exercise_ids(day):
            if day_label(day) not in days[ex_id]:
                days[ex_id].append(day_label(day))
    subs = set(
        db.scalars(
            select(Swap.substitute_id).where(Swap.program_version_id.in_([v.id for v in versions]))
        )
    )
    out = []
    for ex in db.scalars(select(Exercise).order_by(Exercise.name)):
        if ex.routine:
            continue
        # The last gym session if there is one: it is the one to compare with.
        last = last_sets(db, ex.id, Date.max) or last_sets(db, ex.id, Date.max, travel=True)
        out.append(
            {
                "id": ex.id,
                "name": ex.name,
                "region": ex.region or "Other",
                "muscle": ex.muscle or "Other",
                "equipment": ex.equipment,
                "assisted": ex.is_assisted,
                "measure": ex.measure,
                "per_side": ex.per_side,
                "days": days.get(ex.id, []),
                "substitute": ex.id in subs and ex.id not in days,
                "has_video": bool(ex.media),
                "excluded": None
                if ex.exclusion is None
                else {
                    "kind": ex.exclusion.kind,
                    "label": ex.exclusion.label,
                    "reason": ex.exclusion.reason,
                    "revisit": ex.exclusion.revisit,
                },
                "last": last[0] if last else None,
                "last_sets": last,  # set by set, to prefill an exercise added to today
            }
        )
    return {"version": version.label if version else None, "exercises": out}


class ExercisePatch(BaseModel):
    # True / False overrides the program's wording; None goes back to following it.
    assisted: bool | None = None


@router.patch("/exercises/{exercise_id}")
def patch_exercise(exercise_id: int, body: ExercisePatch, db: DB) -> dict:
    ex = exercise_or_404(db, exercise_id)
    if "assisted" in body.model_fields_set:
        ex.assisted_override = body.assisted
    db.commit()
    return {"id": ex.id, "assisted": ex.is_assisted, "assisted_override": ex.assisted_override}


@router.get("/exercises/{exercise_id}")
def card(exercise_id: int, db: DB) -> dict:
    ex = exercise_or_404(db, exercise_id)
    versions = active_versions(db)
    day_names = slot_names(versions)
    summary = exercise_summary(db, ex, versions, Date.max, day_names)
    plan = []
    for day in (d for v in versions for d in v.days):
        for slot in day.slots:
            # A rotating slot: this exercise's own rounds and dose.
            turns = [r for r in slot.rotation or [] if r["exercise_id"] == exercise_id]
            planned = exercise_id in (slot.exercise_id, slot.alt_exercise_id)
            if turns or (planned and not slot.rotation):
                plan.append(
                    {
                        "day": day_label(day),
                        "code": slot.code,
                        "sets_text": str(len(turns)) if turns else slot.sets_text,
                        "target_text": turns[0]["text"] if turns else slot.target_text,
                        "optional": slot.optional,
                    }
                )
    sessions = []
    rows = db.execute(
        select(WorkoutSession)
        .join(SetLog, SetLog.session_id == WorkoutSession.id, isouter=True)
        .join(StopEvent, StopEvent.session_id == WorkoutSession.id, isouter=True)
        .where((SetLog.exercise_id == ex.id) | (StopEvent.exercise_id == ex.id))
        .order_by(WorkoutSession.date)
        .distinct()
    ).scalars()
    for session in rows:
        all_sets = list(
            db.scalars(
                select(SetLog)
                .where(SetLog.session_id == session.id, SetLog.exercise_id == ex.id)
                .order_by(SetLog.set_index)
            )
        )
        stop_rows = list(
            db.scalars(
                select(StopEvent).where(
                    StopEvent.session_id == session.id, StopEvent.exercise_id == ex.id
                )
            )
        )
        note = db.scalar(
            select(Note).where(Note.session_id == session.id, Note.exercise_id == ex.id)
        )
        # Done in both the gym and the travel workout of one day: two entries.
        for travel in (False, True):
            sets = [s for s in all_sets if s.travel == travel]
            stop_row = next((s for s in stop_rows if s.travel == travel), None)
            if not sets and stop_row is None:
                continue
            sessions.append(
                {
                    "date": session.date.isoformat(),
                    "travel": travel,
                    "sets": [set_dict(s) for s in sets],
                    # This exercise's time that session: first to last logged set.
                    "duration_s": span_seconds([s.logged_at for s in sets]),
                    "stop": stop_dict(stop_row) if stop_row else None,
                    "note": note.text if note else "",
                }
            )
    related = {}
    for other_id in [sw["id"] for sw in summary["swaps"]] + summary["same"]:
        other = db.get(Exercise, other_id)
        if other is not None:
            related[other.id] = exercise_summary(db, other, versions, Date.max, day_names)
    excl = ex.exclusion
    return {
        **summary,
        "related": related,
        "plan": plan,
        "excluded": None
        if excl is None
        else {
            "kind": excl.kind,
            "label": excl.label,
            "reason": excl.reason,
            "revisit": excl.revisit,
        },
        "media": [{"kind": m.kind, "label": m.label, "url": m.url} for m in ex.media],
        "sessions": sessions,
    }
