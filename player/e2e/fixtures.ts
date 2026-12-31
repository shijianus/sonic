import { test as base, expect, type Page } from '@playwright/test'

/**
 * 所有 E2E 共用夹具：捕获未处理异常。
 * 单个用例允许出现预期的 console.warn/console.error（例如上游 403），
 * 但任何未捕获的页面异常都视为失败。
 */
export const test = base.extend<{ pageErrors: string[]; appLanguage: 'en' | 'zh' }>({
  appLanguage: ['en', { option: true }],
  context: async ({ context, baseURL }, use) => {
    if (!baseURL) throw new Error('E2E requires a local mock server base URL')
    const mockOrigin = new URL(baseURL).origin
    // Keep browser traffic on the mock server. Individual tests can fulfil their own fixtures.
    await context.route(
      url => (url.protocol === 'http:' || url.protocol === 'https:') && url.origin !== mockOrigin,
      route => route.abort('blockedbyclient')
    )
    await use(context)
  },
  // 应用默认 UI 语言是中文（main.ts 的显式产品默认），E2E 统一固定为英文，
  // 保证断言文本稳定且可读；这与语言切换功能本身无关。
  page: async ({ page, appLanguage }, use) => {
    await page.addInitScript(lang => {
      try {
        window.localStorage.setItem('global', JSON.stringify({ lang }))
      } catch {
        /* about:blank 等场景忽略 */
      }
    }, appLanguage)
    await use(page)
  },
  pageErrors: [async ({ page }, use) => {
    const errors: string[] = []
    const capture = (err: Error) => errors.push(String(err?.message || err))
    page.on('pageerror', capture)
    await use(errors)
    page.off('pageerror', capture)
    expect(errors, 'uncaught page errors').toEqual([])
  }, { auto: true }],
})

export { expect }

export interface AudioSnapshot {
  paused: boolean
  currentTime: number
  duration: number
  src: string
}

/** 读取真实 <audio> 元素状态，而不是只信 UI 文案 */
export async function getAudio(page: Page): Promise<AudioSnapshot | null> {
  return page.evaluate(() => {
    const el = document.querySelector<HTMLAudioElement>('#audioPlayer')
    if (!el) return null
    return {
      paused: el.paused,
      currentTime: el.currentTime,
      duration: Number.isFinite(el.duration) ? el.duration : 0,
      src: el.currentSrc || el.src || '',
    }
  })
}

export async function expectPlaying(page: Page): Promise<void> {
  await expect.poll(async () => (await getAudio(page))?.paused, { timeout: 20_000 }).toBe(false)
  await expect
    .poll(async () => (await getAudio(page))?.currentTime ?? 0, { timeout: 20_000 })
    .toBeGreaterThan(0.4)
}

export async function expectPaused(page: Page): Promise<void> {
  await expect.poll(async () => (await getAudio(page))?.paused, { timeout: 20_000 }).toBe(true)
}

/** 挂起实际的首个音频 GET；当前播放器不再先请求 /song/url/v1。 */
export async function holdTrackStream(page: Page, trackId: string) {
  let release!: () => void
  const gate = new Promise<void>(resolve => { release = resolve })
  let requested = false
  let delivered = false
  await page.route(url => url.pathname === '/api/music/stream' && url.searchParams.get('id') === trackId, async route => {
    if (route.request().resourceType() !== 'media' || requested) return route.fallback()
    requested = true
    const response = await route.fetch()
    expect(response.status()).toBe(206)
    expect(response.headers()['content-type']).toBe('audio/wav')
    await gate
    await route.fulfill({ response })
    delivered = true
  })
  return {
    waitForRequest: () => expect.poll(() => requested).toBe(true),
    release,
    async deliver() {
      release()
      await expect.poll(() => delivered).toBe(true)
    },
  }
}

/** 页面是否出现横向溢出（响应式基础检查） */
export async function horizontalOverflow(page: Page): Promise<number> {
  return page.evaluate(
    () => document.documentElement.scrollWidth - document.documentElement.clientWidth
  )
}
