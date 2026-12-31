import { test, expect } from '../fixtures'

test('late artist pages cannot replace the last filter selection', async ({ page }) => {
  let release!: () => void
  const gate = new Promise<void>(resolve => { release = resolve })
  let requested = false
  let delivered = false
  await page.route('**/api/artist/list**', async route => {
    const url = new URL(route.request().url())
    const old = url.searchParams.get('area') === '96'
    if (old) { requested = true; await gate }
    await route.fulfill({ json: { artists: [{ id: old ? 2 : 3, name: old ? 'Obsolete artist' : 'Latest artist' }] } })
    if (old) delivered = true
  })
  await page.goto('/#/artists')
  await expect(page.getByRole('link', { name: 'Latest artist' })).toBeVisible()
  const region = page.getByRole('group', { name: 'Region:', exact: true })
  try {
    await region.getByRole('button', { name: 'Western', exact: true }).click()
    await expect.poll(() => requested).toBe(true)
    await region.getByRole('button', { name: 'All', exact: true }).click()
    await expect(page.getByRole('link', { name: 'Latest artist' })).toBeVisible()
    release()
    await expect.poll(() => delivered).toBe(true)
    await expect(page.getByRole('link', { name: 'Obsolete artist' })).toHaveCount(0)
    await expect(page.getByRole('link', { name: 'Latest artist' })).toBeVisible()
  } finally { release() }
})

test('clearing artist search invalidates late artist and album responses', async ({ page }) => {
  let release!: () => void
  const gate = new Promise<void>(resolve => { release = resolve })
  let requests = 0
  let delivered = 0
  await page.route('**/api/artist/list**', route => route.fulfill({ json: { artists: [{ id: 41, name: 'Browse artist' }] } }))
  await page.route('**/api/cloudsearch?**', async route => {
    requests++
    await gate
    await route.fulfill({ json: { result: { artists: [{ id: 42, name: 'Late search artist' }], albums: [] } } })
    delivered++
  })
  await page.goto('/#/artists')
  const input = page.locator('main input').first()
  try {
    await input.fill('late search')
    await input.press('Enter')
    await expect.poll(() => requests).toBe(2)
    await input.fill('')
    await expect(page.getByRole('link', { name: 'Browse artist' })).toBeVisible()
    release()
    await expect.poll(() => delivered).toBe(2)
    await expect(page.getByRole('link', { name: 'Late search artist' })).toHaveCount(0)
  } finally { release() }
})
