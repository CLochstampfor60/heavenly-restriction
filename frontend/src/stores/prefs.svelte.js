// Account settings (Settings > Workout, and Today's Travel switch). Saved to the account on the server, so the phone and
// the PC agree, and cached in IndexedDB so they apply with no signal. A change made offline is
// queued like any other write, and wins over the server's copy until it has been sent.
import { db } from '../db.js';
import { isDemo } from '../mode.js';
import { change, enqueue, inTurn, track, write } from './commit.svelte.js';
import { api, isWaiting } from './sync.svelte.js';

// Defaults for a new account (the server has the same).
//   restMode:    'off' | 'set' (after every set) | 'exercise' (once an exercise's last planned
//                set is logged)
//   defaultRest: seconds, when the program gives no rest; 15 s steps
//   travel:      Today shows the travel routine until this is switched off
//   routine:     there is a travel routine to switch to (Settings > Travel routine); set by the
//                server only
//   interval:    the travel circuit's interval timer is shown; this phone only, never sent
export const prefs = $state({ restMode: 'set', defaultRest: 90, travel: false, routine: false, interval: false });
track(prefs);
export const REST_MIN = 15;
export const REST_MAX = 600;

const KEY = 'account';

function cache() {
  const value = $state.snapshot(prefs);
  write(() => db.prefs.put({ key: KEY, value }));
}

function fromServer(data) {
  return {
    restMode: data.rest_timer_mode ?? (data.rest_timer === false ? 'off' : 'set'),
    defaultRest: data.rest_default_s ?? 90,
    travel: !!data.travel,
    routine: !!data.travel_routine,
  };
}

// A copy cached by an older version of the app holds only { restTimer: true | false }.
function fromCache(value) {
  const { restTimer, ...rest } = value;
  if (rest.restMode === undefined && restTimer !== undefined) rest.restMode = restTimer ? 'set' : 'off';
  return rest;
}

// This device's copy first (awaited, before the first render); the server's copy after, in the
// background, so a slow or missing signal never holds up opening the app.
export async function loadPrefs() {
  try {
    const row = await db.prefs.get(KEY);
    if (row) Object.assign(prefs, fromCache(row.value));
  } catch {
    // IndexedDB unavailable: defaults until the server answers
  }
  if (!isDemo()) refreshPrefs();
}

async function refreshPrefs() {
  try {
    const data = await api('GET', '/api/settings');
    await inTurn(async () => {
      if (await isWaiting('prefs')) return; // a change from this device has not reached the server yet
      Object.assign(prefs, fromServer(data));
      await db.prefs.put({ key: KEY, value: $state.snapshot(prefs) });
    });
  } catch {
    // offline or signed out: keep the cached copy
  }
}

// Sends every setting, so a later change never loses an earlier one still waiting to be sent
// (queued changes to the settings replace each other).
function send() {
  cache();
  const body = { rest_timer_mode: prefs.restMode, rest_default_s: prefs.defaultRest, travel: prefs.travel };
  enqueue({ kind: 'prefs', method: 'PUT', path: '/api/settings', body, coalesce: 'prefs' });
}

export function setRestMode(mode) {
  return change(() => {
    prefs.restMode = mode;
    send();
  });
}

export function setTravel(on) {
  return change(() => {
    prefs.travel = on;
    send();
  });
}

// Turns the travel routine on or off. Needs the server (it adds the routine's exercises); throws
// when it cannot be reached. The caller reloads the app, which then loads the new plan.
export async function setTravelRoutine(enabled) {
  Object.assign(prefs, fromServer(await api('PUT', '/api/travel-routine', { enabled })));
  await db.prefs.put({ key: KEY, value: $state.snapshot(prefs) });
}

export function setIntervalShown(on) {
  return change(() => {
    prefs.interval = on;
    cache();
  });
}

export function setDefaultRest(seconds) {
  const s = Math.round(seconds / 15) * 15;
  return change(() => {
    prefs.defaultRest = Math.min(REST_MAX, Math.max(REST_MIN, s));
    send();
  });
}
