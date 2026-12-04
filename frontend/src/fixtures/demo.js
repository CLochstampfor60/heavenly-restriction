// Made-up demo data. Real programs and logs live only on the server, never in the repo.

// `last` is last session's sets for this exercise, by set number (the faded placeholders).
// `lastText` overrides the "last 140 × 10" line where plain weight × reps reads wrong.
// `pinned` notes follow the exercise everywhere: a `cue`, or a `cap` (load cap, "Binding Vow").
// `media` links open outside the app; uploaded clips and photos come with media upload.
const exercises = {
  pull: {
    name: 'Assisted Pull-up', region: 'Back › Lats', equip: 'Machine', also: 'biceps', grade: 'Grade 3', assisted: true,
    last: [{ w: 50, r: 8 }], lastText: 'last −50 lb assist × 8',
  },
  lat: {
    name: 'Lat Pulldown', region: 'Back › Lats', equip: 'Cable', also: 'biceps, rear delts', grade: 'Grade 2',
    pinned: [
      { kind: 'cue', text: 'Elbows under the bar, chest up. Pull to the collarbone, not the chin.' },
      { kind: 'cap', text: 'Cap at 150 lb for now; drop 10 lb if form breaks.' },
    ],
    media: [{ label: 'Coach video', url: 'https://example.com/lat-pulldown-form' }],
    last: [{ w: 140, r: 10 }, { w: 140, r: 9 }, { w: 140, r: 9 }, { w: 140, r: 8 }],
    subs: ['oneArmPulldown', 'straightArm'], same: ['pull'],
  },
  oneArmPulldown: {
    name: 'Single-Arm Cable Pulldown', region: 'Back › Lats', equip: 'Cable', last: [{ w: 60, r: 12 }],
  },
  straightArm: { name: 'Straight-Arm Pulldown', region: 'Back › Lats', equip: 'Cable', last: [{ w: 50, r: 15 }] },
  row: {
    name: 'Seated Cable Row', region: 'Back › Mid-back', equip: 'Cable', also: 'biceps, rear delts', grade: 'Grade 2',
    pinned: [{ kind: 'cue', text: 'Sit tall, ribs down. Squeeze for a one-count at the end of each rep.' }],
    last: [{ w: 120, r: 12 }, { w: 120, r: 11 }, { w: 120, r: 10 }],
    subs: ['chestRow', 'oneArmRow'], same: ['machineRow', 'oneArmRow'], // listed twice on purpose: the sheet shows it once
  },
  chestRow: {
    name: 'Chest-Supported Row', region: 'Back › Mid-back', equip: 'Dumbbells', grade: 'Grade 3',
    last: [{ w: 50, r: 10 }], lastText: 'last 50 lb DBs × 10',
  },
  oneArmRow: { name: 'Single-Arm Cable Row', region: 'Back › Mid-back', equip: 'Cable', last: [{ w: 55, r: 12 }] },
  machineRow: { name: 'Machine Row', region: 'Back › Mid-back', equip: 'Machine', last: [{ w: 110, r: 10 }] },
  bandFace: {
    name: 'Band Face Pull', region: 'Back › Rear delts', equip: 'Bands', gear: 'Bands', alt: 'cableFace',
    last: [{ w: 0, r: 15 }], lastText: 'last heavy band × 15',
    subs: ['reversePec'], same: ['cableFace'],
  },
  cableFace: { name: 'Cable Face Pull', region: 'Back › Rear delts', equip: 'Cable', last: [{ w: 40, r: 15 }] },
  reversePec: { name: 'Reverse Pec Deck', region: 'Back › Rear delts', equip: 'Machine', last: [{ w: 70, r: 15 }] },
  hammer: {
    name: 'Hammer Curl', region: 'Arms › Biceps', equip: 'Dumbbells', also: 'forearms', grade: 'Grade 3',
    last: [{ w: 30, r: 12 }, { w: 30, r: 11 }, { w: 30, r: 10 }], lastText: 'last 30 lb DBs × 12',
    subs: ['ropeCurl'], same: ['inclineCurl'],
  },
  ropeCurl: { name: 'Cable Rope Curl', region: 'Arms › Biceps', equip: 'Cable', last: [{ w: 50, r: 12 }] },
  inclineCurl: {
    name: 'Incline DB Curl', region: 'Arms › Biceps', equip: 'Dumbbells',
    last: [{ w: 20, r: 10 }], lastText: 'last 20 lb DBs × 10',
  },
  lateralWalk: {
    name: 'Banded Lateral Walk', region: 'Hips › Glute med', equip: 'Hip Halo', gear: 'Hip Halo', alt: 'hipAbduction',
    last: [{ w: 0, r: 12 }], lastText: 'last 12 steps each way',
    subs: ['hipAbduction'], same: [],
  },
  hipAbduction: {
    name: 'Cable Hip Abduction', region: 'Hips › Glute med', equip: 'Cable', last: [{ w: 20, r: 12 }],
  },

  // Library only: other program days (`day`), and exercises kept out of the program (`excluded`).
  behindNeck: {
    name: 'Behind-the-Neck Pulldown', region: 'Back › Lats', equip: 'Cable', excluded: true, lastText: 'not logged',
  },
  deadBug: {
    name: 'Dead Bug', region: 'Core › Anti-extension', equip: 'Bodyweight', day: 'Push A', grade: 'Grade 3',
    lastText: 'last 3 × 10 each side', media: [{ label: 'Coach video', url: 'https://example.com/dead-bug' }],
  },
  abWheel: { name: 'Ab Wheel Rollout', region: 'Core › Anti-extension', equip: 'Ab wheel', day: 'Push B', lastText: 'last 8 reps' },
  pallof: {
    name: 'Pallof Press', region: 'Core › Anti-rotation', equip: 'Cable or Bands', day: 'Pull B',
    lastText: 'last 30 × 12 each side', media: [{ label: 'Setup video', url: 'https://example.com/pallof-press' }],
  },
  suitcase: {
    name: 'Suitcase Carry', region: 'Core › Anti-lateral-flexion', equip: 'Dumbbell', day: 'Push A',
    lastText: 'last 60 lb × 40 s each side',
  },
  dbBench: {
    name: 'Dumbbell Bench Press', region: 'Chest › Mid chest', equip: 'Dumbbells', day: 'Push A', grade: 'Grade 3',
    last: [{ w: 55, r: 10 }], lastText: 'last 55 lb DBs × 10',
  },
  inclineMachine: { name: 'Incline Machine Press', region: 'Chest › Upper chest', equip: 'Machine', day: 'Push B', last: [{ w: 90, r: 10 }] },
  cableFly: { name: 'Cable Fly', region: 'Chest › Mid chest', equip: 'Cable', day: 'Push B', last: [{ w: 25, r: 15 }] },
  landmine: {
    name: 'Half-Kneeling Landmine Press', region: 'Shoulders › Front delts', equip: 'Landmine', day: 'Push A',
    grade: 'Grade 3', last: [{ w: 45, r: 10 }], media: [{ label: 'Form check', url: 'https://example.com/landmine-press' }],
  },
  lateralRaise: { name: 'Cable Lateral Raise', region: 'Shoulders › Side delts', equip: 'Cable', day: 'Push B', last: [{ w: 15, r: 15 }] },
  uprightRow: {
    name: 'Upright Row', region: 'Shoulders › Side delts', equip: 'Barbell', excluded: true, lastText: 'not logged',
  },
  pushdown: { name: 'Rope Pushdown', region: 'Arms › Triceps', equip: 'Cable', day: 'Push A', last: [{ w: 50, r: 12 }] },
  goblet: {
    name: 'Goblet Box Squat', region: 'Legs › Quads', equip: 'Dumbbell', day: 'Legs', grade: 'Grade 2',
    last: [{ w: 60, r: 10 }], lastText: 'last 60 lb DB × 10', media: [{ label: 'Coach video', url: 'https://example.com/goblet-box-squat' }],
  },
  legPress: { name: 'Leg Press', region: 'Legs › Quads', equip: 'Machine', day: 'Legs', grade: 'Grade 3', last: [{ w: 230, r: 12 }] },
  rdl: { name: 'Dumbbell Romanian Deadlift', region: 'Legs › Hamstrings', equip: 'Dumbbells', day: 'Legs', last: [{ w: 45, r: 10 }], lastText: 'last 45 lb DBs × 10' },
  legCurl: { name: 'Seated Leg Curl', region: 'Legs › Hamstrings', equip: 'Machine', day: 'Legs', last: [{ w: 80, r: 12 }] },
  calfRaise: { name: 'Standing Calf Raise', region: 'Legs › Calves', equip: 'Machine', day: 'Legs', last: [{ w: 120, r: 15 }] },
  // The made-up travel routine's movements.
  hipCircles: { name: 'Hip Circles', region: 'Other › Other', equip: 'Bodyweight', routine: true },
  armSwings: { name: 'Arm Swings', region: 'Other › Other', equip: 'Bodyweight', routine: true },
  ankleRocks: { name: 'Ankle Rocks', region: 'Other › Other', equip: 'Bodyweight', routine: true },
  backpackRow: {
    name: 'Backpack Row', region: 'Back › Mid-back', equip: 'Backpack', day: 'Travel',
    pinned: [{ kind: 'cue', text: 'Pack it evenly and pull to the hip.' }],
    lastTravel: [{ w: 20, r: 12 }, { w: 20, r: 12 }, { w: 20, r: 10 }], subs: ['bandRow', 'chestRow'], same: ['row'],
  },
  bandRow: { name: 'Band Row', region: 'Back › Mid-back', equip: 'Bands' },
  benchPushup: { name: 'Bench Push-up', region: 'Chest › Mid chest', equip: 'Bodyweight', day: 'Travel' },
  tempoSquat: { name: 'Tempo Squat', region: 'Legs › Quads', equip: 'Bodyweight', day: 'Travel' },
  snowAngel: { name: 'Reverse Snow Angel', region: 'Back › Rear delts', equip: 'Bodyweight', day: 'Travel' },
  floorBridge: { name: 'Floor Bridge', region: 'Hips › Glutes', equip: 'Bodyweight', day: 'Travel' },
  forearmPlank: { name: 'Forearm Plank', region: 'Core › Anti-extension', equip: 'Bodyweight', measure: 'seconds', day: 'Travel' },
  sidePlank: {
    name: 'Side Plank', region: 'Core › Anti-lateral-flexion', equip: 'Bodyweight', measure: 'seconds', perSide: true, day: 'Travel',
  },
  childPose: { name: "Child's Pose", region: 'Other › Other', equip: 'Bodyweight', routine: true },
  chestOpener: { name: 'Chest Opener', region: 'Other › Other', equip: 'Bodyweight', routine: true },
  hipThrust: { name: 'Hip Thrust', region: 'Hips › Glutes', equip: 'Barbell', day: 'Legs', grade: 'Grade 3', last: [{ w: 135, r: 10 }] },
};

export const CATALOG = Object.fromEntries(
  Object.entries(exercises).map(([id, ex]) => [id, { id, ...ex }]),
);

// rest is in seconds; s6 has none, so it uses Settings > Workout > Default rest.
export const PROGRAM = {
  name: 'Pull A',
  version: 'v1',
  weekday: 4, // Friday, whatever day the demo is opened
  slots: [
    { id: 's1', exercise: 'pull', sets: 4, reps: '6–8', rest: 120 },
    { id: 's2', exercise: 'lat', sets: 4, reps: '8–10', rest: 90 },
    { id: 's3', exercise: 'row', sets: 3, reps: '10–12', rest: 90 },
    { id: 's4', exercise: 'bandFace', sets: 3, reps: '15', rest: 60 },
    { id: 's5', exercise: 'hammer', sets: 3, reps: '10–12', rest: 60 },
    { id: 's6', exercise: 'lateralWalk', sets: 3, reps: '12' },
  ],
  // Shaped like the API's cardio entries.
  cardio: [{ mode: 'Incline walk', minutes_min: 20, minutes_max: 20, settings: { incline: 8, speed_mph: 3 } }],
};

// The made-up program's days, shaped like the API's /plans.
const lift = (key, exercise, sets, min, max) => ({
  key, block: 'main', exercise_id: exercise, code: key, loggable: true, sets_min: sets, sets_max: sets, sets_text: String(sets),
  measure: 'reps', target_min: min, target_max: max, per_side: false, target_text: `${min}-${max}`, rest_s: 90,
  display_name: exercises[exercise].name,
});
const bike = [{ mode: 'Bike', minutes_min: 25, minutes_max: 25, settings: {} }];
export const DAYS = [
  {
    weekday: 0, name: 'Push A', cardio: bike,
    slots: [lift('1', 'dbBench', 3, 8, 10), lift('2', 'landmine', 3, 8, 10), lift('3', 'lateralRaise', 3, 12, 15), lift('4', 'pushdown', 3, 10, 12)],
  },
  {
    weekday: 2, name: 'Legs', cardio: bike,
    slots: [lift('1', 'goblet', 3, 8, 10), lift('2', 'legPress', 3, 10, 12), lift('3', 'rdl', 3, 8, 10), lift('4', 'calfRaise', 3, 12, 15)],
  },
  { weekday: 4, name: PROGRAM.name, cardio: [], slots: [] }, // today's own: PROGRAM above
];

// The made-up travel routine, shaped like the API's `travel`.
const item = (key, block, exercise, dose) => ({
  key, block, exercise_id: exercise, code: key.slice(2), loggable: false, sets_text: dose, target_text: dose, display_name: exercises[exercise].name,
});
const station = (n, exercise, text, more = {}) => ({
  key: `T-${n}`, block: 'main', exercise_id: exercise, code: String(n), loggable: true, sets_min: 3, sets_max: 3, sets_text: '3',
  measure: 'reps', target_min: parseInt(text, 10) || null, target_max: null, per_side: false, target_text: text, rest_s: 20,
  display_name: exercises[exercise].name, ...more,
});
export const TRAVEL = {
  name: 'Travel',
  version: 'Travel v1',
  circuit: { rounds: 3, work_s: 40, rest_s: 20, round_rest_s: 60 },
  slots: [
    item('T-W1', 'warmup', 'hipCircles', '1 round'),
    item('T-W2', 'warmup', 'armSwings', '20 each'),
    item('T-W3', 'warmup', 'ankleRocks', '1 min'),
    station(1, 'backpackRow', '10-12', { short: true }),
    station(2, 'benchPushup', '8-12', { short: true }),
    station(3, 'tempoSquat', '15', { short: true }),
    station(4, 'snowAngel', '10 slow'),
    station(5, 'floorBridge', '12-15'),
    station(6, 'deadBug', 'changes each round', {
      short: true,
      rotation: [
        { exercise_id: 'deadBug', measure: 'reps', target_min: 8, target_max: 8, per_side: true, text: '8/side' },
        { exercise_id: 'forearmPlank', measure: 'seconds', target_min: 30, target_max: 30, per_side: false, text: '30 s' },
        { exercise_id: 'sidePlank', measure: 'seconds', target_min: 20, target_max: 20, per_side: true, text: '20 s/side' },
      ],
    }),
    item('T-C1', 'cooldown', 'childPose', '1 min'),
    item('T-C2', 'cooldown', 'chestOpener', '2 x 30 s'),
  ],
};

export const GEAR = ['Bands', 'Hip Halo', 'Straps'];

// Mid-workout: the first exercise is done, the second is two sets in and resting.
export const DEMO_SESSION = {
  status: { s1: 'done', s2: 'active' },
  logged: {
    s1: [{ w: 50, r: 8 }, { w: 50, r: 8 }, { w: 50, r: 7 }, { w: 50, r: 7 }],
    s2: [{ w: 140, r: 10 }, { w: 140, r: 10 }],
  },
  gear: { Bands: true, 'Hip Halo': false, Straps: true },
  restLeft: 72,
};
