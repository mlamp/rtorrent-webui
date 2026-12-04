import { onScreenRange, revealScrollTop, rangeBetween } from '../src/lib/listNav.ts'

let pass = 0,
  fail = 0
function ok(name: string, cond: boolean, detail = '') {
  if (cond) pass++
  else {
    fail++
    console.error(`FAIL ${name}${detail ? `\n  ${detail}` : ''}`)
  }
}
const eq = (a: unknown, b: unknown) => JSON.stringify(a) === JSON.stringify(b)

// rows of 46px in a 460px viewport: 10 rows fit
ok('top of list', eq(onScreenRange(0, 460, 46), [0, 9]), JSON.stringify(onScreenRange(0, 460, 46)))
ok('a row less than half visible is off screen', eq(onScreenRange(30, 460, 46), [1, 10]), JSON.stringify(onScreenRange(30, 460, 46)))
ok('rows exactly half visible count', eq(onScreenRange(23, 460, 46), [0, 10]), JSON.stringify(onScreenRange(23, 460, 46)))
ok('scrolled far down', eq(onScreenRange(4600, 460, 46), [100, 109]))
ok('no viewport yet', eq(onScreenRange(0, 0, 46), [0, -1]))

ok('visible row needs no scroll', revealScrollTop(3, 0, 460, 46) === null)
ok('row above scrolls up to it', revealScrollTop(2, 460, 460, 46, 10) === 82)
ok('row below scrolls so its bottom shows', revealScrollTop(20, 0, 460, 46, 10) === 21 * 46 - 460 + 10)
ok('first row never scrolls negative', revealScrollTop(0, 30, 460, 46, 10) === 0)
ok('row outside a virtualized slice still reveals', revealScrollTop(1000, 0, 460, 46) === 1001 * 46 - 460)

const order = ['a', 'b', 'c', 'd', 'e']
ok('range downward', eq(rangeBetween(order, 'b', 'd'), ['b', 'c', 'd']))
ok('range upward', eq(rangeBetween(order, 'd', 'b'), ['b', 'c', 'd']))
ok('range of one', eq(rangeBetween(order, 'c', 'c'), ['c']))
ok('anchor filtered away', rangeBetween(order, 'z', 'c') === null)

console.log(`list-nav: ${pass} passed, ${fail} failed`)
if (fail > 0) process.exit(1)
