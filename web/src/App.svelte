<script lang="ts">
  import { onMount } from 'svelte'
  import { ModeWatcher, toggleMode } from 'mode-watcher'
  import { Toaster } from 'svelte-sonner'
  import { torrents } from '$lib/stores/torrents.svelte'
  import { globals } from '$lib/stores/globals.svelte'
  import { view, matches, matchesExcept, isActive, compare, type StatusFilter } from '$lib/stores/view.svelte'
  import { isTrackerError } from '$lib/trackers'
  import { lifecycle } from '$lib/stores/lifecycle.svelte'
  import type { Connection, RtHealth } from '$lib/stores/globals.svelte'
  import { selection } from '$lib/stores/selection.svelte'
  import { detail } from '$lib/stores/detail.svelte'
  import { removeDialog } from '$lib/stores/removeDialog.svelte'
  import { config } from '$lib/stores/config.svelte'
  import { drawerSidebar } from '$lib/stores/media.svelte'
  import { focusTrap } from '$lib/focusTrap'
  import { connectSSE } from '$lib/api/sse'
  import { quietApi, bulk } from '$lib/api/client'
  import { short, trackerHost } from '$lib/format'
  import SpeedGraph from './components/SpeedGraph.svelte'
  import TorrentTable from './components/table/TorrentTable.svelte'
  import DetailModal from './components/detail/DetailModal.svelte'
  import RemoveDialog from './components/ui/RemoveDialog.svelte'
  import AddTorrentDialog from './components/toolbar/AddTorrentDialog.svelte'
  import ThrottleDialog from './components/toolbar/ThrottleDialog.svelte'
  import HelpDialog from './components/ui/HelpDialog.svelte'
  import Brand from './components/ui/Brand.svelte'
  import InsightView from './components/insight/InsightView.svelte'

  let addOpen = $state(false)
  let throttleOpen = $state(false)
  let helpOpen = $state(false)
  let searchActive = $state(false)
  let searchEl = $state<HTMLInputElement>()
  // phone: the sidebar's filters open as a drawer
  let filtersOpen = $state(false)
  $effect(() => {
    if (!drawerSidebar.current) filtersOpen = false
  })
  const activeFilters = $derived((view.status !== 'all' ? 1 : 0) + (view.label !== null ? 1 : 0) + (view.tracker !== null ? 1 : 0))
  // the open drawer is modal: focus moves in, Tab stays in, focus returns on close
  const drawerTrap = (node: HTMLElement) => focusTrap(node).destroy
  function resetFilters() {
    view.status = 'all'
    view.label = null
    view.tracker = null
  }
  function clearFilters() {
    resetFilters()
    view.search = ''
  }

  // act on the current selection, or — when nothing is selected — the cursor row,
  // but only while that row is on screen. A row a filter hid gets nothing; a row
  // scrolled out of view is scrolled back instead, so a shortcut never acts on a
  // torrent you can't see (press again to act).
  const cursorRow = (): string | null => {
    if (view.mode !== 'list' || !view.cursor) return null
    const i = visible.findIndex((t) => t.hash === view.cursor)
    if (i < 0) return null
    const [first, last] = view.onScreen
    if (i < first || i > last) {
      view.revealSeq++
      return null
    }
    return view.cursor
  }
  const targets = (): string[] => {
    if (selection.size) return selection.list()
    const c = cursorRow()
    return c ? [c] : []
  }
  const startSel = () => bulk(targets(), quietApi.start, 'Started', 'start')
  const stopSel = () => bulk(targets(), quietApi.stop, 'Stopped', 'stop')
  // Remove routes through the shared confirm dialog (warns + optional on-disk
  // delete); selection is cleared only once the removal is confirmed and runs.
  const openRemove = () => {
    const rows = targets()
      .map((h) => torrents.map.get(h))
      .filter((t): t is NonNullable<typeof t> => !!t)
      .map((t) => ({ hash: t.hash, name: t.name }))
    removeDialog.request(rows, () => selection.clear())
  }

  let rtVersion = $state('')

  // Sidebar speed sparkline: a live ~2-minute window fed by the SSE poll (globals.speed),
  // so it stays snappy/reactive — start/end track the buffer's span.
  const speedStart = $derived(globals.speed[0]?.t ?? 0)
  const speedEnd = $derived(globals.speed.at(-1)?.t ?? 0)

  onMount(() => {
    const stopLifecycle = lifecycle.init() // before connectSSE: the driver subscribes to its signals
    const close = connectSSE()
    // Instance name first (fast, rtorrent-independent) so the brand/title never
    // wait on — or get stuck behind — a slow/unreachable daemon.
    fetch('/api/config')
      .then((r) => r.json())
      .then((j) => {
        config.name = j?.data?.name ?? ''
        config.deleteWithData = j?.data?.deleteWithData === true
        config.browse = j?.data?.browse === true
        config.configState = 'loaded' // LAST: a throw above must not leave a half-populated "loaded" state
      })
      .catch(() => (config.configState = 'failed'))
    fetch('/api/version')
      .then((r) => r.json())
      .then((j) => (rtVersion = j?.data?.rtorrent ? `rtorrent ${j.data.rtorrent} · api ${j.data.api}` : ''))
      .catch(() => {})
    return () => {
      close()
      stopLifecycle()
    }
  })

  // Live up/down speed in the browser tab title (Flood-style). A configured
  // instance name leads the title ("TV · TorUI"); unset keeps "TorUI · rtorrent".
  $effect(() => {
    const d = globals.downRate
    const u = globals.upRate
    const live = globals.connection === 'live'
    const name = config.name
    // Show only the non-zero side(s) — a pure seed shows just ↑, idle shows neither.
    const parts: string[] = []
    if (d > 0) parts.push(`↓ ${short(d)}B/s`)
    if (u > 0) parts.push(`↑ ${short(u)}B/s`)
    const next =
      live && parts.length
        ? name
          ? `${parts.join(' ')} · ${name}`
          : `${parts.join(' ')} · TorUI`
        : name
          ? `${name} · TorUI`
          : 'TorUI · rtorrent'
    // dedup: don't touch the DOM title when nothing changed (belt-and-braces
    // against any future event storm re-running this effect per message)
    if (document.title !== next) document.title = next
  })

  const all = $derived([...torrents.map.values()])
  // filtered (for counts) and sorted (for the list) separately, so the footer's
  // "N shown" never pays for a sort, e.g. in INSIGHT where no list renders
  const filtered = $derived(all.filter((t) => matches(t, view)))
  const visible = $derived.by(() => {
    const arr = filtered.slice()
    arr.sort((a, b) => compare(a, b, view.sortKey, view.sortDir))
    return arr
  })
  // selected torrents the current filters hide: bulk actions still apply to them,
  // so the bulk bar says how many
  const hiddenSelected = $derived.by(() => {
    if (selection.size === 0) return 0
    const shown = new Set(visible.map((t) => t.hash))
    let n = 0
    for (const h of selection.hashes) if (!shown.has(h)) n++
    return n
  })

  // ── faceted sidebar counts ───────────────────────────────────────────────
  // Each facet's counts are computed over the set matching every OTHER active
  // filter (status excludes status, etc.), so filtering by tracker narrows the
  // status counts and vice-versa. Option lists still come from the full set so a
  // value never disappears (count just goes to 0).
  const statusBase = $derived(all.filter((t) => matchesExcept(t, view, 'status')))
  const labelBase = $derived(all.filter((t) => matchesExcept(t, view, 'label')))
  const trackerBase = $derived(all.filter((t) => matchesExcept(t, view, 'tracker')))

  const counts = $derived.by(() => {
    const c = { all: statusBase.length, active: 0, downloading: 0, seeding: 0, hashing: 0, stopped: 0, error: 0, trackerError: 0 }
    for (const t of statusBase) {
      if (isActive(t)) c.active++
      if (isTrackerError(t)) c.trackerError++
      if (t.status === 'downloading') c.downloading++
      else if (t.status === 'seeding') c.seeding++
      else if (t.status === 'hashing') c.hashing++
      else if (t.status === 'stopped' || t.status === 'paused') c.stopped++
      else if (t.status === 'error') c.error++
    }
    return c
  })

  // daemon-wide footer counts: the whole set, whatever the filters show
  const totals = $derived.by(() => {
    let seeding = 0,
      downloading = 0
    for (const t of all) {
      if (t.status === 'seeding') seeding++
      else if (t.status === 'downloading') downloading++
    }
    return { seeding, downloading }
  })
  // what an empty list means: filtered out, rtorrent down before any data came
  // in, still connecting, or truly none
  const emptyText = $derived(
    all.length > 0
      ? '// no torrents match the filters'
      : globals.rtHealth === 'down'
        ? '// rtorrent is unreachable · waiting for the first snapshot'
        : globals.connection === 'live'
          ? '// no torrents'
          : '// connecting…',
  )

  const labels = $derived.by(() => {
    const present = [...new Set(all.map((t) => t.label).filter(Boolean))].sort((a, b) => a.localeCompare(b))
    const m = new Map<string, number>()
    for (const t of labelBase) if (t.label) m.set(t.label, (m.get(t.label) ?? 0) + 1)
    return present.map((name) => [name, m.get(name) ?? 0] as [string, number])
  })

  const trackers = $derived.by(() => {
    const present = [...new Set(all.map((t) => trackerHost(t.tracker)).filter(Boolean))].sort((a, b) => a.localeCompare(b))
    const m = new Map<string, number>()
    for (const t of trackerBase) {
      const h = trackerHost(t.tracker)
      if (h) m.set(h, (m.get(h) ?? 0) + 1)
    }
    return present.map((host) => [host, m.get(host) ?? 0] as [string, number])
  })

  // TRACKER ERR needs per-tracker messages (rtorrent >= 0.16.29); without them the
  // entry is hidden, and a persisted selection falls back to ALL once the daemon
  // is confirmed to lack them (not while that is still unknown at startup).
  $effect(() => {
    if (globals.trackerMessages === false && view.status === 'trackerError') view.status = 'all'
  })

  const statusFilters: { key: StatusFilter; label: string; mark: string; count: () => number; hidden?: () => boolean }[] = [
    { key: 'all', label: 'ALL', mark: '✦', count: () => counts.all },
    { key: 'active', label: 'ACTIVE', mark: '⇅', count: () => counts.active },
    { key: 'downloading', label: 'DOWNLOADING', mark: '▶', count: () => counts.downloading },
    { key: 'seeding', label: 'SEEDING', mark: '↑', count: () => counts.seeding },
    { key: 'hashing', label: 'CHECKING', mark: '⟳', count: () => counts.hashing },
    { key: 'stopped', label: 'STOPPED', mark: '■', count: () => counts.stopped },
    { key: 'error', label: 'ERROR', mark: '!', count: () => counts.error },
    {
      key: 'trackerError',
      label: 'TRACKER ERR',
      mark: '⚠',
      count: () => counts.trackerError,
      hidden: () => globals.trackerMessages !== true && view.status !== 'trackerError',
    },
  ]

  // Transport axis — exhaustive over Connection (adding a member = compile error).
  const DOT: Record<Connection, string> = {
    live: 'bg-status-seed',
    connecting: 'bg-status-check',
    reconnecting: 'bg-status-check',
    idle: 'bg-dim',
    offline: 'bg-status-error',
  }
  // Health axis — consulted ONLY when transport is 'live'. Degraded reuses amber
  // (page alive, upstream unreachable); kept distinct from transport-offline RED.
  const LIVE_DOT: Record<RtHealth, string> = {
    up: 'bg-status-seed',
    down: 'bg-status-check',
    stale: 'bg-status-check',
    unknown: 'bg-status-check',
  }
  const conn = $derived(globals.connection)
  const health = $derived(globals.rtHealth)
  // Transport strictly wins unless genuinely live; only then does health decide.
  const connDot = $derived(conn === 'live' ? LIVE_DOT[health] : DOT[conn])
  const connLabel = $derived(
    conn !== 'live'
      ? conn
      : health === 'up'
        ? 'live'
        : health === 'down'
          ? 'rtorrent down'
          : health === 'stale'
            ? 'rtorrent stale'
            : 'connecting',
  )

  // Banner over the list while what it shows may be out of date: no stream,
  // rtorrent down, or no fresh data. It shows once that has lasted 3 s without
  // a healthy moment in between, so a reconnect blip or a tab coming back to
  // the foreground never flashes it, and a stream that keeps opening and
  // closing without data still gets it.
  // healthy needs data: the stream reads 'live' as soon as it opens, before a
  // snapshot (health 'unknown'), and a stream that opens and dies keeps doing that
  const healthy = $derived(conn === 'idle' || (conn === 'live' && health === 'up'))
  let bannerOn = $state(false)
  $effect(() => {
    if (healthy) {
      bannerOn = false
      return
    }
    const id = setTimeout(() => (bannerOn = true), 3000)
    return () => clearTimeout(id)
  })
  const banner = $derived(
    !bannerOn
      ? null
      : health === 'down'
        ? 'rtorrent is not responding'
        : conn !== 'live'
          ? 'no connection to TorUI · reconnecting'
          : health === 'unknown'
            ? 'waiting for data from TorUI'
            : 'no update from rtorrent for a while',
  )

  // ── global keyboard ─────────────────────────────────────────────────────────
  function selectAllVisible() {
    const allSel = visible.length > 0 && visible.every((t) => selection.has(t.hash))
    if (allSel) selection.clear()
    else selection.replace(visible.map((t) => t.hash))
  }

  function onKey(e: KeyboardEvent) {
    // Let the browser/OS own every modifier combo (Cmd/Ctrl+R reload, Cmd+L, Ctrl+F,
    // Cmd+A, …). All of the app's shortcuts are unmodified keys, so a held
    // meta/ctrl/alt means "not ours".
    if (e.metaKey || e.ctrlKey || e.altKey) return
    const tag = ((e.target as HTMLElement)?.tagName || '').toUpperCase()
    const typing = tag === 'INPUT' || tag === 'TEXTAREA' || tag === 'SELECT'

    const dialogOpen = removeDialog.open || helpOpen || addOpen || throttleOpen || !!detail.activeHash
    if (e.key === 'Escape') {
      // in a dialog, Escape closes it (focus returns to its opener); blurring the
      // field instead would drop focus to <body>, outside the dialog's Tab trap
      if (typing && !dialogOpen) return (e.target as HTMLElement).blur()
      // remove dialog is top-most once open — one Escape closes only it
      if (removeDialog.open) return removeDialog.cancel()
      if (helpOpen) return (helpOpen = false)
      if (addOpen) return (addOpen = false)
      if (throttleOpen) return (throttleOpen = false)
      if (detail.activeHash) return detail.close()
      if (filtersOpen) return (filtersOpen = false)
      if (selection.size) return selection.clear()
      return
    }
    if (typing || addOpen || throttleOpen || removeDialog.open) return
    // Enter / Space activate the focused control (button, link, filter, row);
    // only with nothing interactive focused do they drive the list cursor
    if ((e.key === 'Enter' || e.key === ' ') && (e.target as HTMLElement)?.closest?.('button, a, [role="button"], [role="checkbox"], summary'))
      return
    // when the detail modal is open, swallow nav and help (Escape handled above);
    // the filters drawer is modal on its own
    if (detail.activeHash || filtersOpen) return
    if (e.key === '?') {
      e.preventDefault()
      helpOpen = !helpOpen
      return
    }
    if (helpOpen) return
    // row navigation and row actions only exist in the list
    if (view.mode !== 'list' && e.key !== 'a' && e.key !== 'v') return

    const rows = visible
    const idx = rows.findIndex((r) => r.hash === view.cursor)
    const move = (i: number) => {
      const c = Math.max(0, Math.min(rows.length - 1, i))
      if (rows[c]) view.moveCursor(rows[c].hash)
    }
    switch (e.key) {
      case '/':
        e.preventDefault()
        searchEl?.focus()
        break
      case 'j':
      case 'ArrowDown':
        e.preventDefault()
        move(idx < 0 ? 0 : idx + 1)
        break
      case 'k':
      case 'ArrowUp':
        e.preventDefault()
        move(idx < 0 ? 0 : idx - 1)
        break
      case 'x':
      case ' ':
        e.preventDefault()
        if (cursorRow()) selection.toggle(view.cursor!)
        break
      case 'o':
      case 'Enter':
        e.preventDefault()
        if (cursorRow()) detail.open(view.cursor!)
        break
      case 'a':
        e.preventDefault()
        addOpen = true
        break
      case 'v':
        e.preventDefault()
        view.cycleMode()
        break
      case '*':
        e.preventDefault()
        selectAllVisible()
        break
      case 'p':
        e.preventDefault()
        stopSel()
        break
      case 'r':
        e.preventDefault()
        startSel()
        break
      case 'Backspace':
      case 'Delete':
        e.preventDefault()
        openRemove()
        break
    }
  }

  const modalTorrent = $derived(detail.activeHash ? torrents.map.get(detail.activeHash) : undefined)
  const hintVisible = $derived(!addOpen && !throttleOpen && !helpOpen && !detail.activeHash && !removeDialog.open)
</script>

<svelte:window onkeydown={onKey} />
<ModeWatcher defaultMode="dark" />

<div class="flex h-svh flex-col">
  <div class="flex min-h-0 flex-1">
    <!-- ───────── sidebar (full-height left rail; list only) ───────── -->
    {#if view.mode !== 'insight'}
      {#if filtersOpen}
        <div class="drawer-bd" onclick={() => (filtersOpen = false)} role="presentation"></div>
      {/if}
      <aside {@attach filtersOpen ? drawerTrap : null} class="sidebar hidden w-[300px] shrink-0 flex-col gap-5 overflow-y-auto border-r border-line px-4 pb-[18px] lg:flex" class:drawer={filtersOpen} aria-label="filters">
        <!-- brand sits in a 54px-tall slot matching the header height, so it doesn't
             shift vertically when switching list ↔ insight (where it lives in the
             header). -mx-4 lets the divider span the full sidebar width. -->
        <div class="-mx-4 flex h-[54px] shrink-0 items-center gap-2 border-b border-line px-4">
          <Brand class="min-w-0 flex-1" />
          {#if activeFilters}<button class="tbtn" onclick={resetFilters}>RESET</button>{/if}
          {#if filtersOpen}
            <button class="modal-x" onclick={() => (filtersOpen = false)} aria-label="close filters">✕</button>
          {/if}
        </div>

        <div class="cap-box px-[13px] pb-[11px] pt-[13px]">
          <div class="cap">transfer</div>
          <div class="flex gap-2.5">
            <div class="rate-box flex-1">
              <span class="text-[15px] leading-none">↓</span>
              <span class="glow-acc text-[18px] font-semibold tracking-[-0.01em]">{short(globals.downRate)}<small>B/s</small></span>
            </div>
            <div class="rate-box up flex-1">
              <span class="text-[15px] leading-none">↑</span>
              <span class="glow-acc2 text-[18px] font-semibold tracking-[-0.01em]">{short(globals.upRate)}<small>B/s</small></span>
            </div>
          </div>
          <div class="mt-[11px]"><SpeedGraph points={globals.speed} start={speedStart} end={speedEnd} /></div>
          <div class="mt-2 text-[10.5px] tracking-[0.04em] text-dim">Σ ↓{short(globals.downTotal)} &nbsp; ↑{short(globals.upTotal)}</div>
        </div>

        <div class="flex flex-col gap-px">
          <div class="mb-[7px] text-[10px] uppercase tracking-[0.16em] text-dim">// status</div>
          {#each statusFilters.filter((f) => !f.hidden?.()) as f (f.key)}
            <button type="button" class="frow" class:on={view.status === f.key} aria-pressed={view.status === f.key} onclick={() => (view.status = f.key)}>
              <span class="mk">{f.mark}</span>{f.label}<span class="ct">{f.count()}</span>
            </button>
          {/each}
        </div>

        {#if labels.length}
          <div class="flex flex-col gap-px">
            <div class="mb-[7px] text-[10px] uppercase tracking-[0.16em] text-dim">// labels</div>
            <button type="button" class="frow" class:on={view.label === null} aria-pressed={view.label === null} onclick={() => (view.label = null)}>
              <span class="mk">·</span>all<span class="ct">{labelBase.length}</span>
            </button>
            {#each labels as [name, count] (name)}
              <button type="button" class="frow" class:on={view.label === name} aria-pressed={view.label === name} onclick={() => (view.label = name)}>
                <span class="mk">·</span>{name}<span class="ct">{count}</span>
              </button>
            {/each}
          </div>
        {/if}

        {#if trackers.length}
          <div class="flex flex-col gap-px">
            <div class="mb-[7px] text-[10px] uppercase tracking-[0.16em] text-dim">// tracker</div>
            <button type="button" class="frow" class:on={view.tracker === null} aria-pressed={view.tracker === null} onclick={() => (view.tracker = null)}>
              <span class="mk">·</span>all<span class="ct">{trackerBase.length}</span>
            </button>
            {#each trackers as [host, count] (host)}
              <button type="button" class="frow" class:on={view.tracker === host} aria-pressed={view.tracker === host} onclick={() => (view.tracker = host)}>
                <span class="mk">·</span>{host}<span class="ct">{count}</span>
              </button>
            {/each}
          </div>
        {/if}
      </aside>
    {/if}

    <!-- ───────── main column (top bar lives here; inset for list, full-width for insight) ───────── -->
    <main class="flex min-w-0 flex-1 flex-col overflow-x-clip">
      <header class="flex shrink-0 flex-wrap items-center gap-x-[14px] gap-y-2 border-b border-line px-4 py-2 md:h-[54px] md:flex-nowrap md:py-0">
        {#if view.mode === 'insight'}
          <!-- insight has no torrent list to filter; show the brand where search would be
               (the sidebar — and its brand — is hidden in this mode) -->
          <Brand class="min-w-0 flex-1" />
        {:else}
          <!-- click anywhere in the box focuses the input (mouse convenience; the input itself is tabbable) -->
          <!-- svelte-ignore a11y_click_events_have_key_events, a11y_no_noninteractive_element_interactions -->
          <div
            class="searchbar order-last flex h-9 min-w-0 flex-1 basis-full cursor-text items-center gap-2 md:order-none md:basis-auto rounded-md border border-line px-[13px] {searchActive || view.search ? 'active' : ''}"
            style="background:color-mix(in srgb, var(--primary) 3%, transparent)"
            onclick={() => searchEl?.focus()}
            role="search"
          >
            <span class="text-[12.5px] text-dim">~/torrents</span>
            <span class="text-primary">$</span>
            <span class="text-acc2">grep</span>
            <!-- decorative prompt caret: only while the field is empty and idle (right after the prompt); the
                 native caret shows the real insertion point once focused -->
            {#if !view.search && !searchActive}<span class="caret" aria-hidden="true">▋</span>{/if}
            <input
              bind:this={searchEl}
              bind:value={view.search}
              onfocus={() => (searchActive = true)}
              onblur={() => (searchActive = false)}
              class="min-w-[40px] flex-1 border-0 bg-transparent text-[13px] text-foreground outline-none"
              style="caret-color:var(--primary)"
              spellcheck="false"
              aria-label="filter torrents by name, hash or tracker message"
            />
            {#if view.search}
              <span class="whitespace-nowrap text-[11.5px] text-dim">{visible.length} match{visible.length === 1 ? '' : 'es'}</span>
              <button class="modal-x" style="width:22px;height:22px;font-size:11px" onclick={(e) => { e.stopPropagation(); view.search = ''; searchEl?.focus() }} aria-label="clear search">✕</button>
            {/if}
          </div>
        {/if}

        <div class="flex shrink-0 gap-2 max-lg:ml-auto">
          {#if view.mode === 'list' && drawerSidebar.current}
            <button class="tbtn {activeFilters ? 'solid' : ''}" onclick={() => (filtersOpen = true)} aria-label="filters{activeFilters ? ` (${activeFilters} active)` : ''}"><span>⚲</span>{#if activeFilters}<b>{activeFilters}</b>{/if}</button>
          {/if}
          <button class="tbtn {view.mode === 'list' ? 'solid' : ''}" onclick={() => (view.mode = 'list')}><span>≡</span><span class="max-sm:sr-only"> LIST</span></button>
          <button class="tbtn {view.mode === 'insight' ? 'solid' : ''}" onclick={() => (view.mode = 'insight')}><span>▤</span><span class="max-sm:sr-only"> INSIGHT</span></button>
          <button class="tbtn acc" onclick={() => (addOpen = true)}><span>+</span><span class="max-sm:sr-only"> ADD</span></button>
          <button class="tbtn" onclick={() => (throttleOpen = true)} title="rate limits"><span>⇅</span></button>
          <button class="tbtn" onclick={toggleMode} title="theme">
            <span class="hidden dark:inline">☀</span><span class="inline dark:hidden">☾</span>
          </button>
        </div>
      </header>

      {#if banner}
        <div class="conn-banner" role="status">
          <span aria-hidden="true">!</span> {banner}{#if all.length}<span class="text-dim"> · the list shows the last known state</span>{/if}
        </div>
      {/if}

      {#if selection.size > 0 && view.mode !== 'insight'}
        <div class="bulkbar">
          <span class="bulk-count"><b>{selection.size}</b> selected{#if hiddenSelected}<span class="bulk-hidden"> · {hiddenSelected} hidden by filters</span>{/if}</span>
          <button type="button" class="bulk-clear" onclick={() => selection.clear()}>✕ clear</button>
          <div class="bulk-actions">
            <button class="bbtn" onclick={startSel}>▶ START</button>
            <button class="bbtn" onclick={stopSel}>■ STOP</button>
            <button class="bbtn danger" onclick={openRemove}>✕ REMOVE</button>
          </div>
        </div>
      {/if}

      <!-- content fills the space below the header; gives the views a definite
           height so TorrentTable's h-full / InsightView flex:1 resolve correctly -->
      <div class="flex min-h-0 flex-1 flex-col">
        {#if view.mode === 'list'}
          <TorrentTable rows={visible} {emptyText} onClear={all.length > 0 ? clearFilters : undefined} />
        {:else}
          <InsightView />
        {/if}
      </div>
    </main>
  </div>

  <!-- ───────── status line ───────── -->
  <footer class="flex h-7 shrink-0 items-center justify-between gap-3 border-t border-line px-4 text-[11px] text-dim">
    <span class="flex min-w-0 items-center gap-2 truncate">
      <span class="inline-block size-1.5 rounded-full {connDot}" style="box-shadow:0 0 6px currentColor"></span>
      {connLabel} · {globals.torrentCount} torrents{#if filtered.length !== all.length}&nbsp;({filtered.length} shown){/if} · {totals.seeding} seeding · {totals.downloading} downloading
    </span>
    <span class="shrink-0 max-md:hidden">{rtVersion}</span>
  </footer>
</div>

{#if hintVisible}
  <button class="kbd-hint" type="button" title="keyboard shortcuts" aria-label="keyboard shortcuts" onclick={() => (helpOpen = true)}><span class="kbd">?</span></button>
{/if}

<Toaster theme="dark" position="bottom-right" />
<AddTorrentDialog bind:open={addOpen} />
<ThrottleDialog bind:open={throttleOpen} />
<HelpDialog bind:open={helpOpen} />
{#if modalTorrent}
  <DetailModal t={modalTorrent} />
{/if}
<!-- mounted LAST so the confirm dialog's backdrop stacks above the detail modal -->
<RemoveDialog />
