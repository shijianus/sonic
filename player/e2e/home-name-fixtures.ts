import type { Page } from '@playwright/test'
import { expect } from './fixtures'

export const longTitle = '完整结果名称 Sonic acoustic collection with every word visible / ALongUnbrokenRecordingIdentifierThatMustWrap'
export const longArtist = 'Sonic International Orchestra / 完整演出者名称 / Guest Ensemble'

export async function mockHomeNames(page: Page) {
  await page.route(url => url.pathname === '/api/personalized', route => route.fulfill({ json: {
    result: [{ id: 7788, name: longTitle, picUrl: '', trackCount: 12, playCount: 1 }],
  } }))
  await page.route('**/api/personalized/mv**', route => route.fulfill({ json: {
    result: Array.from({ length: 4 }, (_, index) => ({ id: 8899 + index, name: longTitle,
      artistName: longArtist, artist: { name: longArtist }, picUrl: '', playCount: 1 })),
  } }))
}

export async function expectHomeNames(page: Page) {
  for (const [href, text] of [['#/playlist/7788', longTitle], ['#/mv-player/8899', longTitle], ['#/mv-player/8899', longArtist]]) {
    const label = page.locator(`a[href="${href}"] p`).filter({ hasText: text }).first()
    await label.scrollIntoViewIfNeeded()
    await expect(label).toHaveText(text)
    const layout = await label.evaluate(element => {
      const style = getComputedStyle(element)
      const clippers: string[] = []
      const rect = element.getBoundingClientRect()
      for (let parent = element.parentElement; parent && parent.tagName !== 'A'; parent = parent.parentElement) {
        const bounds = parent.getBoundingClientRect()
        if (getComputedStyle(parent).overflowY !== 'visible' && (rect.top < bounds.top - 1 || rect.bottom > bounds.bottom + 1)) clippers.push(parent.tagName)
      }
      return { whiteSpace: style.whiteSpace, textOverflow: style.textOverflow, lineClamp: style.webkitLineClamp,
        overflow: element.scrollWidth - element.clientWidth, clippers }
    })
    expect(layout.whiteSpace).not.toBe('nowrap')
    expect(layout.textOverflow).not.toBe('ellipsis')
    expect(['none', '']).toContain(layout.lineClamp)
    expect(layout.overflow).toBeLessThanOrEqual(1)
    expect(layout.clippers).toEqual([])
  }
}
