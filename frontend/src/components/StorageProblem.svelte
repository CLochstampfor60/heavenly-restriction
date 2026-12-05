<script>
  // Blocks the app while the last change is not stored on this phone (stores/commit.svelte.js).
  import Icon from './Icon.svelte';
  import Sheet from './Sheet.svelte';
  import { answerStorage, storage } from '../stores/commit.svelte.js';
</script>

{#if storage.problem}
  <Sheet label={storage.problem === 'failed' ? 'Not saved' : 'Still saving'} onclose={() => {}}>
    {#if storage.problem === 'failed'}
      <div class="stack-tight" role="alert">
        <h2 class="hr-sheet__title">Not saved</h2>
        <p class="body">This phone couldn't store your last change, so it was not made. Everything before it is safe.</p>
        <p class="small muted">The phone may be out of space. Free some up, then try again.</p>
      </div>
      <button class="hr-btn hr-btn--primary" onclick={() => answerStorage(true)}><Icon name="check" />Try again</button>
      <button class="hr-btn hr-btn--secondary" onclick={() => answerStorage(false)}>Continue without it</button>
    {:else}
      <div class="stack-tight" role="alert">
        <h2 class="hr-sheet__title">Still saving</h2>
        <p class="body">Your last change isn't stored on this phone yet. Keep the app open; this closes by itself.</p>
      </div>
      <button class="hr-btn hr-btn--secondary" onclick={() => location.reload()}>Restart the app without it</button>
    {/if}
  </Sheet>
{/if}
