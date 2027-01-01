import { test, expect, horizontalOverflow } from '../fixtures'

test('mobile artist search and return controls have names and complete the search flow', async ({ page }, info) => {
  let searches = 0
  await page.route('**/api/artist/list**', route => route.fulfill({ json: { artists: [{ id: 41, name: 'Browse artist' }] } }))
  await page.route('**/api/cloudsearch?**', route => {
    searches++
    return route.fulfill({ json: { result: {
      artists: [{ id: 42, name: 'Found artist' }], albums: [], artistCount: 1, albumCount: 0,
    } } })
  })
  for (const width of [360, 390]) {
    await page.setViewportSize({ width, height: 844 })
    await page.goto('/#/artists')
    await expect(page.getByRole('link', { name: 'Browse artist' })).toBeVisible()
    await page.getByRole('main').getByRole('textbox').fill('Found artist')
    await expect(page.getByRole('link', { name: 'Found artist' })).toBeVisible()
    const before = searches
    await page.getByRole('main').getByRole('button', { name: 'Search', exact: true }).click()
    await expect.poll(() => searches).toBeGreaterThanOrEqual(before + 2)
    await expect(page.getByRole('link', { name: 'Found artist' })).toBeVisible()
    await page.screenshot({ path: info.outputPath(`artists-search-${width}.png`) })
    await page.getByRole('main').getByRole('button', { name: 'Back to Browse', exact: true }).click()
    await expect(page.getByRole('link', { name: 'Browse artist' })).toBeVisible()
    expect(await horizontalOverflow(page)).toBeLessThanOrEqual(1)
  }
})
