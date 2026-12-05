<script>
  import Icon from '../components/Icon.svelte';
  import Nav from '../components/Nav.svelte';
  import SaveStatus from '../components/SaveStatus.svelte';
  import Sheet from '../components/Sheet.svelte';
  import TodayMenu from '../components/TodayMenu.svelte';
  import { CARDIO_TYPES, cardioText, cardioType, finishMessage, finishPrompt, formatDuration } from '../logic.js';
  import { setDemo } from '../mode.js';
  import { go } from '../router.svelte.js';
  import { source } from '../stores/source.svelte.js';
  import {
    blockLabel,
    canRemoveExercise,
    circuit,
    day,
    exerciseFor,
    finishAndSync,
    firstUnfinishedId,
    hasTravel,
    lastTextFor,
    later,
    loggedCount,
    markCardio,
    markItem,
    markStarted,
    openSlots,
    openSwap,
    order,
    planText,
    planTitle,
    requiredIds,
    plannedSets,
    removeExercise,
    rotates,
    setWord,
    slotNote,
    switchedTitle,
    todayCardio,
    todaySeconds,
    toggleGear,
    toggleShort,
    toggleTravel,
    traveling,
    ui,
    undoStop,
  } from '../stores/workout.svelte.js';

  const date = new Date().toLocaleDateString('en-US', { weekday: 'short', month: 'short', day: 'numeric' });

  const travel = $derived(traveling());
  const title = $derived(planTitle());
  const switched = $derived(switchedTitle());
  const ids = $derived(order());
  const cardio = $derived(todayCardio());
  const canShorten = $derived(travel && day.order.some((id) => day.slots[id].plan.short));
  const required = $derived(requiredIds());
  const total = $derived(required.length);
  const doneCount = $derived(required.filter((id) => day.slots[id].status === 'done').length);
  const begun = $derived(
    ids.some((id) => day.slots[id].status !== 'todo') || cardio.some((c) => c.status !== 'todo'),
  );
  const brought = $derived(Object.keys(day.gear).filter((g) => day.gear[g]));

  // Program order by block; Add exercise, then cardio, go after the forearm block, before the
  // cool-down; anything moved to Later comes last.
  const groups = $derived.by(() => {
    const out = [];
    let cardioPlaced = false;
    const placeCardio = () => {
      if (cardioPlaced) return;
      out.push({ key: 'add', label: 'Add exercise', ids: [] });
      if (cardio.length) out.push({ key: 'cardio', label: blockLabel('cardio'), ids: [] });
      cardioPlaced = true;
    };
    for (const id of ids) {
      const slot = day.slots[id];
      const key = slot.later ? 'later' : slot.plan.block;
      if (key === 'cooldown' || key === 'later') placeCardio();
      if (out.at(-1)?.key !== key) out.push({ key, label: key === 'later' ? 'Later' : blockLabel(key), ids: [] });
      out.at(-1).ids.push(id);
    }
    placeCardio();
    return out;
  });

  // Start workout / Continue open the pager at the first exercise not yet ended; with every
  // required exercise ended, the button finishes the workout.
  const ENDED = ['done', 'stopped', 'skipped'];
  const hero = $derived.by(() => {
    if (day.finished || !ids.length) return null;
    if (!required.every((id) => ENDED.includes(day.slots[id].status))) {
      const id = firstUnfinishedId();
      const name = day.slots[id] ? exerciseFor(day.slots[id]).name : day.cardio.find((c) => c.id === id)?.mode;
      return { icon: null, label: begun ? `Continue: ${name}` : 'Start workout', slot: id };
    }
    return { icon: 'check', label: 'Finish workout', slot: null };
  });

  // Set when Finish workout has forced a sync: what reached the server.
  let finishText = $state('');

  // What is (or will be) logged: the page's values, prefilled from the program; the type is
  // named when it differs from the program's wording.
  function cardioMeta(c) {
    const text = cardioText(c.log);
    if (c.log.type === cardioType(c.mode)) return text;
    return `${CARDIO_TYPES.find((t) => t.id === c.log.type)?.label} · ${text}`;
  }

  // Finish is reachable once the workout has begun. With exercises still open it asks first.
  let confirm = $state(null);

  function askFinish() {
    const open = openSlots();
    const partial = open.end.map((id) => exerciseFor(day.slots[id]).name);
    confirm = finishPrompt(open, partial);
    if (!confirm) finishWorkout();
  }

  async function finishWorkout() {
    confirm = null;
    finishText = 'Saving…';
    const result = await finishAndSync();
    if (!result) finishText = '';
    else finishText = source.demo ? 'Demo data: nothing is sent to the server.' : finishMessage(result);
  }

  async function heroAction() {
    if (!hero.slot) return askFinish();
    const { slot } = hero;
    // The workout's clock (automatic timing; nothing to enter).
    if (await markStarted()) go(`/log/${slot}`);
  }

  const workoutTime = $derived(formatDuration(todaySeconds()));
</script>

<div class="app__scroll">
  <header class="stack-tight">
    <div class="screen-top">
      <span class="hr-eyebrow">{date}{title.version ? ` · ${travel ? '' : 'program '}${title.version}` : ''}</span>
      <button class="hr-icon-btn screen-top__btn" aria-label="Menu" aria-haspopup="dialog" onclick={() => (ui.menu = true)}>
        <Icon name="more" />
      </button>
    </div>
    {#if switched}
      <h1 class="title screen-title">{switched} · switched</h1>
      <span class="meta">{title.name} · today only</span>
    {:else}
      <h1 class="title screen-title">Today's workout{title.name ? `: ${title.name}` : ''}</h1>
    {/if}
    <span class="hr-jjk">Today's Mission</span>
    {#if total}
      <div class="day-progress">
        <div
          class="hr-meter day-progress__meter"
          role="progressbar"
          aria-label="Exercises finished"
          aria-valuemin="0"
          aria-valuemax={total}
          aria-valuenow={doneCount}
        >
          <div class="hr-meter__fill" style:width="{(doneCount / total) * 100}%"></div>
        </div>
        <span class="small muted hr-num">{doneCount} of {total} done</span>
      </div>
    {/if}
    <SaveStatus />
    {#if source.cached}<span class="meta">Showing the program saved on this phone</span>{/if}
  </header>

  {#if source.status === 'error'}
    <section class="stack">
      <p class="body">Can't reach the server, and this phone has no saved copy of today's program yet.</p>
      <button class="hr-btn hr-btn--primary" onclick={() => location.reload()}>Try again</button>
      <button class="hr-btn hr-btn--secondary" onclick={() => setDemo(true)}>Use demo data</button>
    </section>
  {:else if source.status === 'empty'}
    <section class="stack">
      <p class="body">No program has been imported yet. Run the importer on the server (see the README), then reload.</p>
      <button class="hr-btn hr-btn--secondary" onclick={() => setDemo(true)}>Use demo data</button>
    </section>
  {:else}
    {#if hasTravel()}
      <section class="stack" aria-label="Travel">
        <button class="hr-toggle travel-toggle" role="switch" aria-checked={travel} onclick={toggleTravel}>
          <span class="option-text">
            <span class="body-strong">Travel</span>
            <span class="meta">{travel ? 'On until you switch it off' : 'Do the travel routine instead'}</span>
          </span>
          <span class="hr-toggle__switch"></span>
        </button>
        {#if canShorten}
          <button class="hr-toggle travel-toggle" role="switch" aria-checked={day.short} onclick={toggleShort}>
            <span class="option-text">
              <span class="body-strong">Short on time</span>
              <span class="meta">Only the key movements, today</span>
            </span>
            <span class="hr-toggle__switch"></span>
          </button>
        {/if}
      </section>
    {/if}

    <section class="stack" aria-label="What I brought today">
      <button class="gear-head" aria-expanded={day.gearOpen} onclick={() => (day.gearOpen = !day.gearOpen)}>
        <span class="option-text">
          <span class="body-strong">What I brought today</span>
          <span class="meta">{brought.length ? brought.join(', ') : 'Nothing extra'}</span>
        </span>
        <span class="meta-strong">{day.gearOpen ? 'Done' : 'Edit'}</span>
      </button>
      {#if day.gearOpen}
        {#each Object.keys(day.gear) as item (item)}
          <button class="hr-toggle" role="switch" aria-checked={day.gear[item]} onclick={() => toggleGear(item)}>
            <span>{item}</span><span class="hr-toggle__switch"></span>
          </button>
        {/each}
      {/if}
    </section>

    {#each groups as group (group.key)}
      {#if group.key === 'add'}
        <button class="hr-btn hr-btn--secondary hr-btn--compact" onclick={() => (ui.adding = true)}>
          <Icon name="plus" />Add exercise
        </button>
      {:else}
      <section class="stack" aria-label={group.label}>
        <span class="hr-eyebrow block-head">
          {group.label}{group.key === 'main' && travel && circuit() ? ` · ${circuit().rounds} rounds` : ''}
        </span>
        <div class="stack" role="list">
          {#if group.key === 'cardio'}
            {#each cardio as c (c.id)}
              <div role="listitem" class="hr-exrow" class:hr-exrow--done={c.status === 'done'}>
                <span class="hr-exrow__mark" aria-hidden="true"><Icon name={c.status === 'done' ? 'check' : 'pulse'} /></span>
                <a class="hr-exrow__body exrow-open" href="#/log/{c.id}">
                  <span class="hr-exrow__name">{c.mode}</span>
                  <span class="hr-exrow__meta">{cardioMeta(c)}</span>
                </a>
                {@render ticks(c.status, c.mode, (status) => markCardio(c.id, status))}
              </div>
            {/each}
          {/if}
          {#each group.ids as id (id)}
            {@const slot = day.slots[id]}
            {@const ex = exerciseFor(slot)}
            {@const note = slotNote(slot)}
            {@const isDone = slot.status === 'done'}
            {@const isSwap = note?.kind === 'info' && !isDone}
            {@const sets = loggedCount(slot)}
            {@const checklist = !slot.plan.loggable}
            {@const going = slot.status === 'active'}
            <div
              role="listitem"
              class="hr-exrow"
              class:hr-exrow--done={isDone}
              class:hr-exrow--current={going}
              class:hr-exrow--swap={isSwap && !going}
            >
              <span class="hr-exrow__mark" aria-hidden="true">
                {#if isDone}<Icon name="check" />
                {:else if slot.status === 'stopped'}<Icon name="stop" />
                {:else if slot.status === 'skipped'}<Icon name="skip" />
                {:else if going}<Icon name="partial" />
                {:else if isSwap}<Icon name="swap" />
                {:else if slot.plan.block === 'cooldown'}<Icon name="moon" />
                {:else}{slot.plan.code}{/if}
              </span>
              <a class="hr-exrow__body exrow-open" href="#/log/{id}">
                <span class="hr-exrow__name">{ex.name}</span>
                {#if !checklist}<span class="hr-tag exrow-tag">{ex.region}</span>{/if}
                <span class="hr-exrow__meta">
                  {slot.plan.optional ? 'Optional · ' : ''}{planText(slot)}{#if !checklist}{#if sets}{` · ${sets} of ${plannedSets(slot)} ${setWord(slot)}s`}{:else if !rotates(slot)}{` · ${lastTextFor(slot)}`}{/if}{/if}
                </span>
                {#if note}
                  <span class={note.kind === 'info' ? 'hr-exrow__note' : 'hr-exrow__meta'}>{note.text}</span>
                {/if}
              </a>
              {#if checklist}
                {@render ticks(slot.status, ex.name, (status) => markItem(id, status))}
              {:else if isDone}
                <span class="hr-chip hr-chip--done"><Icon name="check" />Done</span>
              {:else if slot.status === 'stopped'}
                <button class="hr-btn hr-btn--secondary hr-btn--compact exrow-undo" onclick={() => undoStop(id)}>Undo stop</button>
              {:else}
                <span class="hr-exrow__actions">
                  {#if canRemoveExercise(slot)}
                    <button class="hr-icon-btn" aria-label="Remove {ex.name} from today" onclick={() => removeExercise(id)}>
                      <Icon name="minus" />
                    </button>
                  {/if}
                  {#if !slot.plan.optional && !slot.later && !slot.plan.added}
                    <button class="hr-icon-btn muted" aria-label="Do {ex.name} later" onclick={() => later(id)}>
                      <Icon name="later" />
                    </button>
                  {/if}
                  {#if !slot.doneAs && !slot.plan.added}
                    <button class="hr-icon-btn" aria-label="Swap {ex.name}" onclick={() => openSwap(id)}>
                      <Icon name="swap" />
                    </button>
                  {/if}
                </span>
              {/if}
            </div>
          {/each}
        </div>
      </section>
      {/if}
    {/each}
    {#if travel}
      <p class="meta hint">One set of each, then start the next round. Tap any movement to log it. Switch Travel off to get your gym workout back; nothing logged is lost.</p>
    {:else if ids.length}
      <p class="meta hint">Tap any exercise to log it, in any order. Later moves one to the bottom. Swap picks another for the same muscle. Optional work never counts as missed.</p>
    {:else}
      <p class="body muted hint">Nothing planned today.</p>
    {/if}
  {/if}
</div>

{#snippet ticks(status, name, mark)}
  {#if status === 'done'}
    <button class="chip-btn" aria-label="{name} done, tap to undo" onclick={() => mark('done')}>
      <span class="hr-chip hr-chip--done"><Icon name="check" />Done</span>
    </button>
  {:else if status === 'skipped'}
    <button class="chip-btn" aria-label="{name} skipped, tap to undo" onclick={() => mark('skipped')}>
      <span class="hr-chip"><Icon name="skip" />Skipped</span>
    </button>
  {:else}
    <span class="hr-exrow__actions">
      <button class="hr-icon-btn muted" aria-label="Skip {name}" onclick={() => mark('skipped')}><Icon name="skip" /></button>
      <button class="hr-icon-btn" aria-label="Mark {name} done" onclick={() => mark('done')}><Icon name="check" /></button>
    </span>
  {/if}
{/snippet}

<div class="app__bar">
  {#if hero}
    <button class="hr-btn hr-btn--primary hr-btn--compact" onclick={heroAction}>
      {#if hero.icon}<Icon name={hero.icon} />{/if}{hero.label}
    </button>
    {#if hero.slot && begun}
      <button class="hr-btn hr-btn--secondary hr-btn--compact" onclick={askFinish}><Icon name="check" />Finish workout</button>
    {/if}
  {:else if day.finished}
    <div class="finish-line">
      <span class="hr-chip hr-chip--done"><Icon name="check" />Done</span>
      <span class="small muted" role="status">{finishText || 'Workout finished'}</span>
      {#if workoutTime}<span class="small muted hr-num workout-time">Workout time {workoutTime}</span>{/if}
    </div>
  {/if}
</div>
<Nav current="today" />

{#if ui.menu}<TodayMenu />{/if}

{#if confirm}
  <Sheet label="Finish workout" onclose={() => (confirm = null)}>
    <div class="stack-tight">
      <span class="hr-eyebrow">Finish workout</span>
      <h2 class="hr-sheet__title">{confirm.title}</h2>
    </div>
    <p class="body hint">{confirm.question}</p>
    {#if confirm.keeps}<p class="meta hint">{confirm.keeps}</p>{/if}
    <div class="sheet-actions">
      <button class="hr-btn hr-btn--secondary" onclick={() => (confirm = null)}>Cancel</button>
      <button class="hr-btn hr-btn--primary" onclick={finishWorkout}><Icon name="check" />Finish</button>
    </div>
  </Sheet>
{/if}
