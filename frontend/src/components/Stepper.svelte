<script>
  import Icon from './Icon.svelte';
  import { fmt } from '../stores/workout.svelte.js';

  // value is null until edited; the placeholder (last time's value) is what gets logged then.
  let { label, value, placeholder, step, inputmode, ariaLabel, decLabel, incLabel, onchange } = $props();
  // With nothing entered and nothing to offer (first log), the buttons start from 0.
  const current = $derived(value ?? placeholder ?? 0);

  async function typed(event) {
    const input = event.currentTarget;
    const v = Number.parseFloat(input.value);
    const saved = await onchange(Number.isNaN(v) ? null : Math.max(0, v));
    if (saved === false) input.value = value === null ? '' : fmt(value); // it could not be stored
  }
</script>

<div class="hr-stepper">
  <span class="hr-eyebrow">{label}</span>
  <span class="hr-stepper__box">
    <button class="hr-stepper__step" aria-label={decLabel} onclick={() => onchange(Math.max(0, current - step))}>
      <Icon name="minus" />
    </button>
    <input
      {inputmode}
      placeholder={placeholder == null ? 'Enter' : fmt(placeholder)}
      value={value === null ? '' : fmt(value)}
      onchange={typed}
      aria-label={ariaLabel}
    >
    <button class="hr-stepper__step" aria-label={incLabel} onclick={() => onchange(current + step)}>
      <Icon name="plus" />
    </button>
  </span>
</div>
