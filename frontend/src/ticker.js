// Calls update() four times a second while something on screen counts down, and at once when the
// app comes back to the front (a locked screen or another app freezes timers). Timers here never
// count ticks: they compare the clock with a stored time, so they are right after any pause.
// Returns the function that stops it, so it can be an $effect's result.
export function ticker(update) {
  const back = () => document.visibilityState === 'visible' && update();
  const timer = setInterval(update, 250);
  document.addEventListener('visibilitychange', back);
  window.addEventListener('pageshow', back);
  update();
  return () => {
    clearInterval(timer);
    document.removeEventListener('visibilitychange', back);
    window.removeEventListener('pageshow', back);
  };
}
