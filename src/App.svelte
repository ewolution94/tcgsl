<!--
  The shell: header, the list or one set, the footer, Settings. The list stays mounted while a set
  is open, so coming back lands at the same scroll position with every image still loaded.
-->
<script lang="ts">
  import { untrack } from 'svelte';
  import Footer from './components/Footer.svelte';
  import Header from './components/Header.svelte';
  import ListSkeleton from './components/ListSkeleton.svelte';
  import SetList from './components/SetList.svelte';
  import SetPage from './components/SetPage.svelte';
  import Settings from './components/Settings.svelte';
  import { loadIndex, regionOf, type Index } from './lib/data.ts';
  import { t } from './lib/i18n/index.svelte.ts';
  import { prefs, ui, type Region } from './lib/prefs.svelte.ts';
  import { onRouteChange, route } from './lib/router.svelte.ts';
  import { transition } from './lib/transition.ts';

  history.scrollRestoration = 'manual';

  let index = $state<Index | null>(null);
  let failed = $state(false);
  let query = $state('');
  let search = $state<HTMLInputElement>();

  // The English or the Japanese list (the switch at the top). A link to a set says which: a
  // Japanese id ends in _ja. Each list is loaded once per visit; switching back is instant.
  $effect.pre(() => {
    const id = route.set;
    if (id) untrack(() => regionOf(id) !== prefs.region && (prefs.region = regionOf(id)));
  });
  const loaded = new Map<Region, Index>();
  let ticket = 0;
  function start() {
    const region = prefs.region;
    const mine = ++ticket;
    failed = false;
    index = loaded.get(region) ?? null;
    if (index) return;
    loadIndex(region).then(
      (result) => {
        loaded.set(region, result);
        if (mine === ticket) index = result;
      },
      (error) => {
        console.error(error);
        if (mine === ticket) failed = true;
      },
    );
  }
  let shownRegion: Region | null = null;
  $effect(() => {
    const region = prefs.region;
    if (region === shownRegion) return;
    if (shownRegion) listScroll = 0;
    shownRegion = region;
    start();
  });

  const open = $derived(route.set ? index?.bySet.get(route.set) : undefined);

  // The splash screen (public/boot.js) fades once the first list is on the page, or has failed.
  $effect(() => {
    if (index || failed) dispatchEvent(new Event('splash:ready'));
  });

  // Every change of place runs as a view transition once the list is there (lib/transition.ts).
  onRouteChange((apply, from, to) => (index ? transition(apply, from, to) : apply()));

  // Leaving the list remembers where it was; coming back returns there.
  let listScroll = 0;
  let wasOpen = false;
  $effect.pre(() => {
    const isOpen = !!open;
    if (isOpen && !wasOpen) listScroll = scrollY;
    wasOpen = isOpen;
  });
  $effect(() => {
    if (open) {
      document.title = `${open.name} · TCGSL`;
      scrollTo(0, 0);
    } else {
      document.title = 'TCGSL · TCG Setlist';
      if (index) scrollTo(0, listScroll);
    }
  });

  // Another search is another list: it starts at the top, also when it was typed on a set's page.
  $effect.pre(() => {
    void query;
    listScroll = 0;
  });

  // An installed app stays open for days while the server's data is new every morning: coming back
  // to it after a few hours asks again, quietly.
  let loadedAt = Date.now();
  async function renew() {
    if (document.hidden || !index || Date.now() - loadedAt < 6 * 3_600_000) return;
    loadedAt = Date.now();
    const region = prefs.region;
    const fresh = await loadIndex(region).catch(() => null);
    if (!fresh || fresh.built === loaded.get(region)?.built) return;
    loaded.clear();
    loaded.set(region, fresh);
    if (region === prefs.region) index = fresh;
  }

  function keydown(event: KeyboardEvent) {
    // A card or Settings is open over the page: its keys are its own.
    if (ui.settings || document.querySelector('dialog[open]')) return;
    const typing = event.target instanceof HTMLElement && event.target.closest('input, textarea, [contenteditable]');
    if (event.key === ',' && (event.metaKey || event.ctrlKey || !typing)) {
      event.preventDefault();
      ui.settings = true;
    } else if (event.key === '/' && !typing) {
      event.preventDefault();
      search?.focus();
    }
  }
</script>

<svelte:window onkeydown={keydown} />
<svelte:document onvisibilitychange={renew} />

<Header bind:query bind:input={search} />

<main>
  {#if index}
    <div hidden={!!open}>
      <SetList {index} {query} />
    </div>
    {#if open}
      {#key open.id}
        <SetPage set={open} />
      {/key}
    {/if}
  {:else if failed}
    <div class="state">
      <p>{t('list.error')}</p>
      <button type="button" onclick={start}>{t('list.retry')}</button>
    </div>
  {:else}
    <ListSkeleton />
  {/if}
</main>

{#if index}<Footer {index} />{/if}

<Settings />

<style>
  main {
    min-height: calc(100dvh - var(--ewo-bar-h));
  }

  .state {
    display: grid;
    justify-items: center;
    gap: var(--ewo-space-4);
    padding: var(--ewo-space-8) var(--ewo-gutter);
    color: var(--ewo-fg-2);
  }

  .state button {
    height: 36px;
    padding: 0 16px;
    border: 1px solid var(--ewo-line-strong);
    border-radius: var(--ewo-r-pill);
    background: var(--ewo-bg-raised);
  }

  [hidden] {
    display: none !important;
  }
</style>
