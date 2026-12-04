// Load order matters: tokens, then components, then the app's own CSS.
import '@ds/tokens.css';
import '@ds/components/bundle.css';
import './app.css';

import { mount } from 'svelte';
import App from './App.svelte';
import { checkAuth, needsSignIn } from './stores/auth.svelte.js';
import { loadDeleted } from './stores/deleted.svelte.js';
import { restoreSettings, watchSystemTheme } from './settings.svelte.js';
import { loadPrefs } from './stores/prefs.svelte.js';
import { resendMissedDays } from './stores/resend.js';
import { checkPersistence } from './stores/storage.svelte.js';
import { registerServiceWorker } from './stores/updates.svelte.js';
import { loadToday } from './stores/workout.svelte.js';

watchSystemTheme();
checkPersistence();
registerServiceWorker();

// Sign in first when online without a session (nothing loads before that). Offline, the app
// opens from this phone's copy and changes queue until sign-in. Then load today's program (API,
// or demo data) and resume the session before the first render.
const target = document.getElementById('app');
// A step that fails never keeps the app from opening.
async function attempt(step) {
  try {
    await step();
  } catch (error) {
    console.error('A startup step failed; opening the app without it.', error);
  }
}

async function start() {
  await attempt(restoreSettings);
  await attempt(checkAuth);
  if (needsSignIn()) {
    location.hash = '#/login';
    mount(App, { target });
    return;
  }
  await attempt(loadPrefs); // before loadToday, so a rest timer left running obeys the setting
  await attempt(loadDeleted); // sets deleted from history stay hidden, offline too
  await attempt(loadToday);
  mount(App, { target });
  resendMissedDays(); // after the app is open; it never throws
}
start();
