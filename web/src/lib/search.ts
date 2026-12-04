/**
 * Whether a torrent matches the search box. The query (lowercased by the
 * caller) matches the name, the infohash (so a pasted hash finds its torrent),
 * and the reason a torrent is broken: the tracker message and d.message, so
 * "registered" finds every unregistered torrent. Labels are not searched; the
 * sidebar filters by them.
 *
 * Pure (no imports), so it is unit-tested (see test/search.test.ts).
 */
export function searchMatches(
  t: { name: string; hash: string; trackerMessage: string; message: string },
  q: string,
): boolean {
  if (!q) return true
  return (
    t.name.toLowerCase().includes(q) ||
    t.hash.toLowerCase().includes(q) ||
    (t.trackerMessage !== '' && t.trackerMessage.toLowerCase().includes(q)) ||
    (t.message !== '' && t.message.toLowerCase().includes(q))
  )
}
