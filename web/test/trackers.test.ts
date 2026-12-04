import { trackerFailing, trackerBadge, rowMessage, isTrackerError, isTrackerMessage, shortReason } from '../src/lib/trackers.ts'

let pass = 0,
  fail = 0
function ok(name: string, cond: boolean, detail = '') {
  if (cond) {
    pass++
    return
  }
  fail++
  console.error(`FAIL ${name}${detail ? `\n  ${detail}` : ''}`)
}

// tr shape: { enabled, failed, failedAt, successAt }
const tr = (enabled: boolean, failed: number, failedAt: number, successAt: number) => ({
  enabled,
  failed,
  failedAt,
  successAt,
})

// Disabled trackers never read as failing, even with recorded failures.
ok('disabled is never failing', trackerFailing(tr(false, 9, 200, 0)) === false)

// No failures yet -> not failing.
ok('zero failures is not failing', trackerFailing(tr(true, 0, 0, 100)) === false)

// Last attempt failed (failedAt > successAt) -> failing.
ok('recent failure is failing', trackerFailing(tr(true, 3, 200, 100)) === true)

// Only ever failed (successAt == 0) -> failing.
ok('never-succeeded is failing', trackerFailing(tr(true, 1, 200, 0)) === true)

// Boundary: fail and ok in the same second -> failing (>= not strict >).
ok('same-second fail==ok is failing', trackerFailing(tr(true, 2, 150, 150)) === true)

// Recovered: a later success clears the failing state.
ok('later success clears failing', trackerFailing(tr(true, 5, 100, 200)) === false)

// Enabled but pristine (no counters) -> not failing.
ok('pristine is not failing', trackerFailing(tr(true, 0, 0, 0)) === false)

// ── per-tracker messages (rtorrent >= 0.16.29) ──────────────────────────────
// When the daemon reports the tracker's own error text, that is the truth:
// a non-empty errorMessage is failing, an empty one is not, whatever the counters say.
const trm = (enabled: boolean, errorMessage: string, failed = 0, failedAt = 0, successAt = 0) => ({
  enabled,
  failed,
  failedAt,
  successAt,
  errorMessage,
})
ok('error text is failing', trackerFailing(trm(true, 'Unregistered torrent')) === true)
ok('empty error text is not failing despite old counters', trackerFailing(trm(true, '', 3, 200, 100)) === false)
ok('disabled with error text is not failing', trackerFailing(trm(false, 'boom')) === false)

// ── list-row badge ──────────────────────────────────────────────────────────
type RowLike = Parameters<typeof trackerBadge>[0]
const row = (o: Partial<RowLike>): RowLike => ({
  trackerHealth: '',
  trackerMessage: '',
  trackersFailing: 0,
  trackersTotal: 0,
  message: '',
  ...o,
})
ok('unknown health has no badge', trackerBadge(row({})) === null)
ok('ok health has no badge', trackerBadge(row({ trackerHealth: 'ok', trackersTotal: 2 })) === null)
{
  const b = trackerBadge(row({ trackerHealth: 'error', trackerMessage: 'Unregistered torrent', trackersFailing: 1, trackersTotal: 1 }))
  ok('all-failing is an error badge', b?.kind === 'error')
  ok('error badge carries the message', !!b && b.title.includes('Unregistered torrent'), JSON.stringify(b))
}
{
  const b = trackerBadge(row({ trackerHealth: 'partial', trackerMessage: 'Could not resolve hostname', trackersFailing: 1, trackersTotal: 3 }))
  ok('partial is a quiet partial badge', b?.kind === 'partial')
  ok('partial badge says the trackers are down', !!b && b.label === '1/3 trk down', JSON.stringify(b))
}
{
  const b = trackerBadge(row({ trackerHealth: 'warning', trackerMessage: 'outdated', trackersTotal: 1 }))
  ok('warning is a warning badge', b?.kind === 'warning')
  ok('warning badge says warn', b?.label === 'trk warn', JSON.stringify(b))
}

// The row shows the reason without libtorrent's boilerplate; the tooltip and
// the detail keep the full text.
ok('failure reason unwrapped', shortReason('Failure reason "Unregistered torrent"') === 'Unregistered torrent')
ok('tracker warning prefix dropped', shortReason('Tracker warning: torrent not registered with this tracker') === 'torrent not registered with this tracker')
ok('tracker message prefix dropped', shortReason('tracker message: banned client') === 'banned client')
ok('plain text kept', shortReason('Could not connect to server') === 'Could not connect to server')
ok('two-family form kept', shortReason('v4 : Timeout  |  v6 : Refused') === 'v4 : Timeout  |  v6 : Refused')

// The raw d.message text is hidden only when a badge already explains the same
// tracker problem; a non-tracker message, or any message on a daemon without
// per-tracker fields, keeps showing exactly as before.
ok('tracker d.message hidden behind a badge', rowMessage(row({ trackerHealth: 'error', trackerMessage: 'x', trackersFailing: 1, trackersTotal: 1, message: 'Tracker: [x]' })) === '')
ok('tracker d.message shown on a legacy daemon', rowMessage(row({ message: 'Tracker: [Could not resolve hostname]' })) === 'Tracker: [Could not resolve hostname]')
ok('tracker d.message shown when health is ok (stale or disabled tracker)', rowMessage(row({ trackerHealth: 'ok', trackersTotal: 1, message: 'Tracker: [old]' })) === 'Tracker: [old]')
ok('non-tracker message always shown', rowMessage(row({ trackerHealth: 'error', trackersTotal: 1, trackersFailing: 1, message: 'Storage error: disk full' })) === 'Storage error: disk full')
ok(
  'partial badge does not hide a different tracker rejection',
  rowMessage(
    row({ trackerHealth: 'partial', trackerMessage: 'Timeout was reached', trackersFailing: 1, trackersTotal: 2, message: 'Tracker: [v4 : Failure reason "Unregistered torrent"]' }),
  ) === 'Tracker: [v4 : Failure reason "Unregistered torrent"]',
)
ok(
  'partial badge hides the d.message it already shows',
  rowMessage(row({ trackerHealth: 'partial', trackerMessage: 'Timeout was reached', trackersFailing: 1, trackersTotal: 2, message: 'Tracker: [v4 : Timeout was reached]' })) === '',
)
ok('tracker message recognised', isTrackerMessage('Tracker: [v4 : Timeout]') === true)
ok('storage error is not a tracker message', isTrackerMessage('Storage error: disk full') === false)

// ── TRACKER ERR filter predicate ────────────────────────────────────────────
ok('filter matches all-failing', isTrackerError({ trackerHealth: 'error' }) === true)
ok('filter skips partial', isTrackerError({ trackerHealth: 'partial' }) === false)
ok('filter skips unknown', isTrackerError({ trackerHealth: '' }) === false)

console.log(`trackers: ${pass} passed, ${fail} failed`)
if (fail > 0) process.exit(1)
