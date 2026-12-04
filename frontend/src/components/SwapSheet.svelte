<script>
  import Icon from './Icon.svelte';
  import Sheet from './Sheet.svelte';
  import LibraryList from './LibraryList.svelte';
  import { closeSwap, day, exerciseFor, pickFromLibrary, pickSwap, swapGroups, ui } from '../stores/workout.svelte.js';

  const slot = $derived(ui.swapFor ? day.slots[ui.swapFor] : null);

  const groups = $derived(slot ? swapGroups(slot) : []);
  const listed = $derived(
    new Set([String(slot ? exerciseFor(slot).id : ''), ...groups.flatMap((g) => g.options.map((o) => String(o.id)))]),
  );
</script>

{#if slot}
  {@const ex = exerciseFor(slot)}
  <Sheet label={`Swap ${ex.name}`} onclose={closeSwap}>
    <div class="stack-tight">
      <span class="hr-eyebrow">{ex.region}</span>
      <h2 class="hr-sheet__title">Swap {ex.name}</h2>
      <span class="hr-jjk">Weapon Swap</span>
    </div>
    {#each groups as group (group.label)}
      <div class="stack">
        <span class="hr-eyebrow">{group.label}</span>
        {#each group.options as option (option.id)}
          <button class="hr-sheet__option" onclick={() => pickSwap(option.id)}>
            <span class="option-text">
              <span class="option-name">{option.name}</span>
              <span class="meta">{option.meta}</span>
            </span>
            <span class="muted"><Icon name="chevron-right" /></span>
          </button>
        {/each}
      </div>
    {/each}

    <section class="stack" aria-labelledby="swap-all-label">
      <span id="swap-all-label" class="hr-eyebrow">All exercises</span>
      <LibraryList {listed} onpick={pickFromLibrary} />
    </section>

    <button class="hr-btn hr-btn--secondary" onclick={closeSwap}>Cancel</button>
  </Sheet>
{/if}
