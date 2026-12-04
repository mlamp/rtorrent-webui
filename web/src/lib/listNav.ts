// Pure helpers for the virtualized torrent list: which rows are on screen, how
// far to scroll to reveal one, and shift-click ranges. No imports, so they are
// unit-tested in plain node (see test/list-nav.test.ts).

/**
 * Indexes [first, last] of the rows at least half on screen in a list of
 * fixed-height rows. last < first when no row qualifies.
 */
export function onScreenRange(scrollTop: number, viewportH: number, rowH: number): [number, number] {
  if (rowH <= 0 || viewportH <= 0) return [0, -1]
  const first = Math.max(0, Math.ceil((scrollTop - rowH / 2) / rowH))
  const last = Math.floor((scrollTop + viewportH - rowH / 2) / rowH)
  return [first, last]
}

/**
 * The scrollTop that brings row idx fully on screen with `margin` px to spare,
 * or null when it is already there. Works for rows outside the rendered slice,
 * because it needs only the index.
 */
export function revealScrollTop(idx: number, scrollTop: number, viewportH: number, rowH: number, margin = 0): number | null {
  const top = idx * rowH
  const bottom = top + rowH
  if (top < scrollTop) return Math.max(0, top - margin)
  if (bottom > scrollTop + viewportH) return Math.max(0, bottom - viewportH + margin)
  return null
}

/**
 * The hashes from anchor to target inclusive, in list order (either direction),
 * or null when either is not in the list (the anchor was filtered away).
 */
export function rangeBetween(order: readonly string[], anchor: string, target: string): string[] | null {
  const a = order.indexOf(anchor)
  const b = order.indexOf(target)
  if (a < 0 || b < 0) return null
  return order.slice(Math.min(a, b), Math.max(a, b) + 1)
}
