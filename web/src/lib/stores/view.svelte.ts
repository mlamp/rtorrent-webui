import type { Status } from '$lib/types/torrent'
import { trackerHost } from '$lib/format'
import { isTrackerError } from '$lib/trackers'
import { searchMatches } from '$lib/search'
import type { TorrentRow } from './torrents.svelte'

export type StatusFilter = 'all' | 'active' | 'downloading' | 'seeding' | 'hashing' | 'stopped' | 'error' | 'trackerError'
export type ViewMode = 'list' | 'insight'
export type ColumnKey =
  | 'name'
  | 'size'
  | 'done'
  | 'downRate'
  | 'upRate'
  | 'rate'
  | 'eta'
  | 'ratio'
  | 'status'
  | 'label'
  | 'added'

// ── persistence (client-side only) ───────────────────────────────────────────
// Keep the stable view prefs across reloads — the filter (e.g. ACTIVE), the sort,
// and which view (list/insight). Ephemeral state (search, cursor) and dynamic
// facets (label/tracker, which can orphan into an empty list) are intentionally not
// persisted. localStorage only; nothing server-side.
const STORE_KEY = 'rtwebui.view.v1'
const MODES: readonly ViewMode[] = ['list', 'insight']
const STATUSES: readonly StatusFilter[] = ['all', 'active', 'downloading', 'seeding', 'hashing', 'stopped', 'error', 'trackerError']
const SORT_KEYS: readonly ColumnKey[] = ['name', 'size', 'done', 'downRate', 'upRate', 'rate', 'eta', 'ratio', 'status', 'label', 'added']

function loadPrefs(): Record<string, unknown> {
  if (typeof localStorage === 'undefined') return {}
  try {
    const v = JSON.parse(localStorage.getItem(STORE_KEY) ?? '{}')
    return v && typeof v === 'object' ? v : {}
  } catch {
    return {}
  }
}
function oneOf<T>(val: unknown, allowed: readonly T[], fallback: T): T {
  return allowed.includes(val as T) ? (val as T) : fallback
}
const saved = loadPrefs()

class ViewState {
  status = $state<StatusFilter>(oneOf(saved.status, STATUSES, 'all'))
  label = $state<string | null>(null)
  tracker = $state<string | null>(null)
  search = $state('')
  sortKey = $state<ColumnKey>(oneOf(saved.sortKey, SORT_KEYS, 'name'))
  sortDir = $state<1 | -1>(saved.sortDir === -1 ? -1 : 1)
  /** which primary view is showing (list/insight). */
  mode = $state<ViewMode>(oneOf(saved.mode, MODES, 'list'))
  /** keyboard-navigation cursor (a torrent hash), independent of selection. */
  cursor = $state<string | null>(null)
  /** indexes [first, last] of the list rows on screen, kept by TorrentTable. */
  onScreen = $state<[number, number]>([0, -1])
  /** bumped to ask TorrentTable to scroll the cursor row into view. */
  revealSeq = $state(0)

  /** Move the cursor to a row and scroll it into view. */
  moveCursor(hash: string) {
    this.cursor = hash
    this.revealSeq++
  }

  toggleSort(key: ColumnKey) {
    if (this.sortKey === key) this.sortDir = this.sortDir === 1 ? -1 : 1
    else {
      this.sortKey = key
      // name reads best ascending; everything else (rates, size, ratio) descending
      this.sortDir = key === 'name' ? 1 : -1
    }
  }
  cycleMode() {
    this.mode = this.mode === 'list' ? 'insight' : 'list'
  }
}

export const view = new ViewState()

// Write the prefs back whenever they change (root effect → lives for the app's life).
if (typeof window !== 'undefined') {
  $effect.root(() => {
    $effect(() => {
      const snap = { mode: view.mode, status: view.status, sortKey: view.sortKey, sortDir: view.sortDir }
      try {
        localStorage.setItem(STORE_KEY, JSON.stringify(snap))
      } catch {
        /* private mode / quota — fine, just don't persist */
      }
    })
  })
}

const statusMatch: Record<Exclude<StatusFilter, 'active' | 'trackerError'>, (s: Status) => boolean> = {
  all: () => true,
  downloading: (s) => s === 'downloading',
  seeding: (s) => s === 'seeding',
  hashing: (s) => s === 'hashing',
  stopped: (s) => s === 'stopped' || s === 'paused',
  error: (s) => s === 'error',
}

/** ACTIVE = anything currently transferring (down or up). */
export const isActive = (t: TorrentRow): boolean => t.downRate > 0 || t.upRate > 0

/**
 * The status-axis filter. ACTIVE (rates) and TRACKER ERR (tracker health) live on
 * the same sidebar axis but key on other row fields; this one predicate serves
 * the list, the cross-filtered counts and anything else that filters by it.
 */
export function matchesStatus(t: TorrentRow, f: StatusFilter): boolean {
  if (f === 'active') return isActive(t)
  if (f === 'trackerError') return isTrackerError(t)
  return statusMatch[f](t.status)
}

export function matches(t: TorrentRow, v: ViewState): boolean {
  if (!matchesStatus(t, v.status)) return false
  if (v.label !== null && t.label !== v.label) return false
  if (v.tracker !== null && trackerHost(t.tracker) !== v.tracker) return false
  return searchMatches(t, v.search.toLowerCase())
}

/**
 * Like matches(), but ignoring ONE facet — the lever for cross-filtered sidebar
 * counts. To show how many of the *other* facets' matches fall into each value of
 * a facet, count over the set matching every filter EXCEPT that facet (search is
 * the shared base text filter and always applies). Allocation-free (inlines the
 * checks rather than spreading the $state instance, which wouldn't enumerate).
 */
export function matchesExcept(t: TorrentRow, v: ViewState, except: 'status' | 'label' | 'tracker'): boolean {
  if (except !== 'status' && !matchesStatus(t, v.status)) return false
  if (except !== 'label' && v.label !== null && t.label !== v.label) return false
  if (except !== 'tracker' && v.tracker !== null && trackerHost(t.tracker) !== v.tracker) return false
  return searchMatches(t, v.search.toLowerCase())
}

export function compare(a: TorrentRow, b: TorrentRow, key: ColumnKey, dir: 1 | -1): number {
  let r = 0
  switch (key) {
    case 'name':
      r = a.name.localeCompare(b.name)
      break
    case 'size':
      r = a.size - b.size
      break
    case 'done':
      r = a.done - b.done
      break
    case 'downRate':
      r = a.downRate - b.downRate
      break
    case 'upRate':
      r = a.upRate - b.upRate
      break
    case 'rate':
      r = a.downRate + a.upRate - (b.downRate + b.upRate)
      break
    case 'eta': {
      const av = isFinite(a.etaSeconds) ? a.etaSeconds : Number.MAX_SAFE_INTEGER
      const bv = isFinite(b.etaSeconds) ? b.etaSeconds : Number.MAX_SAFE_INTEGER
      r = av - bv
      break
    }
    case 'ratio':
      r = a.ratio - b.ratio
      break
    case 'status':
      r = a.status.localeCompare(b.status)
      break
    case 'label':
      r = a.label.localeCompare(b.label)
      break
    case 'added':
      r = a.added - b.added
      break
  }
  return r * dir
}
