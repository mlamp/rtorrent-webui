import type { TrackerInfo } from '$lib/types/detail'
import type { TrackerHealth } from '$lib/types/torrent'

/**
 * Whether a tracker is failing.
 *
 * On rtorrent >= 0.16.29 the tracker reports its own error text (errorMessage):
 * non-empty means its last announce failed, and that is authoritative.
 *
 * Older daemons expose only counters + timestamps (the failure TEXT lives in the
 * torrent-wide d.message), so fall back to: enabled, at least one recorded
 * failure, and the most recent attempt failed (last-failed no older than
 * last-succeeded). failedAt >= successAt (not strictly >) so a tracker that has
 * only ever failed (successAt == 0) and one whose fail/ok landed in the same
 * second both read as failing; a later success clears it.
 *
 * Pure, so it is unit-tested (see web/test/trackers.test.ts).
 */
export function trackerFailing(
  tr: Pick<TrackerInfo, 'enabled' | 'failed' | 'failedAt' | 'successAt' | 'errorMessage'>,
): boolean {
  if (!tr.enabled) return false
  if (tr.errorMessage !== undefined) return tr.errorMessage !== ''
  return tr.failed > 0 && tr.failedAt >= tr.successAt
}

type RowTrackerFields = {
  trackerHealth: TrackerHealth
  trackerMessage: string
  trackersFailing: number
  trackersTotal: number
  message: string
}

export type TrackerBadge = { kind: 'error' | 'partial' | 'warning'; label: string; title: string }

/**
 * The list row's tracker marker. 'error' (every tracker failing — unregistered,
 * banned, all unreachable) is the loud one; a dead backup tracker ('partial') is
 * common and must stay quiet across 1000+ rows; 'warning' is informational.
 */
export function trackerBadge(t: RowTrackerFields): TrackerBadge | null {
  const n = `${t.trackersFailing}/${t.trackersTotal}`
  switch (t.trackerHealth) {
    case 'error':
      return {
        kind: 'error',
        label: 'tracker',
        title: `${t.trackersTotal === 1 ? 'Tracker' : `All ${t.trackersTotal} trackers`} failing: ${t.trackerMessage}`,
      }
    case 'partial':
      return { kind: 'partial', label: `${n} trk down`, title: `${n} trackers failing: ${t.trackerMessage}` }
    case 'warning':
      return { kind: 'warning', label: 'trk warn', title: `Tracker warning: ${t.trackerMessage}` }
    default:
      return null
  }
}

/**
 * A tracker message without libtorrent's boilerplate, for the row where width
 * is scarce: `Failure reason "X"` becomes X, and the `Tracker warning: ` /
 * `tracker message: ` prefixes go. The tooltip and the detail keep the full text.
 */
export function shortReason(msg: string): string {
  const m = /^Failure reason "(.*)"$/s.exec(msg)
  if (m) return m[1]
  for (const p of ['Tracker warning: ', 'tracker message: ']) if (msg.startsWith(p)) return msg.slice(p.length)
  return msg
}

/** d.message text that came from a tracker announce (rtorrent's "Tracker: [...]"). */
export const isTrackerMessage = (msg: string): boolean => msg.startsWith('Tracker: [')

/**
 * The raw d.message text the row still shows. A tracker message is hidden only
 * when the badge already explains it: every tracker is failing, or the badge
 * shows that same text. A different tracker's rejection behind a quieter badge,
 * anything else, and every message on a daemon without per-tracker fields show
 * as before.
 */
export function rowMessage(t: RowTrackerFields): string {
  if (!t.message) return ''
  const badge = trackerBadge(t)
  if (badge && isTrackerMessage(t.message) && (badge.kind === 'error' || (t.trackerMessage !== '' && t.message.includes(t.trackerMessage)))) return ''
  return t.message
}

/** The TRACKER ERR filter: every enabled tracker reports an error. */
export const isTrackerError = (t: { trackerHealth: TrackerHealth }): boolean => t.trackerHealth === 'error'
