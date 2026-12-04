import { failureSummary } from '../src/lib/bulkSummary.ts'

let pass = 0,
  fail = 0
function ok(name: string, got: unknown, want: unknown) {
  if (got === want) pass++
  else {
    fail++
    console.error(`FAIL ${name}\n  got  ${JSON.stringify(got)}\n  want ${JSON.stringify(want)}`)
  }
}

ok('nothing failed', failureSummary('stop', []), null)
ok('one failure', failureSummary('stop', ['torrent not found']), "Couldn't stop 1 torrent: torrent not found")
ok('same reason', failureSummary('remove', ['rtorrent unreachable', 'rtorrent unreachable']), "Couldn't remove 2 torrents: rtorrent unreachable")
ok(
  'mixed reasons lead with the most common',
  failureSummary('start', ['a', 'b', 'b', 'c']),
  "Couldn't start 4 torrents: b (2), and 2 other errors",
)
ok('empty reason gets a fallback', failureSummary('stop', ['']), "Couldn't stop 1 torrent: request failed")

console.log(`bulk-summary: ${pass} passed, ${fail} failed`)
if (fail > 0) process.exit(1)
