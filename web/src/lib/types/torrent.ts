export type Status =
  | 'stopped'
  | 'downloading'
  | 'seeding'
  | 'paused'
  | 'hashing'
  | 'error'

/**
 * Per-tracker announce health (rtorrent >= 0.16.29), summarised server-side over
 * enabled, non-DHT trackers. '' = unknown (daemon lacks the fields, or nothing to
 * judge); 'error' = every tracker reports an error (e.g. unregistered torrent).
 */
export type TrackerHealth = '' | 'ok' | 'warning' | 'partial' | 'error'

export interface TorrentWire {
  hash: string
  name: string
  size: number
  completed: number
  downRate: number
  upRate: number
  upTotal: number
  ratio: number // permille (rtorrent ratio*1000)
  status: Status
  label: string
  directory: string
  peersConnected: number
  peersTotal: number
  seedsConnected: number
  seedsTotal: number
  tracker: string
  added: number
  message: string
  sizeChunks: number
  completedChunks: number
  chunkSize: number
  trackerHealth: TrackerHealth
  trackerMessage: string // first error (error/partial) or warning
  trackersFailing: number
  trackersTotal: number
}

export type TorrentPatch = Partial<TorrentWire> & { hash: string }

export interface GlobalsWire {
  downRate: number
  upRate: number
  downTotal: number
  upTotal: number
  downLimit: number
  upLimit: number
  torrentCount: number
  activeCount: number
  /** per-tracker messages in this tick's rows: true, false (daemon lacks them), absent = unknown yet */
  trackerMessages?: boolean
}

export interface SnapshotMsg {
  seq: number
  ts: number
  globals: GlobalsWire
  torrents: TorrentWire[]
}

export interface DeltaMsg {
  seq: number
  ts: number
  globals: GlobalsWire
  upserts: TorrentPatch[]
  removed: string[] | null
}
