import { expect, test, expectPaused, expectPlaying, getAudio, horizontalOverflow } from '../fixtures'

test('local gateway: mobile search → switch tracks → pause and resume', async ({ page }) => {
  const searches: string[] = []
  page.on('request', request => {
    const url = new URL(request.url())
    if (url.pathname === '/api/cloudsearch') searches.push(url.searchParams.get('type') || '')
    if (url.pathname === '/api/sonic/search/nexus') searches.push('song')
  })
  await page.goto('/#/search?q=sonic')
  const results = page.getByTestId('search-song-results')
  const toggle = page.locator('.miniplayer-root').getByTestId('player-toggle')
  for (const [id, duration] of [['syn-440hz', 12], ['syn-528hz', 10]] as const) {
    const row = results.getByTestId(`song-row-${id}`)
    await expect(row).toBeVisible()
    const media = page.waitForResponse(response => {
      const url = new URL(response.url())
      return response.request().resourceType() === 'media' && url.pathname === '/api/music/stream' &&
        url.searchParams.get('id') === id && url.searchParams.get('source') === 'synthetic'
    })
    await row.click()
    const response = await media
    expect(response.status()).toBe(206)
    expect(response.headers()['x-sonic-provider']).toBe('synthetic')
    await expectPlaying(page)
    const audio = await getAudio(page)
    expect(audio?.src).toBe(response.url())
    expect(audio?.duration).toBeCloseTo(duration)
    expect(await horizontalOverflow(page)).toBeLessThanOrEqual(1)
  }
  await expect(page.getByRole('alert')).toHaveCount(0)
  expect(searches).toEqual(['song'])
  await toggle.click()
  await expectPaused(page)
  const position = (await getAudio(page))!.currentTime
  const tabs = page.locator('.mobile-search-tabs')
  const bounds = await tabs.boundingBox()
  await tabs.getByRole('button', { name: 'Playlists' }).click()
  // Only synthetic tracks are allowed; the NetEase-only playlist endpoint is unavailable.
  await expect(page.getByRole('alert')).toHaveCount(1)
  await expect(page.getByTestId('search-error')).toBeVisible()
  expect(await tabs.boundingBox()).toEqual(bounds)
  await tabs.getByRole('button', { name: 'Songs' }).click()
  await expect(results.getByTestId('song-row-syn-528hz')).toBeVisible()
  await expect(page.getByRole('alert')).toHaveCount(0)
  expect(await tabs.boundingBox()).toEqual(bounds)
  expect(searches).toEqual(['song', '1000'])
  await toggle.click()
  await expect.poll(async () => (await getAudio(page))!.currentTime).toBeGreaterThan(position + 0.4)
  await expect(page.getByRole('alert')).toHaveCount(0)
})
