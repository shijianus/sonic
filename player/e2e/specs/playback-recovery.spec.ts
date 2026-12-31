import { test, expect, expectPlaying, getAudio, horizontalOverflow } from '../fixtures'
import { onRequest as serveStream } from '../../../functions/api/music/stream'

const env = {
  SONIC_ENV: 'test', SONIC_CONTENT_POLICY: 'strict-allowlist',
  SONIC_ALLOWED_SOURCES: 'synthetic', SONIC_ENABLE_SYNTHETIC_TEST_SOURCE: '1',
  SONIC_ENABLE_FREE_CROSS_MATCH: '0',
}

for (const failure of ['missing', 'stalled'] as const) {
  test(`playback recovery: ${failure} primary → verified gateway WAV`, async ({ page }) => {
    const title = 'Sonic 和弦连续性测试曲 (A-Major)'
    const tracks = [{
      platform: 'sonic', platformId: 'missing-id', title, artist: 'Sonic Acoustic Lab', duration: 15,
      streamUrl: '/api/music/stream?id=missing-id&source=synthetic',
      sources: [{ platform: 'synthetic', platformId: 'missing-id' }, { platform: 'synthetic', platformId: 'syn-chord' }],
    }]
    await page.route('**/api/sonic/search/smart?**', route => route.fulfill({ json: { data: { tracks, total: 1 } } }))
    const played: string[] = []
    let release!: () => void
    const held = new Promise<void>(resolve => { release = resolve })
    await page.route('**/api/music/stream?**', async route => {
      const req = route.request()
      const url = new URL(req.url())
      const isMedia = req.resourceType() === 'media'
      const id = url.searchParams.get('id')!
      if (isMedia) played.push(id)
      if (id === 'missing-id' && failure === 'stalled') {
        await held
        return route.abort().catch(() => {})
      }
      const request = new Request(url, { method: req.method(), headers: req.headers() })
      const response = await serveStream({ request, env })
      if (id === 'syn-chord' && isMedia) {
        expect(url.searchParams.get('source')).toBe('synthetic')
        expect(response.status).toBe(206)
        expect(response.headers.get('content-range')).toMatch(/^bytes 0-\d+\/240044$/)
      }
      await route.fulfill({
        status: response.status, headers: Object.fromEntries(response.headers),
        body: req.method() === 'HEAD' ? undefined : Buffer.from(await response.arrayBuffer()),
      })
    })
    try {
      await page.goto('/#/search?q=sonic')
      await page.getByTestId('song-row-missing-id').click()
      await expectPlaying(page)
      expect(played).toEqual(['missing-id', 'syn-chord'])
      expect((await getAudio(page))?.duration).toBeCloseTo(15)
      await expect(page.getByTestId('now-playing-title')).toHaveText(title)
      await expect(page.getByRole('alert')).toHaveCount(0)
      expect(await horizontalOverflow(page)).toBeLessThanOrEqual(1)
    } finally {
      release()
    }
  })
}

test('single source: a hung first media request gets one fresh standard-quality retry', async ({ page }) => {
  const requests: URL[] = []
  const held = Promise.withResolvers<void>()
  await page.route(url => url.pathname === '/api/music/stream' && url.searchParams.get('id') === '9001', async route => {
    if (route.request().resourceType() !== 'media') return route.fallback()
    requests.push(new URL(route.request().url()))
    if (requests.length > 1) return route.continue()
    await held.promise
    await route.abort().catch(() => {})
  })
  try {
    await page.goto('/#/search?q=sonic')
    await page.getByTestId('song-row-9001').click()
    await expectPlaying(page)
    expect(requests).toHaveLength(2)
    expect(requests[0].searchParams.has('nocache')).toBe(false)
    expect(Object.fromEntries(requests[1].searchParams)).toMatchObject({
      id: '9001', source: 'netease', quality: '128', nocache: '1',
    })
    expect((await getAudio(page))?.src).toBe(requests[1].href)
    await expect(page.getByRole('alert')).toHaveCount(0)
  } finally {
    held.resolve()
  }
})

test('homepage: use playable catalog entries before applying the card limit', async ({ page }) => {
  const blocked = Array.from({ length: 12 }, (_, i) => ({ id: 8100 + i, name: `Unavailable ${i}`, privilege: { st: -100, pl: 0 } }))
  const songs = Array.from({ length: 12 }, (_, i) => ({
    id: 8200 + i, name: `Acoustic Session ${i + 1} · A Major`, artists: [{ name: 'Sonic Acoustic Lab' }],
    privilege: { st: 0, pl: 128000 }, dt: 20000,
  }))
  await page.route('**/api/top/song?**', route => route.fulfill({ json: { data: [...blocked, ...songs] } }))
  await page.route('**/api/personalized/mv?**', async route => {
    await page.getByText(songs[0].name, { exact: true }).waitFor({ state: 'visible' })
    await route.fulfill({ json: { result: [] } })
  })
  await page.goto('/')
  await page.getByText(songs[0].name, { exact: true }).click()
  await expect(page.getByText('Unavailable 0', { exact: true })).toHaveCount(0)
  await expectPlaying(page)
  expect(new URL((await getAudio(page))!.src).searchParams.get('id')).toBe('8200')
  expect(await horizontalOverflow(page)).toBeLessThanOrEqual(1)
})
