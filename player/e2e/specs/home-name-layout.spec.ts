import { test, expect, horizontalOverflow } from '../fixtures'
import { mockHomeNames, expectHomeNames } from '../home-name-fixtures'

test('home artist cards display complete long names at tablet and desktop widths', async ({ page }, info) => {
  const name = 'Sonic International Ensemble / 完整歌手名称 / ALongUnbrokenArtistIdentifierThatMustWrap'
  await mockHomeNames(page)
  await page.route('**/api/top/artists**', route => route.fulfill({ json: {
    artists: Array.from({ length: 12 }, (_, index) => ({ id: 441 + index, name: index === 0 ? name : `Artist ${index + 1}`, picUrl: '' })),
  } }))
  for (const width of [820, 1024, 1440]) {
    await page.setViewportSize({ width, height: 900 })
    await page.goto('/#/')
    const card = page.locator('main a[href="#/artist/441"]')
    await card.scrollIntoViewIfNeeded()
    expect((await card.boundingBox())!.width).toBeGreaterThanOrEqual(96)
    const label = card.locator(':scope > span').last()
    await expect(label).toHaveText(name)
    const layout = await label.evaluate(element => {
      const style = getComputedStyle(element)
      return { whiteSpace: style.whiteSpace, textOverflow: style.textOverflow,
        width: element.clientWidth, scrollWidth: element.scrollWidth,
        height: element.clientHeight, scrollHeight: element.scrollHeight }
    })
    expect(layout.whiteSpace).not.toBe('nowrap')
    expect(layout.textOverflow).not.toBe('ellipsis')
    expect(layout.scrollWidth).toBeLessThanOrEqual(layout.width + 1)
    expect(layout.scrollHeight).toBeLessThanOrEqual(layout.height + 1)
    expect(await horizontalOverflow(page)).toBeLessThanOrEqual(1)
    await expectHomeNames(page)
    await page.screenshot({ path: info.outputPath(`home-artists-${width}.png`) })
  }
})
