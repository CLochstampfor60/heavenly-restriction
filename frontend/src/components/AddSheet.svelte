<script>
  // "Add exercise": pick one from the library for today only. From the pager it opens the new
  // page; from Today it just joins the list.
  import LibraryList from './LibraryList.svelte';
  import Sheet from './Sheet.svelte';
  import { replace } from '../router.svelte.js';
  import { addExercise, day, exerciseFor, order, ui } from '../stores/workout.svelte.js';

  const listed = $derived(new Set(order().map((id) => String(exerciseFor(day.slots[id]).id))));

  async function pick(row) {
    const id = await addExercise(row);
    if (id && location.hash.startsWith('#/log/')) replace(`/log/${id}`);
  }
</script>

{#if ui.adding}
  <Sheet label="Add exercise" onclose={() => (ui.adding = false)}>
    <div class="stack-tight">
      <span class="hr-eyebrow">Today only</span>
      <h2 class="hr-sheet__title">Add exercise</h2>
    </div>
    <section class="stack" aria-label="All exercises">
      <LibraryList {listed} onpick={pick} />
    </section>
    <button class="hr-btn hr-btn--secondary" onclick={() => (ui.adding = false)}>Cancel</button>
  </Sheet>
{/if}
