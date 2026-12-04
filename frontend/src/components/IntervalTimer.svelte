<script>
  // The travel circuit's interval timer: work, rest, work, rest, then a longer rest between rounds.
  // Optional (the page's button turns it on) and separate from the rest timer. Like that one it is
  // worked out from the time it started, never counted, so it is right after a locked screen.
  import { phaseAt } from '../logic.js';
  import { replace } from '../router.svelte.js';
  import { circuit, clock, exerciseFor, day, endInterval, interval, pauseInterval, startInterval } from '../stores/workout.svelte.js';
  import { ticker } from '../ticker.js';

  let { slotId } = $props();

  const RING = 2 * Math.PI * 13;
  const c = $derived(circuit());
  const going = $derived(interval.startedAt != null);
  const paused = $derived(interval.pausedAt != null);
  const at = $derived(phaseAt(interval.phases, (interval.pausedAt ?? interval.now) - (interval.startedAt ?? 0)));
  const phase = $derived(at.phase);
  const name = $derived(phase && day.slots[phase.station] ? exerciseFor(day.slots[phase.station], phase.round - 1).name : '');
  const working = $derived(phase?.kind === 'work');
  const label = $derived.by(() => {
    if (!going) return `${c.work_s} s work · ${c.rest_s} s rest`;
    if (!phase) return 'Every round done';
    const what = { ready: 'Get ready', work: 'Work', rest: 'Rest', round: 'Long rest' }[phase.kind];
    return `${paused ? 'Paused' : what} · round ${phase.round}`;
  });

  $effect(() => {
    if (!going || paused || !phase) return;
    return ticker(() => (interval.now = Date.now()));
  });

  // One buzz when work starts, two when it ends; only for a change seen as it happens.
  let last = null;
  $effect(() => {
    const index = at.index;
    if (going && !paused && last != null && index === last + 1) navigator.vibrate?.(working ? 300 : [150, 100, 150]);
    last = going ? index : null;
  });

  // The screen stays on while it runs, where the browser allows it. Locking it by hand is fine too.
  $effect(() => {
    if (!going || paused || !phase || !navigator.wakeLock) return;
    let lock = null;
    let over = false;
    const hold = async () => {
      if (document.visibilityState !== 'visible') return;
      try {
        lock = await navigator.wakeLock.request('screen');
        if (over) lock.release();
      } catch {
        // low battery or not allowed: the timer is right either way
      }
    };
    hold();
    document.addEventListener('visibilitychange', hold); // a hidden page loses its lock
    return () => {
      over = true;
      document.removeEventListener('visibilitychange', hold);
      lock?.release().catch(() => {});
    };
  });
</script>

<div
  class="hr-timer interval"
  class:hr-timer--done={working || (going && !phase)}
  role="timer"
  aria-label={going && phase ? `Interval timer: ${label}, ${at.left} seconds left. ${name}` : 'Interval timer'}
>
  <svg class="hr-timer__ring" viewBox="0 0 32 32" aria-hidden="true">
    <circle class="hr-track" cx="16" cy="16" r="13"></circle>
    {#if going}
      <circle
        class="hr-prog"
        cx="16"
        cy="16"
        r="13"
        stroke-dasharray={RING}
        stroke-dashoffset={phase ? RING * (1 - at.left / phase.seconds) : 0}
      ></circle>
    {/if}
  </svg>
  <span class="hr-timer__grow">
    <span class="hr-timer__time">{#if !going}{clock(c.work_s)}{:else if phase}{clock(at.left)}{:else}Circuit done{/if}</span>
    <span class="hr-timer__label">{label}</span>
    {#if going && phase}
      {#if phase.station === slotId}
        <span class="hr-timer__label interval__where">{working ? '' : 'Next: '}{name}</span>
      {:else}
        <a
          class="hr-timer__label interval__where interval__link"
          href="#/log/{phase.station}"
          onclick={(e) => {
            e.preventDefault();
            replace(`/log/${phase.station}`);
          }}>{working ? 'Now: ' : 'Next: '}{name}</a
        >
      {/if}
    {/if}
  </span>
  {#if !going}
    <button class="hr-btn hr-btn--secondary hr-btn--compact timer-btn" aria-label="Start the interval timer" onclick={() => startInterval(slotId)}>Start</button>
  {:else}
    {#if phase}
      <button class="hr-btn hr-btn--ghost hr-btn--compact timer-btn" aria-label="{paused ? 'Resume' : 'Pause'} the interval timer" onclick={pauseInterval}>
        {paused ? 'Resume' : 'Pause'}
      </button>
    {/if}
    <button class="hr-btn hr-btn--ghost hr-btn--compact timer-btn" aria-label="End the interval timer" onclick={endInterval}>{phase ? 'End' : 'Close'}</button>
  {/if}
</div>
