<script>
  // The pager's last page before cardio: one button to add an exercise to today.
  import Icon from './Icon.svelte';
  import { ui } from '../stores/workout.svelte.js';
</script>

<div class="app__scroll pager-body">
  <header class="stack-tight">
    <span class="hr-eyebrow">Today only</span>
    <h1 class="title screen-title">Anything else?</h1>
  </header>
  <p class="body muted hint">Add any exercise from the library to today. Your program stays as it is.</p>
</div>
<div class="app__bar app__bar--log">
  <button class="hr-btn hr-btn--primary hr-btn--hero" onclick={() => (ui.adding = true)}><Icon name="plus" />Add exercise</button>
</div>
