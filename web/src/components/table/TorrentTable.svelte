<script lang="ts">
  import { untrack } from 'svelte'
  import TorrentRow, { type RowLayout } from './TorrentRow.svelte'
  import { onScreenRange, revealScrollTop, rangeBetween } from '$lib/listNav'
  import { view, type ColumnKey } from '$lib/stores/view.svelte'
  import { selection } from '$lib/stores/selection.svelte'
  import type { TorrentRow as TRow } from '$lib/stores/torrents.svelte'

  let {
    rows,
    emptyText = '// no torrents',
    onClear,
  }: { rows: TRow[]; emptyText?: string; onClear?: () => void } = $props()

  // The layout follows the table's own width (not the viewport), so a narrow
  // window with the sidebar open never squeezes the name column to nothing.
  //   wide:    select · name · progress · rate · size · ratio · eta · added
  //   mid:     drops eta and added
  //   compact: select · two-line cell (name / progress · rate · size)
  let tableW = $state(1200)
  const layout = $derived<RowLayout>(tableW < 690 ? 'compact' : tableW < 960 ? 'mid' : 'wide')
  const COLS = $derived(
    layout === 'compact'
      ? '26px minmax(0,1fr)'
      : layout === 'mid'
        ? '26px minmax(0,1fr) 150px 86px 58px 50px'
        : '26px minmax(0,1fr) 150px 86px 58px 50px 50px 70px',
  )
  const compact = $derived(layout === 'compact')
  // one height shared by the rows and the virtualizer's math
  const ROW_H = $derived(compact ? 58 : 46)
  const OVERSCAN = 6

  let scrollTop = $state(0)
  let viewportH = $state(600)
  let viewport: HTMLDivElement

  const total = $derived(rows.length)
  const totalH = $derived(total * ROW_H)

  const start = $derived(Math.max(0, Math.floor(scrollTop / ROW_H) - OVERSCAN))
  const end = $derived(Math.min(total, Math.ceil((scrollTop + viewportH) / ROW_H) + OVERSCAN))
  const slice = $derived(rows.slice(start, end))
  const padTop = $derived(start * ROW_H)
  const padBottom = $derived(Math.max(0, totalH - end * ROW_H))

  // which rows are on screen, so row shortcuts never act on a row out of view
  $effect(() => {
    view.onScreen = onScreenRange(scrollTop, viewportH, ROW_H)
  })
  // scroll the cursor row into view when it moves (or on request), from its
  // index, so a row outside the rendered slice is reached too. Rows re-sorting
  // under a parked cursor do not scroll the list.
  $effect(() => {
    const h = view.cursor
    view.revealSeq
    if (!h || !viewport) return
    untrack(() => {
      const idx = rows.findIndex((r) => r.hash === h)
      if (idx < 0) return
      const top = revealScrollTop(idx, viewport.scrollTop, viewportH, ROW_H, 10)
      if (top === null) return
      viewport.scrollTop = top
      scrollTop = viewport.scrollTop // now, not at the next scroll event: a key pressed right after sees the row on screen
    })
  })

  // checkbox: a click toggles one row; a shift-click sets every row from the
  // last one toggled to this one, in the order shown, to this row's new state
  function check(hash: string, shift: boolean) {
    const anchor = selection.anchor
    const range = shift && anchor ? rangeBetween(rows.map((r) => r.hash), anchor, hash) : null
    if (range) {
      const on = !selection.has(hash)
      for (const h of range) selection.set(h, on)
      selection.anchor = hash
    } else selection.toggle(hash)
    view.cursor = hash
  }

  const allSelected = $derived(rows.length > 0 && rows.every((t) => selection.has(t.hash)))
  // mixed only when some VISIBLE row is selected (selected rows hidden by the
  // filters don't make the visible set "partly selected")
  const someSelected = $derived(!allSelected && selection.size > 0 && rows.some((t) => selection.has(t.hash)))
  function toggleAll() {
    const on = !allSelected
    for (const t of rows) selection.set(t.hash, on)
  }

  const headers: { key: ColumnKey; label: string; right?: boolean }[] = [
    { key: 'name', label: 'NAME' },
    { key: 'done', label: 'PROGRESS' },
    { key: 'rate', label: 'RATE', right: true },
    { key: 'size', label: 'SIZE', right: true },
    { key: 'ratio', label: 'RATIO', right: true },
    { key: 'eta', label: 'ETA', right: true },
    { key: 'added', label: 'ADDED', right: true },
  ]
</script>

<div class="flex h-full flex-col" bind:clientWidth={tableW}>
  <div
    class="grid shrink-0 items-center border-b border-line px-[18px] py-[9px] text-[10.5px] uppercase tracking-[0.13em] text-dim"
    style="grid-template-columns:{COLS}; gap:{compact ? 10 : 13}px"
  >
    <div
      class="selcell"
      onclick={toggleAll}
      onkeydown={(e) => (e.key === ' ' || e.key === 'Enter') && (e.preventDefault(), toggleAll())}
      role="checkbox"
      aria-checked={allSelected ? 'true' : someSelected ? 'mixed' : 'false'}
      aria-label="select all shown torrents"
      tabindex="0"
    >
      <span class="chk" class:on={allSelected} class:part={someSelected} aria-hidden="true">{someSelected ? '–' : '✓'}</span>
    </div>
    {#if compact}
      <!-- phone: the sortable columns as one row of sort keys over the two-line cell -->
      <div class="flex min-w-0 items-center gap-3 overflow-x-auto">
        {#each headers.filter((h) => h.key === view.sortKey || (h.key !== 'ratio' && h.key !== 'eta' && h.key !== 'added')) as h (h.key)}
          <button
            class="sortable flex shrink-0 items-center gap-[5px] {view.sortKey === h.key ? 'act text-acc' : 'hover:text-dim2'}"
            onclick={() => view.toggleSort(h.key)}
          >
            {h.label}
            {#if view.sortKey === h.key}<span class="sarrow">{view.sortDir === 1 ? '▲' : '▼'}</span>{/if}
          </button>
        {/each}
      </div>
    {:else}
    {#each headers.filter((h) => layout === 'wide' || (h.key !== 'eta' && h.key !== 'added')) as h (h.key)}
      <button
        class="sortable flex items-center gap-[5px] {h.right ? 'justify-end' : ''} {view.sortKey === h.key ? 'act text-acc' : 'hover:text-dim2'}"
        onclick={() => view.toggleSort(h.key)}
      >
        {h.label}
        <span class="sarrow">{view.sortKey === h.key ? (view.sortDir === 1 ? '▲' : '▼') : '▲▼'}</span>
      </button>
    {/each}
    {/if}
  </div>

  <div
    bind:this={viewport}
    bind:clientHeight={viewportH}
    onscroll={() => (scrollTop = viewport.scrollTop)}
    data-list
    class="min-h-0 flex-1 overflow-auto"
  >
    {#if total === 0}
      <div class="flex h-40 flex-col items-center justify-center gap-3 text-sm text-dim">
        <span>{emptyText}</span>
        {#if onClear}<button class="tbtn" onclick={onClear}>CLEAR FILTERS</button>{/if}
      </div>
    {:else}
      <div style="height:{padTop}px"></div>
      {#each slice as t (t.hash)}
        <TorrentRow {t} cols={COLS} {layout} height={ROW_H} onCheck={check} />
      {/each}
      <div style="height:{padBottom}px"></div>
      <!-- room for the last row to scroll clear of the floating ? hint -->
      <div class="h-10" aria-hidden="true"></div>
    {/if}
  </div>
</div>
