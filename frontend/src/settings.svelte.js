// Per-device appearance settings. public/theme-init.js owns the keys and applies them before first
// paint; this module keeps a reactive copy for the Settings screen.
//
// Saved twice. localStorage is what theme-init.js can read in time, but Chromium writes it to disk
// late (up to a minute after a change), so closing the app soon after a change lost it. IndexedDB
// is written at once: it is the copy that counts, and restoreSettings() repairs localStorage from
// it at launch. Its own database, so signing out (which wipes the app's data) keeps the look.
import Dexie from 'dexie';

const device = new Dexie('heavenly-restriction-device');
device.version(1).stores({ settings: 'key' });

export const settings = $state({ ...window.hrReadSettings(), shown: shownTheme() });

function shownTheme() {
  return document.documentElement.getAttribute('data-theme');
}

function save(key, value) {
  try {
    localStorage.setItem(key, value);
  } catch {
    // Storage blocked (private window): the choice lasts until the page closes.
  }
  apply();
  device.settings.put({ key, value }).catch(() => {});
}

// Call before the first render: a choice localStorage lost (or never had) comes back.
export async function restoreSettings() {
  try {
    for (const key of ['theme', 'accent']) {
      const saved = await device.settings.get(`hr-${key}`);
      if (saved) {
        if (saved.value !== settings[key]) settings[key] = saved.value;
        localStorage.setItem(`hr-${key}`, saved.value);
      } else if (localStorage.getItem(`hr-${key}`)) {
        // Chosen before this copy existed.
        await device.settings.put({ key: `hr-${key}`, value: settings[key] });
      }
    }
  } catch {
    // no IndexedDB: localStorage alone, as before
  }
  apply();
}

function apply() {
  window.hrApplySettings({ theme: settings.theme, accent: settings.accent });
  settings.shown = shownTheme();
}

export function setTheme(theme) {
  settings.theme = theme;
  save('hr-theme', theme);
}

export function setAccent(accent) {
  settings.accent = accent;
  save('hr-accent', accent);
}

// "System" follows the phone; re-apply when it switches between light and dark.
export function watchSystemTheme() {
  window.matchMedia('(prefers-color-scheme: light)').addEventListener('change', apply);
}
