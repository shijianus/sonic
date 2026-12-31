import { afterEach, describe, expect, it, vi } from 'vitest'
import { buildProbeUrl, getCachedProbeResult, probeSongQualities } from '@/utils/qualityProbe'

const media = (total: number | '*') => new Response(null, {
  status: 206,
  headers: { 'Content-Type': 'audio/mpeg', 'Content-Length': '1', 'Content-Range': `bytes 0-0/${total}` },
})

afterEach(() => {
  vi.unstubAllGlobals()
  vi.useRealTimers()
})

describe('音质探测', () => {
  it('丢弃旧直链参数，并且不猜测未知的聚合编号', () => {
    const song = { id: 'qq:abc', url: '/api/music/stream?target=old&token=expired&nocache=1' }
    const url = new URL(buildProbeUrl(song, 'standard'), location.href)
    expect(Object.fromEntries(url.searchParams)).toEqual({ id: 'abc', source: 'qq', br: '128', quality: '128' })
    expect(() => buildProbeUrl({ id: 'aggregate' }, 'exhigh')).toThrow(/mapping/)
  })

  it('仅完整音频的探测不复用允许试听时的缓存或过期签名', async () => {
    const song = { id: 'qq:preview', duration: 180000 }
    vi.stubGlobal('fetch', vi.fn(async () => media(3000000)))
    await probeSongQualities(song)
    const full = { ...song, url: '/api/music/stream?id=preview&source=qq&allowTrial=0&token=expired' }
    expect(getCachedProbeResult(full)).toBeNull()
    const params = new URL(buildProbeUrl(full, 'standard'), location.href).searchParams
    expect(params.get('allowTrial')).toBe('0')
    expect(params.has('token')).toBe(false)
  })

  it('网络中断和总长未知的 206 不会把档位永久锁死', async () => {
    const song = { id: 'qq:abc', duration: 180000 }
    const fetchMock = vi.fn().mockRejectedValueOnce(new Error('offline'))
      .mockResolvedValueOnce(media('*')).mockResolvedValueOnce(media(3000000))
      .mockImplementation(async () => media(6000000))
    vi.stubGlobal('fetch', fetchMock)
    const result = await probeSongQualities(song)
    expect(result.exhigh.totalBytes).toBeNull()
    expect(getCachedProbeResult(song)).toBeNull()
    expect((await probeSongQualities(song)).standard.totalBytes).toBe(6000000)
    expect(fetchMock).toHaveBeenCalledTimes(6)
  })

  it('缓存按来源、ID 隔离并自动过期', async () => {
    vi.useFakeTimers()
    const song = { id: 'shared', platform: 'qq', platformId: '100' }
    const fetchMock = vi.fn(async () => media(3000000))
    vi.stubGlobal('fetch', fetchMock)
    const first = await probeSongQualities(song)
    expect(await probeSongQualities(song)).toBe(first)
    expect(fetchMock).toHaveBeenCalledTimes(3)
    expect(getCachedProbeResult({ ...song, platform: 'netease' })).toBeNull()
    expect(getCachedProbeResult({ ...song, resolvedSource: 'qq', resolvedId: '101' })).toBeNull()
    vi.advanceTimersByTime(300000)
    expect(getCachedProbeResult(song)).toBeNull()
  })
})
