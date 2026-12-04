import { test, expect, type Page } from '@playwright/test'

// The 2026.12 follow-ups (issue #40), against the default -mock 50 backend.
// Mock rows 5, 22 and 39 are unregistered torrents (status error); row 22 has
// the dual-stack message "v6 : Could not connect to server  |  v4 : Failure
// reason "Unregistered torrent"". Hashes are %040X of index+1.

// every case leans on the mock fixture
test.skip(!!process.env.E2E_LIVE, 'needs the -mock fixture')

const hashOf = (i: number) => (i + 1).toString(16).toUpperCase().padStart(40, '0')
const row = (page: Page, i: number) => page.locator(`[data-torrent="${hashOf(i)}"]`)

async function open(page: Page) {
  await page.emulateMedia({ colorScheme: 'dark' })
  await page.goto('/')
  await expect(page.locator('footer')).toContainText('torrents')
  await expect(page.locator('[data-torrent]').first()).toBeVisible()
}

test('search matches the tracker reason', async ({ page }) => {
  await open(page)
  await page.locator('.searchbar input').fill('registered')
  await expect(page.locator('[data-torrent]')).toHaveCount(3)
  await expect(page.locator('.searchbar')).toContainText('3 matches')
})

test('a dual-stack message shows the tracker rejection in the row', async ({ page }) => {
  await open(page)
  await page.locator('.searchbar input').fill(hashOf(22))
  const r = row(page, 22)
  await expect(r).toContainText('Unregistered torrent')
  await expect(r).not.toContainText('v6 :')
})

test('an errored torrent opens with its reason and a jump to TRACKERS', async ({ page }) => {
  await open(page)
  await page.locator('.searchbar input').fill(hashOf(22))
  await row(page, 22).click()
  const alert = page.locator('.rd-alert')
  await expect(alert).toHaveClass(/error/)
  await expect(alert).toContainText('Unregistered torrent')
  await alert.getByRole('button', { name: /TRACKERS/ }).click()
  await expect(page.locator('.rd-tab.on')).toHaveText('TRACKERS')
  await expect(alert.getByRole('button', { name: /TRACKERS/ })).toHaveCount(0)
})

test('a healthy torrent opens without an alert', async ({ page }) => {
  await open(page)
  await page.locator('.searchbar input').fill(hashOf(0))
  await row(page, 0).click()
  await expect(page.locator('.rd-head')).toBeVisible()
  await expect(page.locator('.rd-alert')).toHaveCount(0)
})

test('shift-click selects a range in the order shown', async ({ page }) => {
  await open(page)
  const cells = page.locator('[data-torrent] .selcell')
  await cells.nth(1).click()
  await cells.nth(4).click({ modifiers: ['Shift'] })
  await expect(page.locator('.bulk-count')).toContainText('4 selected')
  // shift-click on a selected row clears the range from the last click to it
  await cells.nth(2).click({ modifiers: ['Shift'] })
  await expect(page.locator('.bulk-count')).toContainText('1 selected')
})

test('the keyboard cursor follows a click', async ({ page }) => {
  await open(page)
  const rows = page.locator('[data-torrent]')
  const third = await rows.nth(2).getAttribute('data-torrent')
  const fourth = await rows.nth(3).getAttribute('data-torrent')
  await rows.nth(2).click()
  await page.keyboard.press('Escape') // close the detail
  await expect(page.locator(`[data-torrent="${third}"]`)).toHaveClass(/cursor/)
  await page.keyboard.press('j')
  await expect(page.locator(`[data-torrent="${fourth}"]`)).toHaveClass(/cursor/)
})

test('a row shortcut on a cursor scrolled out of view scrolls back instead of acting', async ({ page }) => {
  await page.setViewportSize({ width: 1440, height: 500 })
  await open(page)
  await page.keyboard.press('j') // cursor on the first row
  const first = await page.locator('[data-torrent]').first().getAttribute('data-torrent')
  await expect(page.locator(`[data-torrent="${first}"]`)).toHaveClass(/cursor/)
  const list = page.locator('[data-list]')
  await list.evaluate((el) => (el.scrollTop = el.scrollHeight))
  await expect.poll(() => list.evaluate((el) => el.scrollTop)).toBeGreaterThan(500)

  // the scroll event has re-rendered the slice: the cursor row is virtualized away
  await expect(page.locator(`[data-torrent="${first}"]`)).toHaveCount(0)

  await page.keyboard.press('x')
  await expect(page.locator('.bulkbar')).toHaveCount(0) // nothing selected
  await expect.poll(() => list.evaluate((el) => el.scrollTop)).toBeLessThan(50) // cursor revealed
  await page.keyboard.press('x')
  await expect(page.locator('.bulk-count')).toContainText('1 selected')
})

test('j past the rendered slice scrolls the virtualized list', async ({ page }) => {
  await page.setViewportSize({ width: 1440, height: 500 })
  await open(page)
  for (let i = 0; i < 30; i++) await page.keyboard.press('j')
  const cur = page.locator('[data-torrent].cursor')
  await expect(cur).toBeInViewport()
})

test('a bulk action with failures raises one summary toast', async ({ page }) => {
  await page.route(/\/api\/torrents\/[^/]+\/stop$/, (route) =>
    route.fulfill({ status: 503, json: { ok: false, error: { code: 'rtorrent_unreachable', message: 'rtorrent unreachable' } } }),
  )
  await open(page)
  const cells = page.locator('[data-torrent] .selcell')
  await cells.nth(0).click()
  await cells.nth(2).click({ modifiers: ['Shift'] })
  await page.locator('.bulkbar').getByRole('button', { name: /STOP/ }).click()
  await expect(page.getByText("Couldn't stop 3 torrents: rtorrent unreachable")).toBeVisible()
  await expect(page.locator('[data-sonner-toast]')).toHaveCount(1)
})

test('ADD is a disabled button until there is something to add', async ({ page }) => {
  await open(page)
  await page.keyboard.press('a')
  const add = page.getByRole('dialog').getByRole('button', { name: /^ADD/ })
  await expect(add).toBeDisabled()
})

test('rtorrent down: banner over the list, and an empty list says why', async ({ page }) => {
  // the mock never goes down; inject the server's status frame instead
  await page.route('/api/events', async (route) => {
    await route.fulfill({
      status: 200,
      headers: { 'Content-Type': 'text/event-stream', 'Cache-Control': 'no-cache' },
      body: 'event: status\ndata: {"rtorrent":"unreachable"}\n\n',
    })
  })
  await page.emulateMedia({ colorScheme: 'dark' })
  await page.goto('/')
  await expect(page.getByText('rtorrent is unreachable · waiting for the first snapshot')).toBeVisible()
  // the stream keeps closing and reopening without data: the banner still comes
  await expect(page.locator('.conn-banner')).toBeVisible({ timeout: 8000 })
})

test('an errored torrent alert: keyboard jump keeps focus in the dialog', async ({ page }) => {
  await open(page)
  await page.locator('.searchbar input').fill(hashOf(22))
  await row(page, 22).click()
  await page.locator('.rd-alert-go').focus()
  await page.keyboard.press('Enter')
  await expect(page.locator('.rd-tab.on')).toBeFocused()
})
