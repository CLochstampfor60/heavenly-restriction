<script>
  // Today's menu: Settings, and Switch today's workout (any program day, or Travel, today only).
  import Icon from './Icon.svelte';
  import Sheet from './Sheet.svelte';
  import { currentPlan, planOptions, switchPlan, ui } from '../stores/workout.svelte.js';

  let options = $state(null);
  let failed = $state(false);
  const now = $derived(currentPlan());

  planOptions()
    .then((list) => (options = list))
    .catch(() => (failed = true));
</script>

<Sheet label="Menu" onclose={() => (ui.menu = false)}>
  <a class="hr-sheet__option" href="#/settings" onclick={() => (ui.menu = false)}>
    <span class="option-text"><span class="option-name">Settings</span></span>
    <span class="muted"><Icon name="chevron-right" /></span>
  </a>
  {#if failed || !options || options.length > 1}
    <section class="stack" aria-labelledby="switch-label">
      <div class="stack-tight">
        <h2 id="switch-label" class="hr-sheet__title">Switch today's workout</h2>
        <span class="meta">Today only. Anything already logged stays.</span>
      </div>
      {#if failed}
        <span class="meta">The other days need a connection once a day; after that they work offline.</span>
      {:else if !options}
        <span class="meta">Loading the program…</span>
      {:else}
        {#each options as o (o.plan)}
          <button class="hr-sheet__option" aria-current={o.plan === now ? 'true' : undefined} onclick={() => switchPlan(o.plan)}>
            <span class="option-text">
              <span class="option-name">{o.day}</span>
              <span class="meta">{o.name}{o.own ? ' · planned today' : ''}</span>
            </span>
            {#if o.plan === now}<span class="choice-check"><Icon name="check" /></span>{/if}
          </button>
        {/each}
      {/if}
    </section>
  {/if}
  <button class="hr-btn hr-btn--secondary" onclick={() => (ui.menu = false)}>Cancel</button>
</Sheet>
