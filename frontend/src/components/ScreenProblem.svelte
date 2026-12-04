<script>
  // Shown in place of a screen that could not be drawn, so the app is never a blank page. The menu
  // still works; leaving for another screen tries again.
  import Nav from './Nav.svelte';
  import { route } from '../router.svelte.js';

  let { reset } = $props();
  const from = route.path;
  $effect(() => {
    if (route.path !== from) reset();
  });
</script>

<div class="app__scroll" role="alert">
  <h1 class="title screen-title">This screen couldn't open</h1>
  <p class="body muted">Everything you logged is still on this phone. Don't sign out or clear the app's data.</p>
  <button class="hr-btn hr-btn--primary" onclick={() => location.reload()}>Try again</button>
  <a class="hr-btn hr-btn--secondary" href="#/settings">Settings</a>
</div>
<div class="app__bar"><Nav /></div>
