import { test, expect, horizontalOverflow } from '../fixtures'

test('artist search stays inside the panel at tablet and small desktop widths', async ({ page }, info) => {
  await page.route('**/api/artist/list**', route => route.fulfill({ json: { artists: [{ id: 41, name: 'Browse artist' }] } }))
  for (const width of [768, 820, 1024]) {
    await page.setViewportSize({ width, height: 900 })
    await page.goto('/#/artists')
    await expect(page.getByRole('link', { name: 'Browse artist' })).toBeVisible()
    const button = page.getByRole('main').getByRole('button', { name: 'Search', exact: true })
    await expect(button).toBeVisible()
    const reachableEdges = await button.evaluate(element => {
      const rect = element.getBoundingClientRect()
      const x = (rect.left + rect.right) / 2
      const y = (rect.top + rect.bottom) / 2
      // Probe the filled edges of the pill, excluding its intentionally rounded corners.
      return [[rect.left + 3, y], [rect.right - 3, y], [x, rect.top + 3], [x, rect.bottom - 3], [x, y]]
        .every(([x, y]) => element.contains(document.elementFromPoint(x, y)))
    })
    expect(reachableEdges, `Search button must remain fully reachable at ${width}px`).toBe(true)
    expect(await horizontalOverflow(page)).toBeLessThanOrEqual(1)
    await page.screenshot({ path: info.outputPath(`artists-search-${width}.png`) })
  }
})
