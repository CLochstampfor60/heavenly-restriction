"""Import the owner's travel routine (.xlsx) as its own program version, kind "travel".

    .\\.venv\\Scripts\\python -m app.importer <file.xlsx>     # recognized by its tabs

The app also ships one travel routine, routines/travel.json: the rows of such a workbook. It is off
until someone turns it on in Settings (`enable`), and is read by the same code.

The "... Routine" tab has three parts: a warm-up and a cool-down (checklist items) and the main
circuit (rounds, logged as sets). The "Setup ..." tab gives ranked alternatives for one movement
(they become its swaps) and the movements that stay off the list (excluded, with the reason).

Exercises already in the library are reused and never changed; missing ones are added. Whatever
does not map cleanly goes to the travel part of the obstacles report, as in app/importer.py.
"""

from __future__ import annotations

import json
import re
from dataclasses import dataclass, field
from datetime import UTC, datetime
from pathlib import Path

import openpyxl
from sqlalchemy import delete, select
from sqlalchemy.orm import Session

from app.importer import (
    MUSCLES,
    ExclusionSpec,
    Parsed,
    SwapSpec,
    Target,
    activate,
    canonical,
    equipment_for,
    obstacle_lines,
    parens,
    region_for,
    rows_of,
    save_report,
    split_report,
    strip_parens,
    tokens,
)
from app.models import (
    TRAVEL_PREFIX,
    Block,
    Exclusion,
    ExclusionKind,
    Exercise,
    Measure,
    Note,
    NoteKind,
    ProgramDay,
    ProgramKind,
    ProgramSlot,
    ProgramVersion,
    Swap,
)

SHIPPED = Path(__file__).parent / "routines" / "travel.json"

PARTS = [("WARM", Block.WARMUP), ("CIRCUIT", Block.MAIN), ("COOL", Block.COOLDOWN)]
KEY_LETTER = {Block.WARMUP: "W", Block.MAIN: "", Block.COOLDOWN: "C"}
HEADERS = {
    "name": ("movement", "exercise"),
    "dose": ("dose", "reps / time", "reps"),
    "target": ("pattern", "target"),
    "notes": ("notes / cues", "notes", "cues"),
}
# The sheet gives a pattern (push, pull, legs), not a muscle: the library's muscle for a movement
# added by this import comes from its name. First match wins.
MOVEMENTS = [
    ("hip thrust", "glutes"),
    ("bridge", "glutes"),
    ("squat", "quads"),
    ("row", "mid-back"),
    ("prone", "mid-back"),
    ("push", "chest"),
    ("press", "chest"),
    ("side plank", "anti-lateral-flexion"),
    ("plank", "anti-extension"),
]


@dataclass
class Station:
    """One line of the routine."""

    block: Block
    number: str
    wording: str
    dose: str
    target: str
    note: str
    row: int
    short: bool = False
    rotation: list[tuple[str, str]] = field(default_factory=list)  # (exercise, dose) per round
    setup: str = ""

    @property
    def key(self) -> str:
        return f"{TRAVEL_PREFIX}{KEY_LETTER[self.block]}{self.number}"


@dataclass
class Travel(Parsed):
    tab: str = ""
    setup_tab: str = "Setup"
    subtitle: str = ""
    circuit: dict = field(default_factory=dict)
    stations: list[Station] = field(default_factory=list)
    notes: list[str] = field(default_factory=list)
    how: dict[int, tuple[str, str]] = field(default_factory=dict)  # swap rank -> (how, why)


def is_travel(path: Path) -> bool:
    wb = openpyxl.load_workbook(path, read_only=True)
    try:
        return any("travel" in name.lower() for name in wb.sheetnames)
    finally:
        wb.close()


# ---------------------------------------------------------------- reading


def lead_target(dose: str) -> Target | None:
    """The count a dose starts with: '10-15', '8 each letter', '25 s/side', '8/side slow'."""
    m = re.match(r"(\d+)(?:\s*-\s*(\d+))?\s*(s\b|sec\b)?\s*(/\s*side\b)?", dose, re.I)
    if not m:
        return None
    lo = int(m.group(1))
    measure = Measure.SECONDS if m.group(3) else Measure.REPS
    return Target(measure.value, lo, int(m.group(2) or lo), bool(m.group(4)))


def parse_circuit(parsed: Travel, row: int, line: str) -> None:
    rounds = re.search(r"(\d+)\s*rounds", line, re.I)
    times = re.search(r"(\d+)\s*s\s*work\s*/\s*(\d+)\s*s\s*rest", line, re.I)
    between = re.search(r"(\d+)\s*(min|s)\s*between rounds", line, re.I)
    if not rounds or not times:
        raise ValueError(f"Row {row}: the circuit needs 'N rounds' and 'N s work / N s rest'.")
    rest = int(times.group(2))
    if between:
        round_rest = int(between.group(1)) * (60 if between.group(2).lower() == "min" else 1)
    else:
        round_rest = rest
        parsed.flag(parsed.tab, row, line, "No rest between rounds given; same as between moves.")
    parsed.circuit = {
        "rounds": int(rounds.group(1)),
        "work_s": int(times.group(1)),
        "rest_s": rest,
        "round_rest_s": round_rest,
    }


def parse_rotation(note: str) -> list[tuple[str, str]]:
    """'Round 1: A, 8/side. Round 2: B, 30 s.' -> [(A, 8/side), (B, 30 s)], in round order."""
    found = re.findall(r"Round\s+(\d+):\s*([^,.]+),\s*([^.]+)\.", note, re.I)
    ordered = sorted(found, key=lambda f: int(f[0]))
    return [(name.strip(), dose.strip()) for _, name, dose in ordered]


def header_columns(values: list[str]) -> dict[str, int]:
    return {
        key: k
        for key, names in HEADERS.items()
        for k, value in enumerate(values)
        if value.lower() in names
    }


def parse_routine(parsed: Travel, ws) -> None:
    block: Block | None = None
    cols: dict[str, int] = {}
    short: set[str] = set()
    rows = rows_of(ws)
    parsed.subtitle = rows[1][1][0] if len(rows) > 1 else ""
    for row, values in rows[2:]:
        first = values[0]
        if first.upper().startswith("PART "):
            block = next((b for word, b in PARTS if word in first.upper()), None)
            if block is None:
                parsed.flag(parsed.tab, row, first, "Unknown part; its lines are not imported.")
            if block is Block.MAIN:
                parse_circuit(parsed, row, first)
            continue
        if first == "#":
            cols = header_columns(values)
            continue
        if not re.fullmatch(r"\d+", first):  # a line of text
            m = re.search(r"movements?\s+([\d,\s]+(?:and\s+\d+)?)\s+only", first, re.I)
            if m:
                short = set(re.findall(r"\d+", m.group(1)))
            else:
                parsed.flag(parsed.tab, row, first, "Text with no place in the app; not shown.")
            parsed.notes.append(first)
            continue
        if block is None:
            continue
        cell = {key: values[k] for key, k in cols.items()}
        st = Station(
            block=block,
            number=first,
            wording=cell.get("name", ""),
            dose=cell.get("dose", ""),
            target=cell.get("target", ""),
            note=cell.get("notes", ""),
            row=row,
        )
        if block is Block.MAIN:
            st.rotation = parse_rotation(st.note)
            if "rotate" in st.wording.lower() and not st.rotation:
                parsed.flag(parsed.tab, row, st.wording, "Rotates, but its rounds were not read.")
        if " + " in strip_parens(st.wording):
            parsed.flag(parsed.tab, row, st.wording, "Two movements in one line; kept as one.")
        parsed.stations.append(st)
    for st in parsed.stations:
        st.short = st.block is Block.MAIN and st.number in short
    if not short:
        parsed.flag(parsed.tab, "-", "Short version", "No 'movements N, N only' line; no switch.")


def filled(values: list[str]) -> int:
    return sum(1 for v in values if v)


def sections(ws) -> list[tuple[int, str, list[tuple[int, list[str]]]]]:
    """The setup tab as (row, heading, rows under it). A heading is a line starting in capitals."""
    out: list[tuple[int, str, list]] = []
    for row, values in rows_of(ws)[2:]:
        if filled(values) == 1 and strip_parens(re.split(r"\s—\s|:", values[0])[0]).isupper():
            out.append((row, values[0], []))
        elif out:
            out[-1][2].append((row, values))
    return out


def parse_setup(parsed: Travel, ws) -> None:
    tab = parsed.setup_tab
    main = [s for s in parsed.stations if s.block is Block.MAIN]
    for start, heading, rows in sections(ws):
        table = [(r, v) for r, v in rows if filled(v) > 1]
        kind = table[0][1][0].lower() if table else ""
        # "<MOVEMENT> - SETUP ...": steps for one movement of the circuit.
        about = tokens(heading.split(" — ")[0])
        owner = next((s for s in main if tokens(strip_parens(s.wording)) == about), None)
        if kind == "step" and owner is not None:
            owner.setup = " ".join(f"{v[0]}: {v[1]}" for _, v in table[1:])
        elif kind == "alternative":
            parse_alternatives(parsed, start, heading, table[1:], main)
        elif kind == "do not do":
            for r, v in table[1:]:
                parsed.exclusions.append(exclusion_from(r, v))
        else:
            last = rows[-1][0] if rows else start
            parsed.flag(tab, f"{start}-{last}", heading, "No place for this in the app; left out.")
            continue
        for r, v in rows:
            if filled(v) == 1:
                parsed.flag(tab, r, v[0], "Text with no place in the app; not shown.")


def parse_alternatives(parsed: Travel, start: int, heading: str, table, main) -> None:
    """'... ROW ALTERNATIVES': ranked swaps for the one circuit movement with that word."""
    tab = parsed.setup_tab
    word = re.search(r"(\S+)\s+ALTERNATIVES", heading, re.I)
    owners = [s for s in main if word and tokens(word.group(1)) <= tokens(s.wording)]
    if len(owners) != 1:
        parsed.flag(tab, start, heading, "Not clear which movement these are for; not imported.")
        return
    spec = SwapSpec(primary=owners[0].wording, subs=[], row=start)
    for r, v in table:
        m = re.match(r"(\d+)\.\s*(.+)", v[0])
        if not m:
            parsed.flag(tab, r, v[0], "Alternative without a rank; not imported.")
            continue
        rank = int(m.group(1))
        spec.subs.append((rank, m.group(2)))
        parsed.how[rank] = (v[1], v[2] if len(v) > 2 else "")
    parsed.swaps.append(spec)


def exclusion_from(row: int, values: list[str]) -> ExclusionSpec:
    reason = values[1]
    instead = values[2] if len(values) > 2 else ""
    lead = reason.split(" — ")[0]  # "Part - why": the label is what comes first
    return ExclusionSpec(
        movement=values[0],
        kind=ExclusionKind.SPINE_JOINT.value,
        label=lead.upper() if lead != reason and len(lead) <= 20 else "TRAVEL",
        reason=f"{reason} Instead: {instead}" if instead else reason,
        revisit="",
        row=row,
    )


def open_book(path: Path) -> openpyxl.Workbook:
    if path.suffix != ".json":
        return openpyxl.load_workbook(path, data_only=True)
    wb = openpyxl.Workbook()
    wb.remove(wb.active)
    for title, rows in json.loads(path.read_text(encoding="utf-8"))["tabs"].items():
        ws = wb.create_sheet(title)
        width = max(len(values) for values in rows)
        for r, values in enumerate(rows, start=1):
            for c in range(1, width + 1):
                ws.cell(r, c, values[c - 1] if c <= len(values) else None)
    return wb


def parse(path: Path) -> Travel:
    wb = open_book(path)
    routine = next(ws for ws in wb.worksheets if "travel" in ws.title.lower())
    dated = re.search(r"\d{1,2}-\d{1,2}-\d{4}", path.stem)
    parsed = Travel(
        label=f"Travel {dated.group(0)}" if dated else "Travel",
        title=rows_of(routine)[0][1][0],
        tab=routine.title,
    )
    parse_routine(parsed, routine)
    if not parsed.circuit or not any(s.block is Block.MAIN for s in parsed.stations):
        raise ValueError(f"No main circuit found on the '{routine.title}' tab.")
    for ws in wb.worksheets:
        if ws is routine:
            continue
        if ws.title.lower().startswith("setup"):
            parsed.setup_tab = ws.title
            parse_setup(parsed, ws)
        else:
            parsed.flag(ws.title, f"1-{ws.max_row}", "Whole tab", "Not a tab this import reads.")
    return parsed


# ---------------------------------------------------------------- writing


class Library:
    """Finds exercises by name; adds missing ones. An existing exercise is never changed."""

    def __init__(self, db: Session, parsed: Travel):
        self.db = db
        self.parsed = parsed
        self.all = list(db.scalars(select(Exercise)))

    def find(self, wording: str) -> Exercise | None:
        """The same words in any order ('Stretch (standing)' is 'Standing Stretch'), else the
        same name without its parentheses."""
        for want in (tokens(wording), tokens(canonical(wording))):
            for ex in self.all:
                if tokens(ex.name) == want:
                    return ex
        return None

    def get(self, wording: str, tab: str, row: int, **fields) -> Exercise:
        ex = self.find(wording)
        if ex is not None:
            return ex
        ex = Exercise(name=canonical(wording), **{k: v for k, v in fields.items() if v is not None})
        self.db.add(ex)
        self.db.flush()
        self.all.append(ex)
        where = f"{ex.region or 'Other'} / {ex.muscle or 'Other'}"
        self.parsed.flag(
            tab, row, f"Added to the library: {ex.name}", f"No such exercise yet; filed {where}."
        )
        return ex


def muscle_for(name: str) -> tuple[str | None, str | None]:
    key = next((muscle for word, muscle in MOVEMENTS if word in name.lower()), None)
    return MUSCLES[key] if key else (None, None)


def write(db: Session, parsed: Travel, source_name: str) -> ProgramVersion:
    version = db.scalar(select(ProgramVersion).where(ProgramVersion.label == parsed.label))
    if version is None:
        version = ProgramVersion(label=parsed.label)
        db.add(version)
    version.title = parsed.title
    version.source_name = source_name
    version.imported_at = datetime.now(UTC)
    activate(db, version, ProgramKind.TRAVEL)
    db.flush()
    # Rebuilt on every import. Exclusions from an older travel version go too: the newest list
    # is the one that holds.
    db.execute(delete(Note).where(Note.program_version_id == version.id))
    db.execute(delete(Swap).where(Swap.program_version_id == version.id))
    travel = select(ProgramVersion.id).where(ProgramVersion.kind == ProgramKind.TRAVEL.value)
    db.execute(delete(Exclusion).where(Exclusion.program_version_id.in_(travel)))

    day = next(iter(version.days), None) or ProgramDay(key="travel", version=version)
    day.weekday = 0  # not used: the routine can be done on any day
    day.name = "Travel"
    day.title, day.subtitle, day.notes = parsed.title, parsed.subtitle, parsed.notes
    day.circuit = parsed.circuit
    db.add(day)
    db.flush()

    library = Library(db, parsed)
    used = write_stations(db, library, version, day, parsed)
    write_swaps(db, library, version, parsed, used)
    write_exclusions(db, library, version, parsed)
    db.flush()
    db.expire(day, ["slots"])
    return version


def rotation_entry(library: Library, parsed: Travel, st: Station, name: str, dose: str) -> dict:
    target = lead_target(dose)
    region, muscle = muscle_for(name)
    ex = library.get(
        name,
        parsed.tab,
        st.row,
        region=region or "Core",
        muscle=muscle,
        measure=target.measure if target else None,
        per_side=target.per_side if target else None,
    )
    return {
        "exercise_id": ex.id,
        "measure": target.measure if target else Measure.REPS.value,
        "target_min": target.lo if target else None,
        "target_max": target.hi if target else None,
        "per_side": bool(target and target.per_side),
        "text": dose,
    }


def write_stations(db: Session, library: Library, version, day, parsed: Travel) -> dict:
    """The slots. Returns the circuit's exercises by the wording they came from."""
    existing = {s.key: s for s in day.slots}
    used: dict[str, Exercise] = {}
    for position, st in enumerate(parsed.stations):
        circuit = st.block is Block.MAIN
        target = lead_target(st.dose) if circuit else None
        rotation = [rotation_entry(library, parsed, st, n, d) for n, d in st.rotation] or None
        if rotation:
            ex = db.get(Exercise, rotation[0]["exercise_id"])
        else:
            region, muscle = muscle_for(st.wording) if circuit else region_for(st.target)
            ex = library.get(
                st.wording,
                parsed.tab,
                st.row,
                region=region,
                muscle=muscle,
                equipment=equipment_for(canonical(st.wording))
                or ("Bodyweight" if circuit else None),
                measure=target.measure if target else None,
                per_side=target.per_side if target else None,
                # A whole sequence done once, as in the gym program: not a library exercise.
                routine=st.dose.lower().startswith("1 round") or None,
            )
            if circuit:
                used[st.wording] = ex
        if circuit and target is None and not rotation:
            parsed.flag(parsed.tab, st.row, f"{st.wording}: '{st.dose}'", "No count to prefill.")

        slot = existing.pop(st.key, None) or ProgramSlot(key=st.key, day=day)
        slot.position = position
        slot.block = st.block.value
        slot.code = f"{KEY_LETTER[st.block]}{st.number}"
        slot.pattern = st.target.upper() if st.target.upper() in ("PUSH", "PULL", "CORE") else None
        slot.exercise_id = ex.id
        slot.display_name = st.wording
        slot.target_muscle = None if circuit else st.target or None
        slot.sets_min = slot.sets_max = parsed.circuit["rounds"] if circuit else None
        slot.sets_text = str(parsed.circuit["rounds"]) if circuit else st.dose
        slot.measure = target.measure if target else Measure.REPS.value
        slot.target_min = target.lo if target else None
        slot.target_max = target.hi if target else None
        slot.target_text = "changes each round" if rotation else st.dose or None
        slot.per_side = bool(target and target.per_side)
        slot.optional = False
        slot.rest_s = parsed.circuit["rest_s"] if circuit else None
        slot.loggable = circuit
        slot.rotation = rotation
        slot.short = st.short
        db.add(slot)
        db.flush()
        for note in (st.note, st.setup):
            if note:
                db.add(
                    Note(
                        kind=NoteKind.CUE.value,
                        text=note,
                        # A rotating slot's note is about all its rounds, so it stays on the slot.
                        exercise_id=None if rotation else ex.id,
                        program_version_id=version.id,
                        program_slot_id=slot.id,
                    )
                )
    for slot in existing.values():
        db.delete(slot)
    db.flush()
    return used


def write_swaps(db: Session, library: Library, version, parsed: Travel, used: dict) -> None:
    tab = parsed.setup_tab
    for spec in parsed.swaps:
        primary = used[spec.primary]
        taken = {primary.id}
        for rank, wording in spec.subs:
            how, why = parsed.how[rank]
            if re.search(r"\bgym$", wording, re.I):
                parsed.flag(tab, spec.row, wording, "A place, not a movement; not imported.")
                continue
            # "More of <a movement of the circuit>" is that movement.
            inside = [
                ex
                for ex in used.values()
                if ex.id != primary.id and tokens(ex.name) < tokens(wording)
            ]
            if len(inside) == 1:
                sub = inside[0]
                parsed.flag(tab, spec.row, wording, f"Logged as '{sub.name}'; the dose is not set.")
            else:
                sub = library.get(
                    wording,
                    tab,
                    spec.row,
                    region=primary.region,
                    muscle=primary.muscle,
                    equipment=equipment_for(canonical(wording)),
                    per_side=bool(re.search(r"\d\s*(?:per|/)\s*side\b", how, re.I)) or None,
                )
            if sub.id in taken or sub.exclusion is not None:
                parsed.flag(tab, spec.row, wording, "Already listed, or excluded; not imported.")
                continue
            taken.add(sub.id)
            if not inside:
                db.add(
                    Note(
                        kind=NoteKind.CUE.value,
                        text=how,
                        exercise_id=sub.id,
                        program_version_id=version.id,
                    )
                )
            db.add(
                Swap(
                    program_version_id=version.id,
                    exercise_id=primary.id,
                    substitute_id=sub.id,
                    rank=rank,
                    note=why or parens(wording),
                )
            )
    db.flush()


def planned_ids(db: Session) -> set[int]:
    """Every exercise an active program plans or offers as a swap: never excluded by this import."""
    ids: set[int] = set()
    for version in db.scalars(select(ProgramVersion).where(ProgramVersion.active)):
        ids |= set(
            db.scalars(select(Swap.substitute_id).where(Swap.program_version_id == version.id))
        )
        for day in version.days:
            for s in day.slots:
                ids |= {s.exercise_id, s.alt_exercise_id}
                ids |= {r["exercise_id"] for r in s.rotation or []}
    return ids


def write_exclusions(db: Session, library: Library, version, parsed: Travel) -> None:
    tab = parsed.setup_tab
    planned = planned_ids(db)
    for spec in parsed.exclusions:
        ex = library.find(spec.movement)
        if ex is not None and ex.id in planned:
            parsed.flag(tab, spec.row, spec.movement, "In a program or a swap; not excluded.")
            continue
        if ex is not None:
            db.refresh(ex, ["exclusion"])
            if ex.exclusion is not None:
                parsed.flag(tab, spec.row, spec.movement, "Already excluded; that reason is kept.")
                continue
        if re.search(r",|\s/\s|\bor\b", canonical(spec.movement)):
            parsed.flag(tab, spec.row, spec.movement, "Names several movements; kept as one entry.")
        if ex is None:
            ex = library.get(spec.movement, tab, spec.row)
        db.add(
            Exclusion(
                exercise_id=ex.id,
                kind=spec.kind,
                label=spec.label,
                reason=spec.reason,
                program_version_id=version.id,
            )
        )


def write_report(parsed: Travel, source_name: str, path: Path) -> None:
    gym, _, manual = split_report(path)
    head = [
        "# Travel routine",
        "",
        f"From `{source_name}` ({parsed.label}) on {datetime.now().strftime('%Y-%m-%d %H:%M')}. "
        "Left out, simplified or worked out from the wording; worth a read.",
        "",
    ]
    save_report(path, gym, "\n".join(head + obstacle_lines(parsed)), manual)


def run(db: Session, path: Path, report: Path | None) -> tuple[ProgramVersion, Travel]:
    parsed = parse(path)
    version = write(db, parsed, path.name)
    db.commit()
    if report is not None:
        write_report(parsed, path.name, report)
    return version, parsed


def enable(db: Session, on: bool) -> None:
    """Settings > Travel routine. On: the newest travel version there is (an imported workbook is
    never replaced), else the shipped one. Off: no travel routine; everything logged stays."""
    kind = ProgramVersion.kind == ProgramKind.TRAVEL.value
    versions = list(
        db.scalars(select(ProgramVersion).where(kind).order_by(ProgramVersion.imported_at))
    )
    if not on:
        for version in versions:
            version.active = False
    elif not versions:
        write(db, parse(SHIPPED), SHIPPED.name)
    elif not any(version.active for version in versions):
        activate(db, versions[-1], ProgramKind.TRAVEL)
    db.commit()
