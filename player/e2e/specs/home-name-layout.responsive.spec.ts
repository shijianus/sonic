import { test, expect, horizontalOverflow } from '../fixtures'
import { mockHomeNames, expectHomeNames } from '../home-name-fixtures'

test('mobile home artist names wrap completely without widening the page', async ({ page }, info) => {
  const name = 'Sonic International Ensemble / 完整歌手名称 / ALongUnbrokenArtistIdentifier'
  await mockHomeNames(page)
  await page.route('**/api/top/artists**', route => route.fulfill({ json: {
    artists: [{ id: 441, name, picUrl: '' }, { id: 442, name: 'Second Artist', picUrl: '' }],
  } }))
  for (const width of [360, 390]) {
    await page.setViewportSize({ width, height: 844 })
    await page.goto('/#/')
    const label = page.locator('a[href="#/artist/441"] .artist-name')
    await label.scrollIntoViewIfNeeded()
    await expect(label).toHaveText(name)
    const layout = await label.evaluate(element => ({
      whiteSpace: getComputedStyle(element).whiteSpace,
      textOverflow: getComputedStyle(element).textOverflow,
      width: element.clientWidth, scrollWidth: element.scrollWidth,
      height: element.clientHeight, scrollHeight: element.scrollHeight,
    }))
    expect(layout.whiteSpace).not.toBe('nowrap')
    expect(layout.textOverflow).not.toBe('ellipsis')
    expect(layout.width).toBeGreaterThanOrEqual(96)
    expect(layout.scrollWidth).toBeLessThanOrEqual(layout.width + 1)
    expect(layout.scrollHeight).toBeLessThanOrEqual(layout.height + 1)
    expect(await horizontalOverflow(page)).toBeLessThanOrEqual(1)
    await expectHomeNames(page)
    await page.screenshot({ path: info.outputPath(`home-artists-${width}.png`) })
  }
})
