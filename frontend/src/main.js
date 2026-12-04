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
async function start() {
  await restoreSettings();
  await checkAuth();
  if (needsSignIn()) {
    location.hash = '#/login';
    mount(App, { target });
    return;
  }
  await loadPrefs(); // before loadToday, so a rest timer left running obeys the setting
  await loadDeleted(); // sets deleted from history stay hidden, offline too
  await loadToday();
  await resendMissedDays();
  mount(App, { target });
}
start();
