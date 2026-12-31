import { expect, test, expectPaused, expectPlaying, getAudio, horizontalOverflow } from '../fixtures'

// Run the real Pages router, middleware, search index and byte-range endpoint.
// Only the project's synthetic catalog is enabled. No media response is intercepted.
test('local gateway: search → media GET → seek → resume', async ({ page }) => {
  const streams: string[] = []
  page.on('request', request => {
    const url = new URL(request.url())
    if (url.pathname === '/api/music/stream') streams.push(`${request.method()} ${request.resourceType()}`)
  })
  await page.goto('/#/search?q=sonic')
  const row = page.getByTestId('song-row-syn-chord')
  await expect(row).toBeVisible()
  const media = page.waitForResponse(response => response.request().resourceType() === 'media' &&
    new URL(response.url()).pathname === '/api/music/stream')
  await row.click()
  const response = await media
  const track = new URL(response.url())
  expect(track.origin).toBe(new URL(page.url()).origin)
  expect(track.searchParams.get('source')).toBe('synthetic')
  expect(track.searchParams.get('id')).toBe('syn-chord')
  expect(response.request().method()).toBe('GET')
  expect(response.request().headers().range).toMatch(/^bytes=0-/)
  expect(response.status()).toBe(206)
  expect(response.headers()['x-sonic-provider']).toBe('synthetic')
  expect(response.headers()['content-type']).toContain('audio/wav')
  expect(response.headers()['content-range']).toMatch(/^bytes 0-\d+\/240044$/)
  await expectPlaying(page)
  expect((await getAudio(page))?.duration).toBeCloseTo(15)
  expect(streams[0]).toBe('GET media')
  expect(streams.filter(req => req === 'GET fetch')).toHaveLength(0)
  await expect.poll(() => streams.filter(req => req === 'HEAD fetch').length).toBe(1)
  const toggle = page.getByTestId('player-toggle')
  await toggle.click()
  await expectPaused(page)
  await page.getByTestId('player-progress').click()
  await expect.poll(async () => (await getAudio(page))?.currentTime).toBeGreaterThan(6)
  await toggle.click()
  await expect.poll(async () => (await getAudio(page))?.currentTime).toBeGreaterThan(8)
  expect((await getAudio(page))?.paused).toBe(false)
  expect(await horizontalOverflow(page)).toBeLessThanOrEqual(1)
  await expect(page.getByRole('alert')).toHaveCount(0)
})

test('local gateway: probe on demand and resume the same recording at standard quality', async ({ page }, info) => {
  const probes: string[] = []
  page.on('request', request => {
    const url = new URL(request.url())
    if (url.pathname === '/api/music/stream' && request.resourceType() === 'fetch' && request.method() === 'GET') {
      probes.push(`${url.searchParams.get('quality')} ${request.headers().range}`)
    }
  })
  await page.goto('/#/search?q=sonic')
  await page.getByTestId('song-row-syn-chord').click()
  await expectPlaying(page)
  expect(probes).toEqual([])
  await page.locator('#footer-quality-btn').click()
  const menu = page.locator('#quality-menu-panel')
  const standard = menu.getByRole('radio', { name: /Standard.*WAV.*128 kbps/i })
  await expect(standard).toBeEnabled()
  expect(probes.sort()).toEqual(['128 bytes=0-0', '320 bytes=0-0', 'lossless bytes=0-0'])
  await expect(menu).toHaveCSS('opacity', '1')
  await page.screenshot({ path: info.outputPath('quality-menu.png') })
  expect(await menu.evaluate(el => el.scrollWidth - el.clientWidth)).toBeLessThanOrEqual(1)
  for (const option of await menu.getByRole('radio').all()) {
    const gap = await option.evaluate(el => el.lastElementChild!.getBoundingClientRect().left -
      el.firstElementChild!.getBoundingClientRect().right)
    expect(gap).toBeGreaterThanOrEqual(-1)
  }
  const position = (await getAudio(page))!.currentTime
  const switched = page.waitForResponse(response => response.request().resourceType() === 'media' &&
    new URL(response.url()).searchParams.get('br') === '128')
  await standard.click()
  const response = await switched
  expect(response.status()).toBe(206)
  expect(response.headers()['x-sonic-provider']).toBe('synthetic')
  expect(new URL(response.url()).searchParams.get('id')).toBe('syn-chord')
  await expect(menu).toHaveCount(0)
  await expect.poll(async () => (await getAudio(page))?.currentTime).toBeGreaterThan(position + 0.3)
  expect((await getAudio(page))?.src).toBe(response.url())
  expect(probes).toHaveLength(3)
})

test('local gateway: favorites keep the recording after a reload', async ({ page }) => {
  await page.goto('/#/search?q=sonic')
  const row = page.getByTestId('song-row-syn-chord')
  await row.hover()
  await row.getByRole('button', { name: 'Like', exact: true }).click()
  await page.getByRole('link', { name: 'Favorites' }).click()
  const title = page.getByRole('main').getByText('Sonic 和弦连续性测试曲 (A-Major)', { exact: true })
  await expect(title).toBeVisible()
  await page.reload()
  await expect(title).toBeVisible()
  expect(await title.evaluate(el => el.scrollWidth - el.clientWidth)).toBeLessThanOrEqual(1)
  const media = page.waitForResponse(response => response.request().resourceType() === 'media' &&
    new URL(response.url()).pathname === '/api/music/stream')
  await page.getByRole('main').getByRole('button', { name: 'Play', exact: true }).click()
  const response = await media
  expect(response.status()).toBe(206)
  expect(response.headers()['x-sonic-provider']).toBe('synthetic')
  expect(Object.fromEntries(new URL(response.url()).searchParams)).toMatchObject({
    source: 'synthetic', id: 'syn-chord', duration: '15',
  })
  await expectPlaying(page)
  expect((await getAudio(page))?.src).toBe(response.url())
  expect(await horizontalOverflow(page)).toBeLessThanOrEqual(1)
})

test('local gateway: import a WAV, reload the queue and play offline', async ({ page, request }) => {
  const wav = await request.get('/api/music/stream?source=synthetic&id=syn-440hz')
  expect(wav.headers()['content-type']).toContain('audio/wav')
  const streams: string[] = []
  page.on('request', req => {
    if (new URL(req.url()).pathname === '/api/music/stream') streams.push(req.url())
  })
  await page.goto('/#/local-music')
  await page.getByRole('main').locator('input[type=file]').setInputFiles({
    name: 'Local playback A4.wav', mimeType: 'audio/wav', buffer: await wav.body(),
  })
  await page.getByRole('main').getByText('Local playback A4', { exact: true }).click()
  await expectPlaying(page)
  const original = await getAudio(page)
  expect(original?.src).toMatch(/^blob:/)
  expect(original?.duration).toBeCloseTo(12)
  await page.reload()
  await expect(page.getByTestId('now-playing-title')).toHaveText('Local playback A4')
  await expectPaused(page)
  await page.getByTestId('player-toggle').click()
  await expectPlaying(page)
  const restored = await getAudio(page)
  expect(restored?.src).toMatch(/^blob:/)
  expect(restored?.src).not.toBe(original!.src)
  expect(restored?.duration).toBeCloseTo(12)
  expect(streams).toEqual([])
  await expect(page.locator('#footer-quality-btn')).toHaveCount(0)
  await expect(page.getByRole('alert')).toHaveCount(0)
  expect(await horizontalOverflow(page)).toBeLessThanOrEqual(1)
})

test('local gateway: nonzero media ranges, EOF and missing track are distinct', async ({ request }) => {
  const path = '/api/music/stream?source=synthetic&id=syn-chord'
  const slice = await request.get(path, { headers: { Range: 'bytes=120044-120059' } })
  expect(slice.status()).toBe(206)
  expect(slice.headers()['content-range']).toBe('bytes 120044-120059/240044')
  expect(await slice.body()).toHaveLength(16)
  const eof = await request.get(path, { headers: { Range: 'bytes=240044-' } })
  expect(eof.status()).toBe(416)
  expect(eof.headers()['content-range']).toBe('bytes */240044')
  const missing = await request.get('/api/music/stream?source=synthetic')
  expect(missing.status()).toBe(400)
  expect(missing.headers()['cache-control']).toBe('no-store')
  expect(await missing.json()).toMatchObject({ details: { code: 'MISSING_TRACK' } })
  const invalid = await request.get('/api/music/stream?target=not-a-media-url')
  expect(invalid.status()).toBe(400)
  expect(await invalid.json()).toMatchObject({ details: { code: 'INVALID_STREAM_TARGET' } })
})
