import { searchMatches } from '../src/lib/search.ts'

let pass = 0,
  fail = 0
function ok(name: string, cond: boolean) {
  if (cond) pass++
  else {
    fail++
    console.error(`FAIL ${name}`)
  }
}

const t = (o: Partial<Parameters<typeof searchMatches>[0]> = {}) => ({
  name: 'Example.Show.S01E01.1080p',
  hash: 'ABCDEF0123456789ABCDEF0123456789ABCDEF01',
  trackerMessage: '',
  message: '',
  ...o,
})

ok('empty query matches everything', searchMatches(t(), ''))
ok('name matches case-insensitively', searchMatches(t(), 'example.show'))
ok('hash matches', searchMatches(t(), 'abcdef0123'))
ok('tracker message matches', searchMatches(t({ trackerMessage: 'v6 : Could not connect  |  v4 : Failure reason "Unregistered torrent"' }), 'registered'))
ok('d.message matches', searchMatches(t({ message: 'Tracker: [Failure reason "torrent not registered with this tracker"]' }), 'registered'))
ok('no match', !searchMatches(t({ trackerMessage: 'Timeout was reached' }), 'registered'))
ok('label is not searched', !searchMatches({ ...t(), label: 'tv' } as ReturnType<typeof t>, 'tv'))

console.log(`search: ${pass} passed, ${fail} failed`)
if (fail > 0) process.exit(1)
