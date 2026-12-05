// Today's session. The program comes from stores/source (API or demo fixtures); what happens
// in the session (sets, stops, swaps, order, gear, checklist and cardio ticks) is kept in
// IndexedDB so a reload resumes where it left off, and in real mode is queued to the server.
import { db, dateKey } from '../db.js';
import { DEMO_SESSION, GEAR } from '../fixtures/demo.js';
import {
  canRemoveSet,
  cardioDefaults,
  circuitPhases,
  dedupeSwapGroups,
  firstUnfinished,
  fitSets,
  groupOf,
  isAddedId,
  isLogged,
  isTravelId,
  keepBlocksTogether,
  missedState,
  nextAddedId,
  nextSetIndex,
  nextStation,
  openAtFinish,
  pageList,
  placeAdded,
  placeholderFor,
  reopenSets,
  roundOf,
  sessionSeconds,
  spanSeconds,
  statusAfterLog,
  unstopSets,
  visibleIds,
} from '../logic.js';
import { e1rm, isPr } from '../prs.js';
import { prefs, setIntervalShown, setTravel } from './prefs.svelte.js';
import {
  BLOCKS,
  CATALOG,
  catalogFromLibrary,
  ensureExercise,
  HISTORY,
  loadLibrary,
  loadPlans,
  loadSource,
  PROGRAM,
  source,
} from './source.svelte.js';
import { change, enqueue, inTurn, onChange, track, write } from './commit.svelte.js';
import { onResult, startSync, syncNow } from './sync.svelte.js';

export { e1rm };

const today = dateKey();
const ENDED = ['done', 'stopped', 'skipped'];

// restToday: the pager's rest timer toggle for today only ('on' | 'off'), or null to follow
// Settings > Workout > Rest timer.
// order, slots, cardio: every workout of the day together (its own, the travel routine, and any
// program day it was switched to); order() and todayCardio() below give the ones shown. Their ids
// never clash (groupOf in logic.js), so switching back and forth loses nothing already logged.
// plan: the workout chosen for today only: 'travel', a weekday '0' to '6', or null (the day's own,
// or the travel routine while Travel is on).
// short: Short on time, the travel routine's shorter version, for today.
// startedAt / finishedAt: when Start workout and Finish workout were tapped (ISO), for timing.
export const day = $state({
  order: [],
  slots: {},
  cardio: [],
  gear: {},
  gearOpen: false,
  finished: false,
  short: false,
  plan: null,
  restToday: null,
  startedAt: null,
  finishedAt: null,
});
export const rest = $state({ running: false, endsAt: 0, total: 0, now: Date.now(), buzzed: false });
// The travel circuit's interval timer: when it started and was paused (ms), and its phases.
export const interval = $state({ startedAt: null, pausedAt: null, phases: [], now: Date.now() });
export const ui = $state({ swapFor: null, adding: false, menu: false, banner: null });
// Every function below that changes the workout is one change(): stored first, then shown.
track(day, rest, interval, ui);

function blankSlot(p) {
  return {
    id: p.id,
    exerciseId: p.exercise,
    plan: { ...p },
    status: 'todo',
    swappedTo: null,
    // The exercise actually done; fixed once the first set is logged.
    doneAs: null,
    later: false,
    // Today's planned set count after "+ Add set" / "Remove set"; null = the program's.
    planned: null,
    sets: Array.from({ length: p.loggable ? p.sets : 0 }, () => ({ status: 'todo' })),
  };
}

// A slot for an exercise added to today: no target of its own, `sets` sets to start with.
function addedSlot(id, exercise, sets) {
  const slot = blankSlot({
    id,
    exercise,
    added: true,
    alt: null,
    block: 'added',
    code: '+',
    optional: false,
    loggable: true,
    sets,
    setsMin: 1,
    setsText: String(sets),
    target: { measure: null, min: null, max: null, perSide: false, text: '' },
    rest: null,
    notes: [],
  });
  slot.planned = sets; // kept with the session, like any other change to today's set count
  return slot;
}

const blankCardio = (c) => ({ ...c, status: 'todo', log: cardioDefaults(c) });

// Puts another program day's slots and cardio into today (loadPlans() has run).
function bringDay(weekday) {
  const from = PROGRAM.days.find((d) => d.weekday === weekday);
  if (!from || weekday === PROGRAM.weekday) return;
  const ids = from.slots.map((p) => p.id).filter((id) => !day.slots[id]);
  for (const p of from.slots) day.slots[p.id] ??= blankSlot(p);
  day.order = [...day.order, ...ids];
  const cardio = from.cardio.filter((c) => !day.cardio.some((x) => x.id === c.id));
  day.cardio = [...day.cardio, ...cardio.map(blankCardio)];
}

function blankDay() {
  const planned = [...PROGRAM.slots, ...(PROGRAM.travel?.slots ?? [])];
  const slots = Object.fromEntries(planned.map((p) => [p.id, blankSlot(p)]));
  return {
    programKey: `${PROGRAM.version}/${PROGRAM.dayKey ?? PROGRAM.name}`,
    order: planned.map((p) => p.id),
    slots,
    // log: what is done on it (type, minutes, incline, mph, level), prefilled from the program.
    cardio: PROGRAM.cardio.map(blankCardio),
    gear: Object.fromEntries(GEAR.map((g) => [g, false])),
    gearOpen: false,
    finished: false,
    short: false,
    plan: null,
    restToday: null,
    startedAt: null,
    finishedAt: null,
  };
}

// First visit of the day in demo mode: start mid-workout, as in the design.
function applyDemoSeed() {
  for (const [id, status] of Object.entries(DEMO_SESSION.status)) day.slots[id].status = status;
  for (const [id, logged] of Object.entries(DEMO_SESSION.logged)) {
    const slot = day.slots[id];
    slot.doneAs = slot.exerciseId;
    logged.forEach((set, k) => {
      slot.sets[k] = { ...set, rir: null, status: 'done' };
    });
  }
  Object.assign(day.gear, DEMO_SESSION.gear);
  const resting = Object.keys(DEMO_SESSION.status).find((id) => DEMO_SESSION.status[id] === 'active');
  if (resting && DEMO_SESSION.restLeft) {
    startRest(restFor(day.slots[resting]));
    rest.endsAt = Date.now() + DEMO_SESSION.restLeft * 1000;
  }
}

// ---------- Persistence ----------

const setId = (slotId, k) => `${today}/${slotId}/${k}`;
const path = (rest = '') => `/api/sessions/${today}${rest}`;

function warn(error) {
  console.warn('Could not save to this device; the session will not survive a reload.', error);
}

function sessionRow() {
  return $state.snapshot({
    date: today,
    program: day.programKey,
    order: day.order,
    gear: day.gear,
    finished: day.finished,
    short: day.short,
    plan: day.plan,
    restToday: day.restToday,
    cardioLog: Object.fromEntries(day.cardio.map((c) => [c.id, c.log])),
    startedAt: day.startedAt,
    finishedAt: day.finishedAt,
    cardio: Object.fromEntries(day.cardio.map((c) => [c.id, c.status])),
    slots: Object.fromEntries(
      Object.values(day.slots).map((s) => [
        s.id,
        {
          status: s.status,
          swappedTo: s.swappedTo,
          doneAs: s.doneAs,
          later: s.later,
          planned: s.planned,
          ...(s.plan.added ? { exercise: s.exerciseId } : {}),
        },
      ]),
    ),
    rest: { running: rest.running, endsAt: rest.endsAt, total: rest.total },
    interval: { startedAt: interval.startedAt, pausedAt: interval.pausedAt, phases: interval.phases },
  });
}

// Another workout's slots are sent only while it is shown or once it was used today, so a gym
// day's session stays just the gym day's.
function sent(id) {
  return isAddedId(id) || ['', planGroup()].includes(groupOf(id)) || day.slots[id].status !== 'todo' || day.slots[id].doneAs != null;
}

// What the server keeps of the session-level state.
function serverState() {
  const cardio = day.cardio.filter((c) => ['', planGroup()].includes(groupOf(c.id)) || c.status !== 'todo');
  return {
    gear: { ...day.gear },
    cardio: Object.fromEntries(cardio.map((c) => [c.id, c.status])),
    finished: day.finished,
    rest_timer: day.restToday,
    cardio_log: Object.fromEntries(cardio.map((c) => [c.id, c.log])),
    started_at: day.startedAt,
    finished_at: day.finishedAt,
    short: day.short,
    plan: day.plan,
    order: day.order.filter(sent),
    added: day.order.filter(isAddedId),
    slots: Object.fromEntries(
      Object.values(day.slots).filter((s) => sent(s.id)).map((s) => [
        s.id,
        { status: s.status, swapped_to: s.plan.added ? s.exerciseId : s.swappedTo, done_as: s.doneAs, later: s.later, planned_sets: s.planned },
      ]),
    ),
  };
}

function saveSet(slot, k) {
  const set = slot.sets[k];
  const row = {
    id: setId(slot.id, k),
    date: today,
    slotId: slot.id,
    set: k,
    exerciseId: set.ex ?? slot.doneAs,
    w: set.w,
    r: set.r ?? null,
    s: set.s ?? null,
    rir: set.rir,
    pr: set.status === 'pr',
    loggedAt: set.at ?? new Date().toISOString(),
  };
  write(() => db.sets.put(row));
  enqueue({
    kind: 'set',
    method: 'POST',
    path: path('/sets'),
    body: {
      client_id: row.id,
      slot_key: slot.id,
      exercise_id: row.exerciseId,
      set_index: k,
      weight_lb: row.w,
      reps: row.r,
      seconds: row.s,
      rir: row.rir,
      logged_at: row.loggedAt, // when it was logged here; it may reach the server much later
    },
  });
}

// The server has the full history; if it disagrees about a PR, its answer wins.
onResult('set', (reply) => inTurn(() => {
  if (!reply || reply.client_id.split('/')[0] !== today) return;
  const [, slotId, k] = reply.client_id.split('/');
  const set = day.slots[slotId]?.sets[Number(k)];
  if (!set || (set.status !== 'done' && set.status !== 'pr')) return;
  const status = reply.is_pr ? 'pr' : 'done';
  if (set.status !== status) {
    set.status = status;
    db.sets.update(reply.client_id, { pr: reply.is_pr }).catch(warn);
    if (!reply.is_pr && ui.banner?.slotId === slotId) ui.banner = null;
  }
}));

function restore(session, sets, stops) {
  for (const [id, meta] of Object.entries(session.slots)) {
    if (isAddedId(id) && meta.exercise != null) day.slots[id] = addedSlot(id, meta.exercise, meta.planned ?? 3);
  }
  // Slots the saved copy does not know yet (a routine imported since) go last.
  const order = session.order.filter((id) => day.slots[id]);
  Object.assign(day, {
    order: [...order, ...day.order.filter((id) => !order.includes(id))],
    gear: session.gear,
    finished: session.finished,
    short: session.short ?? false,
    plan: session.plan ?? null,
    restToday: session.restToday ?? null,
    startedAt: session.startedAt ?? null,
    finishedAt: session.finishedAt ?? null,
  });
  for (const [id, { exercise, ...meta }] of Object.entries(session.slots)) {
    if (day.slots[id]) Object.assign(day.slots[id], meta);
  }
  for (const c of day.cardio) {
    c.status = session.cardio?.[c.id] ?? 'todo';
    if (session.cardioLog?.[c.id]) c.log = { ...c.log, ...session.cardioLog[c.id] };
  }
  for (const row of sets) {
    const slot = day.slots[row.slotId];
    if (!slot) continue;
    while (slot.sets.length < row.set) slot.sets.push({ status: 'todo' });
    slot.sets[row.set] = {
      w: row.w,
      r: row.r,
      s: row.s,
      rir: row.rir,
      status: row.pr ? 'pr' : 'done',
      at: row.loggedAt,
      ex: row.exerciseId,
    };
  }
  // A stop marks its own set only; it never covers sets logged after the exercise reopened.
  for (const row of stops) {
    const slot = day.slots[row.slotId];
    if (!slot) continue;
    while (slot.sets.length < row.set) slot.sets.push({ status: 'todo' });
    if (!isLogged(slot.sets[row.set] ?? { status: 'todo' })) {
      slot.sets[row.set] = { w: row.w, status: 'stopped', symptom: row.symptom, note: row.note, ex: row.exerciseId };
    }
  }
  // Today's set count (added or removed sets), then: sets left to do on an ended exercise show
  // as skipped, as they did before the reload.
  for (const slot of Object.values(day.slots)) {
    if (slot.planned != null) slot.sets = fitSets(slot.sets, slot.planned);
  }
  for (const slot of Object.values(day.slots)) {
    if (ENDED.includes(slot.status)) {
      slot.sets = slot.sets.map((set) => (set.status === 'todo' ? { status: 'skipped' } : set));
    }
  }
  if (session.interval?.startedAt) Object.assign(interval, session.interval, { now: Date.now() });
  if (session.rest?.running && restMode() !== 'off') {
    Object.assign(rest, session.rest, { now: Date.now(), buzzed: session.rest.endsAt <= Date.now() });
  }
}

// Nothing on this phone for today, but the server has a session (another device, or cleared
// site data): take the server's copy.
function fromServer(s) {
  const slots = {};
  for (const [key, v] of Object.entries(s.slots)) {
    slots[key] = {
      status: v.status,
      swappedTo: v.swapped_to,
      doneAs: v.done_as,
      later: v.later,
      planned: v.planned_sets ?? null,
    };
    if (isAddedId(key)) Object.assign(slots[key], { swappedTo: null, exercise: v.swapped_to });
  }
  const sets = s.sets.map((x) => ({
    id: x.client_id,
    date: today,
    slotId: x.slot_key,
    set: x.set_index,
    exerciseId: x.exercise_id,
    w: x.weight_lb,
    r: x.reps,
    s: x.seconds,
    rir: x.rir,
    pr: x.is_pr,
    loggedAt: x.logged_at,
  }));
  const stops = s.stops.map((x) => ({
    id: x.client_id,
    date: today,
    slotId: x.slot_key,
    set: x.set_index,
    exerciseId: x.exercise_id,
    w: x.weight_lb,
    symptom: x.symptom,
    note: x.note,
  }));
  return {
    session: {
      order: s.order,
      gear: s.gear,
      finished: s.finished,
      short: s.short ?? false,
      plan: s.plan ?? null,
      restToday: s.rest_timer ?? null,
      cardioLog: s.cardio_log ?? {},
      startedAt: s.started_at ?? null,
      finishedAt: s.finished_at ?? null,
      slots,
      cardio: s.cardio ?? {},
    },
    sets,
    stops,
  };
}

// The other program days a saved session uses, brought in before it is restored.
async function bringDaysOf(session) {
  const ids = [...Object.keys(session.slots), ...Object.keys(session.cardio ?? {})];
  const weekdays = new Set(ids.map(groupOf).filter((g) => g.startsWith('D')).map((g) => Number(g[1])));
  if (/^\d$/.test(session.plan ?? '')) weekdays.add(Number(session.plan));
  weekdays.delete(PROGRAM.weekday);
  if (!weekdays.size) return;
  try {
    await loadPlans(today);
    weekdays.forEach(bringDay);
  } catch (error) {
    console.warn("Could not load the workout today was switched to; showing the day's own.", error);
  }
}

// Call once before the first render.
export async function loadToday() {
  const server = await loadSource(today);
  Object.assign(day, blankDay());
  startSync();
  if (source.status === 'error') return;
  try {
    const [session, sets, stops] = await Promise.all([
      db.sessions.get(today),
      db.sets.where('date').equals(today).toArray(),
      db.stops.where('date').equals(today).toArray(),
    ]);
    if (session && session.program === day.programKey) {
      await bringDaysOf(session);
      restore(session, sets, stops);
    } else if (
      server &&
      (server.sets.length ||
        server.stops.length ||
        server.finished ||
        server.short ||
        server.plan ||
        server.rest_timer ||
        server.started_at ||
        server.order.some(isAddedId) ||
        Object.keys(server.cardio_log ?? {}).length ||
        Object.keys(server.cardio ?? {}).length)
    ) {
      const copy = fromServer(server);
      await bringDaysOf(copy.session);
      restore(copy.session, copy.sets, copy.stops);
      await db.sets.bulkPut(copy.sets);
      await db.stops.bulkPut(copy.stops);
    } else if (source.demo) {
      applyDemoSeed();
      await change(
        () => {
          for (const slot of Object.values(day.slots)) {
            slot.sets.forEach((set, k) => set.status === 'done' && saveSet(slot, k));
          }
        },
        { quiet: true },
      );
    }
  } catch (error) {
    warn(error);
    if (source.demo) applyDemoSeed();
  }
  await fillMissingExercises();
  // The full library, cached for the swap sheet's "All exercises" (so it works with no signal).
  if (!source.demo) loadLibrary(lastText).catch(() => {});
  // And every program day, for Switch today's workout.
  if (!source.demo && PROGRAM.version) loadPlans(today).catch(() => {});
  // From here on, every change that touches the day also stores its row and queues its state.
  let storedRow = null;
  let storedState = JSON.stringify(serverState());
  onChange(() => {
    const row = sessionRow();
    const rowJson = JSON.stringify(row);
    const body = serverState();
    const bodyJson = JSON.stringify(body);
    if (rowJson !== storedRow) write(() => db.sessions.put(row));
    if (bodyJson !== storedState) enqueue({ kind: 'state', method: 'PUT', path: path(), body, coalesce: `state/${today}` });
    return () => {
      storedRow = rowJson;
      storedState = bodyJson;
    };
  });
  // The timers are this phone's own and start at once; their times are stored right after.
  $effect.root(() => {
    $effect(() => {
      if (JSON.stringify(sessionRow()) === storedRow) return;
      change(() => {}, { quiet: JSON.stringify(serverState()) === storedState });
    });
  });
}

// Today's state as it is now, for resend.js; null when nothing was done yet.
export function todayState() {
  return source.status === 'ready' && missedState(sessionRow()) ? serverState() : null;
}

// Clears today's session from this device and starts over.
export async function resetToday() {
  await db.transaction('rw', db.sessions, db.sets, db.stops, async () => {
    await db.sessions.delete(today);
    await db.sets.where('date').equals(today).delete();
    await db.stops.where('date').equals(today).delete();
  });
  location.hash = '#/';
  location.reload();
}

// ---------- Travel mode ----------

// The workout Today and the pager show, as in groupOf: '' (the day's own), 'T' or 'D2'.
export function planGroup() {
  if (/^\d$/.test(day.plan ?? '')) {
    const group = `D${day.plan}`;
    return day.order.some((id) => groupOf(id) === group) || day.cardio.some((c) => groupOf(c.id) === group) ? group : '';
  }
  return PROGRAM.travel && (prefs.travel || day.plan === 'travel') ? 'T' : '';
}

// Today and the pager show the travel routine, not the gym day.
export function traveling() {
  return planGroup() === 'T';
}

export function hasTravel() {
  return !!PROGRAM.travel;
}

// One tap, kept until switched off. Nothing already logged today is lost either way.
export function toggleTravel() {
  return change(() => {
    const on = !traveling();
    day.plan = null;
    if (prefs.travel !== on) setTravel(on);
    skipRest();
    endInterval();
  });
}

// ---------- Switch today's workout ----------

const WEEKDAYS = ['Monday', 'Tuesday', 'Wednesday', 'Thursday', 'Friday', 'Saturday', 'Sunday'];

// What today can be switched to: every program day, then Travel. `own` is the day's own workout,
// listed even on a day without one, so there is always a way back.
export async function planOptions() {
  const days = PROGRAM.version ? await loadPlans(today) : [];
  const list = days.map((d) => ({ plan: String(d.weekday), day: WEEKDAYS[d.weekday], name: d.name, own: d.weekday === PROGRAM.weekday }));
  if (!list.some((o) => o.own)) {
    list.push({ plan: String(PROGRAM.weekday), day: WEEKDAYS[PROGRAM.weekday], name: PROGRAM.name, own: true });
    list.sort((a, b) => a.plan - b.plan);
  }
  if (PROGRAM.travel) list.push({ plan: 'travel', day: 'Travel', name: 'The travel routine', own: false });
  return list;
}

// The option in force now.
export function currentPlan() {
  const group = planGroup();
  if (group === 'T') return 'travel';
  return group ? group[1] : String(PROGRAM.weekday);
}

// For today only. Anything already logged stays, and shows again when switched back.
export function switchPlan(plan) {
  return change(() => {
    if (plan === 'travel') day.plan = prefs.travel ? null : 'travel';
    else if (Number(plan) === PROGRAM.weekday) day.plan = prefs.travel ? plan : null;
    else {
      bringDay(Number(plan));
      day.plan = plan;
    }
    ui.menu = false;
    skipRest();
    endInterval();
  });
}

// "Wednesday's workout" when today was switched to it, or null.
export function switchedTitle() {
  const group = planGroup();
  if (group === 'T') return day.plan === 'travel' && !prefs.travel ? 'Travel workout' : null;
  return group ? `${WEEKDAYS[group[1]]}'s workout` : null;
}

export function toggleShort() {
  return change(() => {
    day.short = !day.short;
  });
}

// The slots shown today, in order: the gym day's, or the travel routine's.
export function order() {
  const rows = day.order.map((id) => {
    const slot = day.slots[id];
    return { id, short: slot.plan.short || slot.plan.added, begun: slot.status !== 'todo' || slot.doneAs != null };
  });
  const ids = visibleIds(rows, { group: planGroup(), short: day.short });
  return placeAdded(
    keepBlocksTogether(ids.map((id) => ({ id, block: day.slots[id].plan.block, later: day.slots[id].later }))),
  );
}

// The shown workout's cardio; the travel routine has none.
export function todayCardio() {
  return day.cardio.filter((c) => groupOf(c.id) === planGroup());
}

// What today is called, and the program version it comes from.
export function planTitle() {
  const group = planGroup();
  if (group === 'T') return PROGRAM.travel;
  const from = group && PROGRAM.days.find((d) => d.weekday === Number(group[1]));
  return from ? { name: from.name, version: PROGRAM.version } : PROGRAM;
}

export function circuit() {
  return PROGRAM.travel?.circuit ?? null;
}

// A movement of the travel circuit: its sets are rounds.
export function inCircuit(slot) {
  return isTravelId(slot.id) && slot.plan.loggable && !slot.plan.added;
}

export function setWord(slot) {
  return inCircuit(slot) ? 'round' : 'set';
}

// A slot whose exercise changes every round, unless it was swapped for one exercise.
export function rotates(slot) {
  return !!slot.plan.rotation && slot.swappedTo == null;
}

// The set the next log fills: the first one to do (a skipped one counts, since logging reopens
// the exercise), else an extra one at the end.
export function activeIndex(slot) {
  const k = slot.sets.findIndex((s) => s.status === 'todo' || s.status === 'skipped');
  return k === -1 ? slot.sets.length : k;
}

// The circuit movement to do after this one, with its round number, or null.
export function stationAfter(slotId) {
  const ids = order().filter((id) => inCircuit(day.slots[id]));
  const rows = ids.map((id) => {
    const s = day.slots[id];
    return { id, logged: loggedCount(s), open: !ENDED.includes(s.status) };
  });
  const id = nextStation(rows, slotId);
  if (id == null || id === slotId) return null;
  const slot = day.slots[id];
  return { id, name: exerciseFor(slot).name, round: activeIndex(slot) + 1 };
}

// ---------- Reading ----------

export function fmt(n) {
  return n == null ? '—' : String(Math.round(n * 10) / 10);
}

export function clock(seconds) {
  return `${Math.floor(seconds / 60)}:${String(seconds % 60).padStart(2, '0')}`;
}

function gearAlternative(exerciseId) {
  const ex = CATALOG[exerciseId];
  return ex?.gear && !day.gear[ex.gear] ? ex.alt : null;
}

// The exercise a slot is done with; for a rotating slot, the one of round k (default: the next).
export function exerciseFor(slot, k = null) {
  if (rotates(slot)) return CATALOG[roundOf(slot.plan.rotation, k ?? activeIndex(slot)).exercise];
  return CATALOG[slot.doneAs ?? slot.swappedTo ?? gearAlternative(slot.exerciseId) ?? slot.exerciseId];
}

// How sets are measured for this slot's exercise: the plan's own target when doing the planned
// exercise (or its either/or option), otherwise the substitute's default.
export function measureFor(slot, k = null) {
  const ex = exerciseFor(slot, k);
  const target = targetFor(slot, k);
  return {
    measure: target?.measure ?? ex.measure ?? 'reps',
    perSide: target ? target.perSide : !!ex.perSide,
    assisted: !!ex.assisted,
    min: target?.min ?? null,
  };
}

// The plan's target for set k, or null when a substitute is being done.
export function targetFor(slot, k = null) {
  if (rotates(slot)) return roundOf(slot.plan.rotation, k ?? activeIndex(slot)).target;
  if (slot.plan.added) return null;
  const id = exerciseFor(slot).id;
  return id === slot.exerciseId || id === slot.plan.alt ? slot.plan.target : null;
}

function range(min, max) {
  return min === max ? `${min}` : `${min}–${max}`;
}

// "3 × 8–12", "2 × 30 s / side", "2–3 × 5–8", or the program's own words when not parsed.
export function targetText(plan) {
  const t = plan.target;
  if (t.words) return t.words;
  if (t.min == null) return t.text ?? '';
  const unit = t.measure === 'seconds' ? ' s' : '';
  return `${range(t.min, t.max)}${unit}${t.perSide ? ' / side' : ''}`;
}

export function planText(slot) {
  const p = slot.plan;
  if (!p.loggable) return p.setsText ?? '';
  if (p.added) return `${plannedSets(slot)} ${plannedSets(slot) === 1 ? 'set' : 'sets'}`;
  if (rotates(slot)) return `${p.sets} rounds, varied`;
  return `${range(p.setsMin, p.sets)} × ${targetText(p)}`;
}

// "60 lb × 10", "45 lb assist × 8", "30 s at 25 lb", "30 s / side"
export function setText(ex, set, perSide = ex?.perSide) {
  const side = perSide ? ' / side' : '';
  if (set.s != null && (ex?.measure === 'seconds' || set.r == null)) {
    return `${fmt(set.s)} s${side}${set.w ? ` at ${fmt(set.w)} lb` : ''}`;
  }
  if (ex?.assisted) return `${fmt(set.w)} lb assist × ${set.r}${side}`;
  if (!set.w) return `${set.r} reps${side}`;
  return `${fmt(set.w)} × ${set.r}${side}`;
}

export function lastText(ex) {
  if (ex.lastText) return ex.lastText;
  if (!ex.last?.length) return 'not logged yet';
  return `last ${setText(ex, ex.last[0])}`;
}

// The exercise as this slot sees it: in travel mode, last time means the last travel workout.
function seenFrom(slot, ex) {
  return isTravelId(slot.id) ? { ...ex, lastText: undefined, last: ex.lastTravel ?? [] } : ex;
}

export function lastTextFor(slot, ex = exerciseFor(slot)) {
  return lastText(seenFrom(slot, ex));
}

// Placeholder values for set k: see logic.js (no weight is offered on the very first log, except
// in the travel circuit, which is bodyweight: 0). A rotating slot looks at the same exercise's
// earlier rounds.
export function priorFor(ex, k, slot) {
  const spin = rotates(slot) ? slot.plan.rotation.length : 1;
  const earlier = slot.sets
    .slice(0, k)
    .findLast((s, i) => isLogged(s) && (k - i) % spin === 0);
  const min = targetFor(slot, k)?.min ?? slot.plan.target.min;
  const prior = placeholderFor(seenFrom(slot, ex).last, Math.floor(k / spin), earlier, min);
  return inCircuit(slot) ? { ...prior, w: prior.w ?? 0 } : prior;
}

export function loggedCount(slot) {
  return slot.sets.filter(isLogged).length;
}

// Why the row shows something other than the programmed exercise, if it does.
export function slotNote(slot) {
  const stop = slot.status === 'stopped' && slot.sets.find((set) => set.status === 'stopped');
  if (stop) return { kind: 'plain', text: `Stopped · ${stop.symptom}` };
  if (slot.status === 'skipped' && slot.plan.loggable) return { kind: 'plain', text: 'Skipped' };
  if (rotates(slot)) return slot.later ? { kind: 'plain', text: 'Moved to later' } : null;
  const ex = exerciseFor(slot);
  const planned = CATALOG[slot.exerciseId];
  if (ex.id !== planned.id && ex.id !== slot.plan.alt) {
    if (ex.id === slot.swappedTo) return { kind: 'info', text: `Swapped from ${planned.name}` };
    return { kind: 'info', text: `${planned.gear} not brought · alternative shown` };
  }
  if (slot.later) return { kind: 'plain', text: 'Moved to later' };
  return null;
}

// Required slots: not optional, and not the warm-up / cool-down checklist items.
export function requiredIds() {
  return order().filter((id) => !day.slots[id].plan.optional && day.slots[id].plan.loggable);
}

// How today stands for the calendar: null until something is logged, then partial, then
// done or stop once every exercise has ended (stop wins if any exercise was stopped).
// Each workout used today is judged by its own slots, whichever one is showing.
export function dayStatus() {
  const all = Object.values(day.slots);
  if (all.some(hasStop)) return 'stop';
  const ended = [...new Set(all.map((s) => groupOf(s.id)))].some((group) => {
    const slots = all.filter(
      (s) =>
        groupOf(s.id) === group && !s.plan.added && s.plan.loggable && !s.plan.optional && (group !== 'T' || !day.short || s.plan.short),
    );
    const begun = group === '' || all.some((s) => groupOf(s.id) === group && s.status !== 'todo');
    return begun && slots.length > 0 && (day.finished || slots.every((s) => ENDED.includes(s.status)));
  });
  if (ended) return 'done';
  return all.some((s) => s.doneAs) ? 'partial' : null;
}

// Something was logged, ticked or skipped in today's travel workout.
export function traveledToday() {
  return Object.values(day.slots).some((s) => isTravelId(s.id) && (s.doneAs != null || s.status !== 'todo'));
}

// The exercise a set was logged under (a rotating slot has several).
export function setExercise(slot, set) {
  return set.ex ?? slot.doneAs;
}

// Completed gym sets logged today under this exercise, in program order.
function todaySets(exerciseId) {
  return day.order
    .filter((id) => !isTravelId(id))
    .map((id) => day.slots[id])
    .flatMap((s) => s.sets.filter((set) => isLogged(set) && setExercise(s, set) === exerciseId));
}

// Every completed gym set before this one: past sessions without a stop, last time, and today.
function priorSets(exerciseId) {
  const past = (HISTORY[exerciseId] ?? []).filter((s) => !s.travel).flatMap((s) =>
    s.sets.filter((_, k) => k !== s.stop?.set).map(([w, r, sec]) => ({ w, r, s: sec })),
  );
  return [...(CATALOG[exerciseId].last ?? []), ...past, ...todaySets(exerciseId)];
}

function hasStop(slot) {
  return slot.sets.some((set) => set.status === 'stopped');
}

// A stop today (not undone) means no personal record for that exercise today, as on the server.
function stoppedToday(exerciseId) {
  return Object.values(day.slots).some((s) =>
    s.sets.some((set) => set.status === 'stopped' && setExercise(s, set) === exerciseId),
  );
}

// Ranked substitutions first (plus the either/or option), then other exercises for the muscle.
// Each exercise appears once, in the highest section it belongs to; excluded ones never.
// "All exercises" (the swap sheet) lists the rest of the library below these.
export function swapGroups(slot) {
  const planned = CATALOG[slot.exerciseId];
  const current = exerciseFor(slot).id;
  const option = (id) => ({ id, name: CATALOG[id].name, meta: lastTextFor(slot, CATALOG[id]) });
  const groups = [
    { label: 'Either / or', ids: slot.plan.alt ? [slot.plan.alt] : [] },
    { label: 'Your substitutions', ids: planned.subs ?? [] },
    { label: 'Same muscle', ids: planned.same ?? [] },
  ];
  if (current !== planned.id) groups.unshift({ label: 'In the program', ids: [planned.id] });
  return dedupeSwapGroups(groups, current, (id) => CATALOG[id]).map((g) => ({ label: g.label, options: g.ids.map(option) }));
}

// "All exercises" in the swap sheet: swaps in any library exercise for today, exactly like the
// other sections (sets log under the exercise actually done). An exercise today's program does
// not carry is added to the catalog from its library row, then completed in the background.
export function pickFromLibrary(row) {
  return change(() => {
    CATALOG[row.id] ??= catalogFromLibrary(row);
    pickSwap(row.id);
    if (!source.demo) ensureExercise(row.id).catch(() => {});
  });
}

// Exercises the session uses but the catalog lacks: picked from the library, then reloaded with
// no signal (the cached program predates the pick). Filled from the cached library; failing
// that, a placeholder, so the page still opens and its logged sets still show.
async function fillMissingExercises() {
  const missing = Object.values(day.slots)
    .flatMap((s) => [s.swappedTo, s.doneAs, s.plan.added ? s.exerciseId : null])
    .filter((id) => id != null && !CATALOG[id]);
  if (!missing.length) return;
  try {
    for (const row of await loadLibrary(lastText)) {
      if (missing.some((id) => String(id) === String(row.id))) CATALOG[row.id] ??= catalogFromLibrary(row);
    }
  } catch {
    // no cached library either
  }
  for (const id of missing) CATALOG[id] ??= catalogFromLibrary({ id, name: 'Exercise not loaded yet', regionName: 'Other' });
}

// ---------- Add an exercise to today ----------

// From the library, for today only: the program is unchanged. As many sets as last time (3 the
// first time), logged and synced like any other. Returns the new slot's id.
export function addExercise(row) {
  return change(() => {
    CATALOG[row.id] ??= catalogFromLibrary(row);
    const id = nextAddedId(day.order, traveling());
    const ex = CATALOG[row.id];
    const last = traveling() ? ex.lastTravel : ex.last;
    day.slots[id] = addedSlot(id, row.id, last?.length || 3);
    day.order = [...day.order, id];
    ui.adding = false;
    if (!source.demo) ensureExercise(row.id).catch(() => {});
    return id;
  });
}

// Only while nothing is logged on it (a stop counts as logged).
export function canRemoveExercise(slot) {
  return !!slot.plan.added && slot.doneAs == null;
}

export function removeExercise(slotId) {
  return change(() => {
    if (!canRemoveExercise(day.slots[slotId])) return;
    day.order = day.order.filter((id) => id !== slotId);
    delete day.slots[slotId];
  });
}

// ---------- Pager ----------

// Every page of today's pager, in Today's order: [{ kind: 'slot' | 'add' | 'cardio', id }].
export function pages() {
  return pageList(
    order().map((id) => ({ id, block: day.slots[id].plan.block, later: day.slots[id].later })),
    todayCardio(),
    true,
  );
}

// What a page is: its name, status and whether it is optional. `item` is true for pages that
// are ticked Done / Skipped rather than logged set by set (warm-up, cool-down, cardio).
export function pageInfo(page) {
  // Never where Continue goes, never counted.
  if (page.kind === 'add') return { name: 'Add exercise', status: 'skipped', optional: true, item: true };
  if (page.kind === 'cardio') {
    const c = day.cardio.find((x) => x.id === page.id);
    return { name: c.mode, status: c.status, optional: false, item: true, cardio: c };
  }
  const slot = day.slots[page.id];
  return { name: exerciseFor(slot).name, status: slot.status, optional: slot.plan.optional, item: !slot.plan.loggable, slot };
}

// Where Start workout / Continue opens the pager. In the travel circuit that is the movement
// whose turn it is, not the first one with rounds left.
export function firstUnfinishedId() {
  const list = pages();
  const id = list[firstUnfinished(list.map(pageInfo))]?.id;
  if (!day.slots[id] || !inCircuit(day.slots[id])) return id;
  const ids = order().filter((x) => inCircuit(day.slots[x]));
  return stationAfter(ids.at(-1))?.id ?? id;
}

export function restLeft() {
  return Math.max(0, Math.ceil((rest.endsAt - rest.now) / 1000));
}

export function blockLabel(block) {
  return BLOCKS[traveling() && block === 'main' ? 'circuit' : block] ?? block;
}

// ---------- Today ----------

export function toggleGear(name) {
  return change(() => {
    day.gear[name] = !day.gear[name];
  });
}

export function later(slotId) {
  return change(() => {
    const slot = day.slots[slotId];
    day.order = [...day.order.filter((id) => id !== slotId), slotId];
    slot.later = true;
  });
}

function finish() {
  day.finished = true;
  day.finishedAt = new Date().toISOString();
}

// Start workout tapped: the workout's clock starts (unless a set or an earlier Start already did).
export function markStarted() {
  return change(() => {
    day.startedAt ??= new Date().toISOString();
  });
}

// ---------- Workout timing (see logic.js; nothing is entered) ----------

function loggedTimes(slots) {
  return slots.flatMap((s) => s.sets.filter((x) => isLogged(x) && x.at).map((x) => x.at));
}

// Today's workout: Start workout or the first set, to Finish workout or the last set.
export function todaySeconds() {
  return sessionSeconds({
    startedAt: day.startedAt,
    finishedAt: day.finishedAt,
    finished: day.finished,
    times: loggedTimes(Object.values(day.slots)),
  });
}

// One exercise today: its first to its last logged set.
export function exerciseSecondsToday(exerciseId) {
  const sets = Object.values(day.slots).flatMap((s) =>
    s.sets.filter((x) => isLogged(x) && x.at && String(setExercise(s, x)) === String(exerciseId)),
  );
  return spanSeconds(sets.map((x) => x.at));
}

// What Finish would end: see openAtFinish in logic.js.
export function openSlots() {
  return openAtFinish(
    order().map((id) => {
      const s = day.slots[id];
      return { id, status: s.status, optional: s.plan.optional, loggable: s.plan.loggable, logged: loggedCount(s) };
    }),
  );
}

// Ends every open exercise (Skipped, or kept with its logged sets) so the day can finish.
function endOpen() {
  const { skip, end, reset } = openSlots();
  for (const id of skip) day.slots[id].status = 'skipped';
  for (const id of reset) day.slots[id].status = 'todo';
  for (const id of end) {
    const slot = day.slots[id];
    slot.sets = slot.sets.map((set) => (set.status === 'todo' ? { status: 'skipped' } : set));
    slot.status = 'done';
  }
  skipRest();
  endInterval();
}

// Finish, then push everything to the server now and report what is still waiting.
// null: Finish could not be stored, and was not done.
export async function finishAndSync() {
  const saved = await change(() => {
    endOpen();
    finish();
  });
  return saved ? syncNow() : null;
}

// Checklist items (warm-up, cool-down, unparsed doses): done, skipped, or back to todo.
export function markItem(slotId, status) {
  return change(() => {
    const slot = day.slots[slotId];
    slot.status = slot.status === status ? 'todo' : status;
  });
}

// Done logs what the page shows (prefilled from the program, so one tap); Skip as on an
// exercise. Tapping either again undoes it.
export function markCardio(id, status) {
  return change(() => {
    const c = day.cardio.find((x) => x.id === id);
    c.status = c.status === status ? 'todo' : status;
  });
}

// The cardio page's fields: type, minutes, incline, mph, level. Saved as they change, also after
// Done, so the logged values are always what the page shows.
export function setCardio(id, field, value) {
  return change(() => {
    const c = day.cardio.find((x) => x.id === id);
    c.log = { ...c.log, [field]: value };
  });
}

export function openSwap(slotId) {
  ui.swapFor = slotId;
}

export function closeSwap() {
  ui.swapFor = null;
}

export function pickSwap(exerciseId) {
  return change(() => {
    const slot = day.slots[ui.swapFor];
    slot.swappedTo = exerciseId === slot.exerciseId ? null : exerciseId;
    ui.swapFor = null;
  });
}

// ---------- Set logging ----------

// Logs the next set: the first planned set still to do, or an extra set after the plan. Opening
// or leaving an exercise changes nothing; only logging does. Workouts are never linear: no state
// locks logging, and logging into a Skipped, Stopped or Done exercise reopens it (and a finished
// workout). The exercise marks itself Done once its last planned set is logged, and stays Done
// through extra sets.
export function logSet(slotId, { w, r, s, rir }) {
  return change(() => {
    const slot = day.slots[slotId];
    slot.sets = reopenSets(slot.sets);
    day.finished = false;
    const k = nextSetIndex(slot.sets);
    const ex = exerciseFor(slot);
    const m = measureFor(slot);
    const value = m.measure === 'seconds' ? { w, s, r: null } : { w, r, s: null };
    const pr =
      !isTravelId(slotId) && // travel sets never count toward gym PRs
      !stoppedToday(ex.id) &&
      isPr(value, priorSets(ex.id), { assisted: m.assisted, measure: m.measure, repFloor: m.min });
    const wasDone = slot.status === 'done' && !slot.sets.some((x) => x.status === 'todo');
    slot.doneAs = ex.id;
    slot.sets[k] = { ...value, rir, status: pr ? 'pr' : 'done', at: new Date().toISOString(), ex: ex.id };
    saveSet(slot, k);
    ui.banner = pr
      ? { slotId, text: setText(ex, value, m.perSide), e1: !m.assisted && m.measure === 'reps' && w ? Math.round(e1rm(w, r)) : null }
      : null;
    slot.status = wasDone ? 'done' : statusAfterLog(slot.sets);
    // After every set: each logged set, the last one too (that is the rest before the next
    // exercise). After each exercise: only when this set completes the plan; any other set means
    // the rest is over.
    const finishedNow = slot.status === 'done' && !wasDone;
    if (intervalRunning() && inCircuit(slot)) skipRest(); // the interval timer has the rests
    else if (restMode() === 'set' || (restMode() === 'exercise' && finishedNow)) startRest(restFor(slot));
    else skipRest();
  });
}

// Only the most recent set can be undone. An undone extra set is removed; a planned one goes
// back to to-do.
export function undoSet(slotId, k) {
  return change(() => {
    const slot = day.slots[slotId];
    if (k >= plannedSets(slot) && k === slot.sets.length - 1) slot.sets.splice(k, 1);
    else slot.sets[k] = { status: 'todo' };
    write(() => db.sets.delete(setId(slotId, k)));
    enqueue({ kind: 'undo', method: 'DELETE', path: path(`/sets/${setId(slotId, k)}`) });
    // A stopped exercise stays Stopped (and keeps the exercise its stop was saved under).
    if (slot.status === 'stopped' && hasStop(slot)) {
      ui.banner = null;
      skipRest();
      return;
    }
    if (!loggedCount(slot)) slot.doneAs = null;
    slot.status = slot.doneAs ? statusAfterLog(slot.sets) : 'todo';
    ui.banner = null;
    skipRest();
  });
}

// ---------- Today's set count ----------

// Sets planned for this exercise today: the program's count, or today's after Add / Remove set.
export function plannedSets(slot) {
  return slot.planned ?? slot.plan.sets;
}

// "+ Add set": one more planned set for today, at the end (after any extra sets, which then count
// as planned). A Done exercise is open again until it is logged; nothing else changes until then.
// The program is unchanged.
export function addSet(slotId) {
  return change(() => {
    const slot = day.slots[slotId];
    slot.sets.push({ status: 'todo' });
    slot.planned = slot.sets.length;
    if (slot.status === 'done') slot.status = 'active';
  });
}

// "Remove set N": drops an unrecorded planned set for today (see canRemoveSet: never a logged
// or stopped one, and at least one set stays). Removing the last set still to do completes a
// started exercise, as logging it would have.
export function removeSet(slotId, k) {
  return change(() => {
    const slot = day.slots[slotId];
    if (!canRemoveSet(slot.sets, k)) return;
    const planned = plannedSets(slot);
    slot.sets.splice(k, 1);
    slot.planned = Math.max(1, k < planned ? planned - 1 : planned);
    if (slot.status === 'active' || slot.status === 'done') slot.status = statusAfterLog(slot.sets);
    else if (slot.status === 'todo' && slot.doneAs && !slot.sets.some((x) => x.status === 'todo')) slot.status = 'done';
  });
}

export { canRemoveSet };

// Ends an exercise with a set range early ("2–3 sets" after the second): the rest are skipped.
// Skip (not Stop): the exercise is Skipped for today, its sets still to do are skipped, and
// that is all. No stop event, no symptom, nothing in the exercise's history; logged sets stay.
// Logging a set reopens it (logSet); Undo skip puts it back as it was.
export function skipSlot(slotId) {
  return change(() => {
    const slot = day.slots[slotId];
    slot.sets = slot.sets.map((set) => (set.status === 'todo' ? { status: 'skipped' } : set));
    slot.status = 'skipped';
  });
}

export function undoSkip(slotId) {
  return change(() => {
    const slot = day.slots[slotId];
    slot.sets = slot.sets.map((set) => (set.status === 'skipped' ? { status: 'todo' } : set));
    slot.status = slot.doneAs ? statusAfterLog(slot.sets) : 'todo';
  });
}

export function finishSlot(slotId) {
  return change(() => {
    const slot = day.slots[slotId];
    slot.sets = slot.sets.map((set) => (set.status === 'todo' ? { status: 'skipped' } : set));
    slot.status = 'done';
    // The exercise is over: its rest starts now in After each exercise mode. After every set,
    // the rest from the set just logged keeps running.
    if (restMode() === 'exercise') startRest(restFor(slot));
  });
}

// Ends the exercise: the current set is saved as stopped, the rest as skipped.
export function stopSlot(slotId, { w, symptom, note }) {
  return change(() => {
    const slot = day.slots[slotId];
    const k = nextSetIndex(slot.sets);
    slot.doneAs = exerciseFor(slot).id;
    slot.sets = slot.sets.map((set, i) => {
      if (i < k) return set;
      if (i === k) return { w, status: 'stopped', symptom, note, ex: slot.doneAs };
      return { status: 'skipped' };
    });
    const row = {
      id: `${today}/${slotId}`,
      date: today,
      slotId,
      set: k,
      exerciseId: slot.doneAs,
      w,
      symptom,
      note,
      at: new Date().toISOString(),
    };
    write(() => db.stops.put(row));
    enqueue({
      kind: 'stop',
      method: 'POST',
      path: path('/stops'),
      body: {
        client_id: row.id,
        slot_key: slotId,
        exercise_id: row.exerciseId,
        set_index: k,
        weight_lb: w,
        symptom,
        note: note || null,
      },
    });
    slot.status = 'stopped';
    ui.banner = null;
    skipRest();
  });
}

// Undo stop: deletes the stop event here and on the server (history, calendar, records) and
// reopens the exercise as it was before the stop.
export function undoStop(slotId) {
  return change(() => {
    const slot = day.slots[slotId];
    const id = `${today}/${slotId}`;
    slot.sets = unstopSets(slot.sets, plannedSets(slot));
    if (!loggedCount(slot)) slot.doneAs = null;
    slot.status = slot.doneAs ? statusAfterLog(slot.sets) : 'todo';
    day.finished = false;
    write(() => db.stops.delete(id));
    enqueue({ kind: 'unstop', method: 'DELETE', path: path(`/stops/${id}`) });
  });
}

// ---------- Interval timer (travel circuit) ----------

export function toggleInterval() {
  return change(() => {
    setIntervalShown(!prefs.interval);
    if (!prefs.interval) endInterval();
  });
}

export function intervalRunning() {
  return prefs.interval && interval.startedAt != null && interval.pausedAt == null;
}

// From this page's movement, in the round it is on, through the rest of the circuit.
export function startInterval(slotId) {
  skipRest();
  interval.phases = circuitPhases({
    ...circuit(),
    stations: order().filter((id) => inCircuit(day.slots[id])),
    from: slotId,
    round: Math.min(activeIndex(day.slots[slotId]) + 1, circuit().rounds),
  });
  interval.pausedAt = null;
  interval.startedAt = interval.now = Date.now();
}

// Pause, or go on from where it was paused.
export function pauseInterval() {
  if (interval.pausedAt == null) {
    interval.pausedAt = Date.now();
    return;
  }
  interval.startedAt += Date.now() - interval.pausedAt;
  interval.now = Date.now();
  interval.pausedAt = null;
}

export function endInterval() {
  Object.assign(interval, { startedAt: null, pausedAt: null, phases: [] });
}

// ---------- Rest timer ----------

// The rest timer in force now: Settings > Workout > Rest timer, unless the pager's toggle turned
// it on or off for today. Turned on for today while the setting is Off, it runs after every set.
export function restMode() {
  if (day.restToday === 'off') return 'off';
  if (day.restToday === 'on') return prefs.restMode === 'off' ? 'set' : prefs.restMode;
  return prefs.restMode;
}

// Rest length: the exercise's rest from the program when it has one, else Default rest.
export function restFor(slot) {
  return slot.plan.rest ?? prefs.defaultRest;
}

// The pager's toggle: on or off for the rest of today, without changing Settings. Turning it
// off ends a running countdown.
export function toggleRestToday() {
  return change(() => {
    day.restToday = restMode() === 'off' ? 'on' : 'off';
    if (day.restToday === 'off') skipRest();
  });
}

// Starts a countdown, unless the rest timer is off (in Settings or for today).
export function startRest(seconds) {
  if (restMode() === 'off') return;
  rest.total = seconds;
  rest.now = Date.now();
  rest.endsAt = rest.now + seconds * 1000;
  rest.running = true;
  rest.buzzed = false;
}

// Adds to what is left; after zero it starts a fresh countdown.
export function addRest(seconds) {
  rest.now = Date.now();
  rest.endsAt = Math.max(rest.endsAt, rest.now) + seconds * 1000;
  rest.total = Math.max(rest.total, restLeft());
  rest.buzzed = false;
}

export function skipRest() {
  rest.running = false;
}
