<script lang="ts" module>
  export type RowLayout = 'wide' | 'mid' | 'compact'
</script>

<script lang="ts">
  import { untrack } from 'svelte'
  import type { TorrentRow } from '$lib/stores/torrents.svelte'
  import type { Status } from '$lib/types/torrent'
  import { selection } from '$lib/stores/selection.svelte'
  import { detail } from '$lib/stores/detail.svelte'
  import { view } from '$lib/stores/view.svelte'
  import { short, ratio, eta, relativeTime } from '$lib/format'
  import { trackerBadge, rowMessage, shortReason } from '$lib/trackers'

  // layout: wide (all columns), mid (no eta/added), compact (two lines per row:
  // name / progress · rate · size) — chosen by TorrentTable from its own width
  let {
    t,
    cols,
    layout = 'wide',
    height = 46,
    onCheck,
  }: { t: TorrentRow; cols: string; layout?: RowLayout; height?: number; onCheck: (hash: string, shift: boolean) => void } = $props()
  const compact = $derived(layout === 'compact')

  const SEG = 26

  const MARK: Record<Status, string> = {
    downloading: '▶',
    seeding: '↑',
    stopped: '■',
    paused: '⏸',
    hashing: '⟳',
    error: '!',
  }
  const SEGVAR: Record<Status, string> = {
    downloading: 'var(--status-download)',
    seeding: 'var(--status-seed)',
    stopped: 'var(--status-stopped)',
    paused: 'var(--status-stopped)',
    hashing: 'var(--status-check)',
    error: 'var(--status-error)',
  }

  const filled = $derived(Math.floor(t.done * SEG))
  const isDl = $derived(t.status === 'downloading')
  // a download moving no data: dimmed mark/bar and no breathing lead segment,
  // so it doesn't read as active
  const waiting = $derived(isDl && t.downRate === 0)
  // what a zero-rate cell says, by status
  const IDLE: Record<Status, string> = {
    downloading: 'waiting',
    seeding: 'idle',
    stopped: 'stopped',
    paused: 'paused',
    hashing: 'checking',
    error: 'idle',
  }
  const open = $derived(detail.activeHash === t.hash)
  const selected = $derived(selection.has(t.hash))
  const cursor = $derived(view.cursor === t.hash)
  const badge = $derived(trackerBadge(t))
  const msg = $derived(rowMessage(t))

  // how many directions are moving right now
  const dirs = $derived((t.downRate > 0 ? 1 : 0) + (t.upRate > 0 ? 1 : 0))

  // flash newly-filled segments for ~620ms when progress advances
  let lastFilled = untrack(() => filled)
  let flashFrom = $state(-1)
  let flashTo = $state(-1)
  let flashTimer: ReturnType<typeof setTimeout>
  $effect(() => {
    const f = filled
    if (f > lastFilled) {
      flashFrom = lastFilled
      flashTo = f
      clearTimeout(flashTimer)
      flashTimer = setTimeout(() => {
        flashFrom = -1
        flashTo = -1
      }, 620)
    }
    lastFilled = f
    return () => clearTimeout(flashTimer)
  })
</script>

<div
  data-torrent={t.hash}
  class="trow group relative grid cursor-pointer items-center overflow-hidden px-[18px]"
  class:open
  class:selected
  class:cursor
  class:sweep={t.sweeping}
  style="grid-template-columns:{cols}; height:{height}px; gap:{compact ? 10 : 13}px; --seg-c:{waiting ? `color-mix(in srgb, ${SEGVAR[t.status]} 45%, transparent)` : SEGVAR[t.status]}"
  onclick={() => {
    view.cursor = t.hash // the keyboard cursor follows the pointer
    detail.open(t.hash)
  }}
  role="button"
  tabindex="-1"
  onkeydown={(e) => (e.key === 'Enter' || e.key === ' ') && detail.open(t.hash)}
>
  {#if t.sweeping}<span class="rowsweep"></span>{/if}

  <div
    class="selcell"
    onmousedown={(e) => e.shiftKey && e.preventDefault()}
    onclick={(e) => {
      e.stopPropagation()
      onCheck(t.hash, e.shiftKey)
    }}
    onkeydown={(e) => {
      if (e.key !== ' ' && e.key !== 'Enter') return
      e.preventDefault()
      e.stopPropagation()
      onCheck(t.hash, e.shiftKey)
    }}
    role="checkbox"
    aria-checked={selected}
    aria-label="select {t.name}"
    tabindex="0"
  >
    <span class="chk" class:on={selected} aria-hidden="true">✓</span>
  </div>

  {#snippet nameLine()}
    <span class="w-3 shrink-0 text-center text-[11px]" style="color:var(--seg-c)">{MARK[t.status]}</span>
    <span class="truncate text-[12.5px]" style="color:var(--foreground)">{t.name}</span>
    {#if t.label}
      <span class="ml-1 shrink-0 rounded-sm border border-line px-1.5 text-[10px] text-acc2">{t.label}</span>
    {/if}
    <!-- per-tracker health (rtorrent >= 0.16.29): a loud marker only when EVERY
         tracker fails (unregistered/banned/all dead); a dead backup stays quiet -->
    {#if badge}
      <span class="trk-badge {badge.kind}" title={badge.title}>{#if badge.kind === 'error'}✕ {/if}{badge.label}</span>
      {#if badge.kind === 'error' && !compact}
        <span class="ml-1 min-w-[25%] flex-1 truncate text-[10px] text-status-error" title={badge.title}>{shortReason(t.trackerMessage)}</span>
      {/if}
    {/if}
    <!-- d.message: tracker messages ("Tracker: […]") come from ANY tracker in the set
         and don't error the torrent — amber unless the status is error. Hidden when
         the badge above already explains the tracker problem. -->
    {#if msg && !compact}
      <span class="ml-1 min-w-[25%] flex-1 truncate text-[10px] {t.status === 'error' ? 'text-status-error' : 'text-status-check'}" title={msg}>{msg}</span>
    {/if}
  {/snippet}

  {#if compact}
    <!-- phone: name on top; progress · rate · size underneath (no rate morph) -->
    <div class="flex min-w-0 flex-col justify-center gap-[5px]">
      <div class="flex min-w-0 items-center gap-2">{@render nameLine()}</div>
      <div class="flex min-w-0 items-center gap-2 text-[11px]">
        <div class="seg">
          {#each Array(SEG) as _, i (i)}
            <i class="sg" class:on={i < filled}></i>
          {/each}
        </div>
        <span class="w-8 shrink-0 text-right text-acc">{Math.round(t.done * 100)}%</span>
        <span class="w-[104px] shrink-0 truncate text-right">
          {#if dirs === 0}<span class="text-dim">{IDLE[t.status]}</span>{:else}{#if t.downRate > 0}<span class="text-primary">↓{short(t.downRate)}</span>{/if}{#if dirs === 2}&nbsp;{/if}{#if t.upRate > 0}<span class="text-acc2">↑{short(t.upRate)}</span>{/if}{/if}
        </span>
        <span class="w-12 shrink-0 text-right text-foreground/70">{short(t.size)}<span class="text-dim">B</span></span>
      </div>
    </div>
  {:else}
    <div class="flex min-w-0 items-center gap-2">{@render nameLine()}</div>

    <div class="flex items-center gap-[9px]">
      <div class="seg">
        {#each Array(SEG) as _, i (i)}
          <i
            class="sg"
            class:on={i < filled}
            class:lead={isDl && !waiting && i === filled && t.done < 1}
            class:flash={i >= flashFrom && i < flashTo}
          ></i>
        {/each}
      </div>
      <span class="w-8 shrink-0 text-right text-[11.5px] text-acc">{Math.round(t.done * 100)}%</span>
    </div>

    <!-- RATE: fixed right-aligned slots (↓ over ↑) so values scan down the
         column; a zero side dims, both zero reads idle -->
    <div class="rate">
      {#if dirs === 0}
        <span class="ln idle">{IDLE[t.status]}</span>
      {:else}
        <span class="ln d" class:zero={t.downRate === 0}>↓{short(t.downRate)}<small>B/s</small></span>
        <span class="ln u" class:zero={t.upRate === 0}>↑{short(t.upRate)}<small>B/s</small></span>
      {/if}
    </div>

    <div class="text-right text-[12.5px] text-foreground/70">{short(t.size)}<span class="ml-px text-[10px] text-dim">B</span></div>
    <div class="text-right text-[12px] text-acc2">{ratio(t.ratio)}</div>
    {#if layout === 'wide'}
      <div class="text-right text-[12px] text-dim">{eta(t.etaSeconds)}</div>
      <div class="text-right text-[12px] text-dim">{relativeTime(t.added)}</div>
    {/if}
  {/if}
</div>
