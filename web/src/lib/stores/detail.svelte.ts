import { api, silentGet } from '$lib/api/client'
import type { FileInfo, PeerInfo, TrackerInfo, PiecesInfo } from '$lib/types/detail'

export type DetailTab = 'general' | 'files' | 'peers' | 'trackers' | 'speed'

class DetailState {
  activeHash = $state<string | null>(null)
  tab = $state<DetailTab>('general')
  files = $state<FileInfo[]>([])
  peers = $state<PeerInfo[]>([])
  trackers = $state<TrackerInfo[]>([])
  pieces = $state<PiecesInfo | null>(null)
  loading = $state(false)
  // set true around mutating calls (file priority / tracker toggle) so a silent
  // background refresh can't clobber the optimistic result mid-flight.
  busy = $state(false)
  // monotonic guard: only the latest refreshActive() response may apply.
  refreshSeq = 0

  // client-side ring buffer of the active torrent's rates for the Speed tab
  speedDown = $state<number[]>([])
  speedUp = $state<number[]>([])

  open(hash: string) {
    if (this.activeHash === hash) {
      this.close()
      return
    }
    this.activeHash = hash
    this.tab = 'general' // every newly-opened torrent starts on PIECES, not a stale tab
    this.speedDown = []
    this.speedUp = []
    // drop the previous torrent's tab data so it never shows (or gets acted on)
    // under this torrent's name while the first request is in flight
    this.pieces = null
    this.files = []
    this.peers = []
    this.trackers = []
    this.load()
  }
  close() {
    this.activeHash = null
  }
  setTab(t: DetailTab) {
    this.tab = t
    this.load()
  }

  // Shares refreshSeq with refreshActive(): a response applies only while its
  // torrent and tab are still showing and no newer request has started.
  async load() {
    const h = this.activeHash
    const tab = this.tab
    if (!h) return
    const seq = ++this.refreshSeq
    const live = () => seq === this.refreshSeq && this.activeHash === h && this.tab === tab
    this.loading = true
    try {
      if (tab === 'general') {
        const d = (await api.getPieces(h)) ?? null
        if (live()) this.pieces = d
      } else if (tab === 'files') {
        const d = (await api.getFiles(h)) ?? []
        if (live()) this.files = d
      } else if (tab === 'peers') {
        const d = (await api.getPeers(h)) ?? []
        if (live()) this.peers = d
      } else if (tab === 'trackers') {
        const d = (await api.getTrackers(h)) ?? []
        if (live()) this.trackers = d
      }
    } catch {
      /* toast shown */
    } finally {
      if (seq === this.refreshSeq) this.loading = false
    }
  }

  // Silent refresh of whichever tab is open (no loading flag), so the detail panel
  // stays live while open without flickering a spinner — "subscribed when opened".
  // Guards: a monotonic seq + activeHash/tab recheck discard stale responses, and
  // `busy` skips refreshing while a user mutation is in flight.
  async refreshActive() {
    const h = this.activeHash
    const tab = this.tab
    // a foreground load() owns the seq until it lands (else its loading flag sticks)
    if (!h || this.busy || this.loading) return
    const seq = ++this.refreshSeq
    const path =
      tab === 'general'
        ? 'pieces'
        : tab === 'files'
          ? 'files'
          : tab === 'peers'
            ? 'peers'
            : tab === 'trackers'
              ? 'trackers'
              : ''
    if (!path) return
    const d = await silentGet<unknown>(`/api/torrents/${h}/${path}`)
    // drop if stale (hash/tab moved on, a newer refresh started) or a mutation began
    if (d == null || seq !== this.refreshSeq || this.activeHash !== h || this.tab !== tab || this.busy) return
    if (tab === 'general') this.pieces = d as PiecesInfo
    else if (tab === 'files') this.files = d as FileInfo[]
    else if (tab === 'peers') this.peers = d as PeerInfo[]
    else if (tab === 'trackers') this.trackers = d as TrackerInfo[]
  }

  pushSpeed(down: number, up: number) {
    this.speedDown = [...this.speedDown.slice(-119), down]
    this.speedUp = [...this.speedUp.slice(-119), up]
  }

  async setFilePriority(index: number, priority: number) {
    if (!this.activeHash) return
    this.busy = true
    try {
      await api.setFilePriority(this.activeHash, index, priority)
      await this.load()
    } finally {
      this.busy = false
    }
  }
  async toggleTracker(index: number, enabled: boolean) {
    if (!this.activeHash) return
    this.busy = true
    try {
      await api.setTrackerEnabled(this.activeHash, index, enabled)
      await this.load()
    } finally {
      this.busy = false
    }
  }
}

export const detail = new DetailState()
