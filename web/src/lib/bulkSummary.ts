/**
 * One error line for a bulk action in which some torrents failed, instead of
 * one toast per torrent: "Couldn't stop 3 torrents: <reason>" when they all
 * failed for the same reason, else the most common reason and how many other
 * reasons there were. null when nothing failed.
 *
 * Pure (no imports), so it is unit-tested (see test/bulk-summary.test.ts).
 */
export function failureSummary(verb: string, reasons: readonly string[]): string | null {
  if (reasons.length === 0) return null
  const n = reasons.length
  const counts = new Map<string, number>()
  for (const r of reasons) {
    const k = r || 'request failed'
    counts.set(k, (counts.get(k) ?? 0) + 1)
  }
  const [top] = [...counts.entries()].sort((a, b) => b[1] - a[1])
  const head = `Couldn't ${verb} ${n} torrent${n > 1 ? 's' : ''}`
  if (counts.size === 1) return `${head}: ${top[0]}`
  const others = counts.size - 1
  return `${head}: ${top[0]} (${top[1]}), and ${others} other error${others > 1 ? 's' : ''}`
}
