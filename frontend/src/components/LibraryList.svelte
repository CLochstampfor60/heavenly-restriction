<script>
  // The whole library (cached, so it works with no signal) in a sheet: search, then regions that
  // open. Excluded exercises and those in `listed` (ids as strings) are left out.
  import Icon from './Icon.svelte';
  import { libraryRegions } from '../logic.js';
  import { loadLibrary } from '../stores/source.svelte.js';
  import { lastText } from '../stores/workout.svelte.js';

  let { listed, onpick } = $props();

  let library = $state(null); // rows, once loaded
  let failed = $state(false);
  let query = $state('');
  let open = $state({}); // region name -> expanded

  loadLibrary(lastText)
    .then((rows) => (library = rows))
    .catch(() => (failed = true));

  const regions = $derived(library ? libraryRegions(library, listed, query) : []);
  const searching = $derived(query.trim() !== '');
</script>

<label class="hr-search">
  <Icon name="search" />
  <input type="search" placeholder="Search all exercises" aria-label="Search all exercises" bind:value={query}>
</label>
{#if failed}
  <span class="meta">The full list needs a connection once; after that it works offline.</span>
{:else if !library}
  <span class="meta">Loading the exercise list…</span>
{:else if !regions.length}
  <span class="meta">{searching ? 'No exercise matches.' : 'Every exercise is listed above.'}</span>
{/if}
{#each regions as rg (rg.name)}
  {@const isOpen = searching || !!open[rg.name]}
  <div class="stack">
    <button class="region-head" aria-expanded={isOpen} onclick={() => (open[rg.name] = !open[rg.name])}>
      <span class="region-head__name">{rg.name}</span>
      <span class="meta-strong">{rg.rows.length}</span>
      <span class="region-head__chev" class:region-head__chev--open={isOpen}><Icon name="chevron-down" /></span>
    </button>
    {#if isOpen}
      <div class="region-body">
        {#each rg.rows as row (row.id)}
          <button class="hr-sheet__option" onclick={() => onpick(row)}>
            <span class="option-text">
              <span class="option-name">{row.name}</span>
              <span class="meta">{row.muscle ?? ''}{row.muscle ? ' · ' : ''}{row.lastText}</span>
            </span>
            <span class="muted"><Icon name="chevron-right" /></span>
          </button>
        {/each}
      </div>
    {/if}
  </div>
{/each}
