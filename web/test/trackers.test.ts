import { trackerFailing, trackerBadge, rowMessage, isTrackerError, isTrackerMessage, shortReason, messageReason, detailAlert } from '../src/lib/trackers.ts'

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
ok('two different failures keep both, without prefixes', shortReason('v4 : Timeout  |  v6 : Refused') === 'Timeout | Refused')
ok('dual-stack rejection wins over the other family', shortReason('v6 : Could not connect to server  |  v4 : Failure reason "Unregistered torrent"') === 'Unregistered torrent')
ok('rejection wins whichever family carries it', shortReason('v4 : Failure reason "banned client"  |  v6 : Timeout was reached') === 'banned client')
ok('a tracker message wins over a transport failure', shortReason('v6 : Could not connect to server  |  v4 : tracker message: banned passkey') === 'banned passkey')
ok('identical halves collapse', shortReason('v6 : Timeout was reached  |  v4 : Timeout was reached') === 'Timeout was reached')
ok('single family prefix dropped', shortReason('v4 : Timeout was reached') === 'Timeout was reached')
ok('a pipe that is not a family join is kept', shortReason('a  |  b') === 'a  |  b')
ok('message reason unwraps a tracker d.message', messageReason('Tracker: [v6 : Could not connect to server  |  v4 : Failure reason "Unregistered torrent"]') === 'Unregistered torrent')
ok('message reason keeps other messages', messageReason('Storage error: disk full') === 'Storage error: disk full')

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

// ── detail alert line ───────────────────────────────────────────────────────
const da = (o: Partial<RowLike> & { status?: string }) => detailAlert({ ...row(o), status: o.status ?? 'seeding' })
{
  const a = da({ status: 'error', trackerHealth: 'error', trackersTotal: 1, trackersFailing: 1, trackerMessage: 'Failure reason "Unregistered torrent"', message: 'Tracker: [Failure reason "Unregistered torrent"]' })
  ok('error torrent alerts with the tracker reason', a?.kind === 'error' && a.reason === 'Unregistered torrent', JSON.stringify(a))
}
{
  const a = da({ status: 'error', message: 'Tracker: [v4 : Failure reason "Unregistered torrent"]' })
  ok('error torrent on a legacy daemon uses d.message', a?.kind === 'error' && a.reason === 'Unregistered torrent', JSON.stringify(a))
}
{
  const a = da({ status: 'error', message: 'Storage error: disk full' })
  ok('non-tracker error keeps its text', a?.reason === 'Storage error: disk full', JSON.stringify(a))
}
{
  const a = da({ status: 'error', trackerHealth: 'error', trackersTotal: 1, trackersFailing: 1, trackerMessage: 'Timeout was reached', message: 'Storage error: [disk full]' })
  ok('a storage error wins over failing trackers', a?.reason === 'Storage error: [disk full]', JSON.stringify(a))
}
ok('error with no text still alerts', da({ status: 'error' })?.reason === 'unknown error')
{
  const a = da({ trackerHealth: 'error', trackersTotal: 2, trackersFailing: 2, trackerMessage: 'v6 : Timeout was reached  |  v4 : Timeout was reached' })
  ok('seeding torrent with every tracker failing warns', a?.kind === 'warning' && a.label === 'all trackers failing' && a.reason === 'Timeout was reached', JSON.stringify(a))
}
ok('single failing tracker is labelled singular', da({ trackerHealth: 'error', trackersTotal: 1, trackersFailing: 1, trackerMessage: 'x' })?.label === 'tracker failing')
ok('dead backup tracker gets no alert', da({ trackerHealth: 'partial', trackersTotal: 2, trackersFailing: 1, trackerMessage: 'x' }) === null)
ok('tracker warning gets no alert', da({ trackerHealth: 'warning', trackersTotal: 1, trackerMessage: 'x' }) === null)
ok('healthy torrent gets no alert', da({ trackerHealth: 'ok', trackersTotal: 1 }) === null)

console.log(`trackers: ${pass} passed, ${fail} failed`)
if (fail > 0) process.exit(1)
