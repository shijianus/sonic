import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { createPinia, setActivePinia } from 'pinia'
import type { Song } from '@/stores/interface'

vi.mock('@/stores/modules/recommend', () => ({ useRecommendStore: () => ({ recordEvent: vi.fn() }) }))

const song = (id: number): Song => ({
  id, name: `Track ${id}`, artist: 'Fixture', duration: 30000, url: `/api/music/stream?id=${id}`,
})

async function setup(track = song(1)) {
  const { useAudioStore } = await import('@/stores/modules/audio')
  const store = useAudioStore()
  const audio = document.createElement('audio')
  Object.defineProperties(audio, {
    paused: { configurable: true, value: false },
    readyState: { configurable: true, value: 2 },
    duration: { configurable: true, value: 30 },
  })
  const pause = vi.spyOn(audio, 'pause').mockImplementation(() => {})
  const play = vi.spyOn(audio, 'play').mockImplementation(async () => { audio.dispatchEvent(new Event('playing')) })
  vi.spyOn(audio, 'load').mockImplementation(() => {})
  store.audio.audio = audio
  store.setupAudioEvents()
  store.setPlaylist([track])
  return { store, audio, play, pause, track }
}

beforeEach(() => {
  vi.resetModules()
  setActivePinia(createPinia())
  vi.stubGlobal('fetch', vi.fn(async () => new Response(null, { status: 200, headers: { 'Content-Type': 'audio/wav' } })))
  vi.useFakeTimers()
})
afterEach(() => {
  vi.restoreAllMocks()
  vi.unstubAllGlobals()
  vi.useRealTimers()
})

describe('播放恢复', () => {
  it('先收音频再查元数据，播放中途断流且反复收到等待事件仍在 15 秒内退出', async () => {
    const { store, audio, pause } = await setup()
    await store.playSong()
    expect(fetch).not.toHaveBeenCalled()
    audio.dispatchEvent(new Event('loadedmetadata'))
    expect(fetch).toHaveBeenCalledWith('/api/music/stream?id=1', expect.objectContaining({ method: 'HEAD' }))
    audio.dispatchEvent(new Event('waiting'))
    await vi.advanceTimersByTimeAsync(10000)
    audio.dispatchEvent(new Event('stalled'))
    audio.dispatchEvent(new Event('canplay'))
    await vi.advanceTimersByTimeAsync(5000)
    expect(store.audio.isLoading).toBe(false)
    expect(store.audio.error).toBeTruthy()
    expect(pause).toHaveBeenCalledOnce()
    expect(audio.hasAttribute('src')).toBe(false)
  })

  it('play() 完成前已再次断流，仍有 15 秒缓冲期限', async () => {
    const { store, audio, play } = await setup()
    play.mockImplementationOnce(async () => {
      audio.dispatchEvent(new Event('playing'))
      audio.dispatchEvent(new Event('waiting'))
    })
    await store.playSong()
    expect(store.audio.isLoading).toBe(true)
    await vi.advanceTimersByTimeAsync(15000)
    expect(store.audio.isLoading).toBe(false)
    expect(store.audio.isPlaying).toBe(false)
    expect(store.audio.error).toBeTruthy()
  })

  it('读取本地文件时可取消，数据库暂时出错不会删除队列，重试后释放旧地址', async () => {
    const local = { ...song(1), isLocal: true, url: undefined }
    const { store, audio, play } = await setup(local)
    const revoke = vi.fn()
    vi.stubGlobal('URL', class extends URL {
      static createObjectURL() { return 'blob:restored' }
      static revokeObjectURL = revoke
    })
    const pending = Promise.withResolvers<Blob | null>()
    vi.spyOn(store, '_findBlobForSong').mockReturnValueOnce(pending.promise)
      .mockRejectedValueOnce(new Error('storage busy')).mockResolvedValueOnce(new Blob(['file']))
    const first = store.playSong()
    store.pause()
    pending.resolve(new Blob(['late']))
    await first
    expect(play).not.toHaveBeenCalled()
    expect(local.url).toBeUndefined()
    await store.playSong()
    expect(store.audio.error).toBeTruthy()
    expect(store.audio.playlist).toHaveLength(1)
    await store.retryCurrentSong()
    expect(audio.src).toBe('blob:restored')
    expect(store.audio.error).toBeNull()
    await store.playSong(song(2), 1, true)
    expect(revoke).toHaveBeenCalledWith('blob:restored')
    expect(store._isStaleBlobUrl(local)).toBe(true)
  })

  it('同一音源暂停后恢复，play() 挂起时仍可退出', async () => {
    const { store, audio, play } = await setup()
    await store.playSong()
    audio.currentTime = 6
    store.pause()
    play.mockImplementationOnce(() => new Promise(() => {}))
    store.resume()
    expect(store.audio.isLoading).toBe(true)
    await vi.advanceTimersByTimeAsync(15000)
    expect(store.audio.error).toBeTruthy()
    expect(store.audio.isLoading).toBe(false)
  })

  it('单源首包挂起时只刷新一次，使用标准音质并共享原来的 15 秒期限', async () => {
    const { store, audio, play } = await setup()
    Object.defineProperty(audio, 'readyState', { value: 0 })
    play.mockImplementation(() => new Promise(() => {}))
    void store.playSong()
    await vi.advanceTimersByTimeAsync(8000)
    expect(play).toHaveBeenCalledTimes(2)
    const params = new URL(audio.src).searchParams
    expect(params.get('quality')).toBe('128')
    expect(params.get('nocache')).toBe('1')
    expect(params.get('id')).toBe('1')
    await vi.advanceTimersByTimeAsync(7000)
    expect(store.audio.error).toBeTruthy()
    expect(store.audio.isLoading).toBe(false)
    expect(play).toHaveBeenCalledTimes(2)
  })

  it('同曲新对象替换队列不会解除起播期限', async () => {
    const { store, audio, play, track } = await setup()
    Object.defineProperty(audio, 'readyState', { value: 0 })
    play.mockImplementation(() => new Promise(() => {}))
    void store.playSong()
    await vi.advanceTimersByTimeAsync(3000)
    store.setPlaylist([{ ...track }])
    await vi.advanceTimersByTimeAsync(12000)
    expect(play).toHaveBeenCalledTimes(2)
    expect(store.audio.error).toBeTruthy()
    expect(store.audio.isLoading).toBe(false)
    expect(audio.hasAttribute('src')).toBe(false)
  })

  it('本地曲目未读完时连点下一首跳到第三首，迟到的文件不能覆盖当前选择', async () => {
    const { store, audio, track } = await setup()
    const local = { ...song(2), isLocal: true, url: 'blob:expired' }
    store.setPlaylist([track, local, song(3)])
    await store.playSong()
    const pending = Promise.withResolvers<Blob | null>()
    const read = vi.spyOn(store, '_findBlobForSong').mockReturnValue(pending.promise)
    store.nextSong()
    store.nextSong()
    pending.resolve(null)
    await vi.advanceTimersByTimeAsync(0)
    expect(read).toHaveBeenCalledOnce()
    expect(store.audio.currentIndex).toBe(2)
    expect(audio.src).toContain('id=3')
    expect(store.audio.playlist).toHaveLength(3)
    expect(store.audio.isPlaying).toBe(true)
  })

  it('本地读取挂起时停止旧音频，15 秒后允许重试而不删除曲目', async () => {
    const { store, audio, track } = await setup()
    const local = { ...song(2), isLocal: true, url: 'blob:expired' }
    store.setPlaylist([track, local])
    await store.playSong()
    const pending = Promise.withResolvers<Blob | null>()
    vi.spyOn(store, '_findBlobForSong').mockReturnValue(pending.promise)
    const loading = store.playSong(local, 1)
    expect(audio.hasAttribute('src')).toBe(false)
    await vi.advanceTimersByTimeAsync(15000)
    expect(store.audio.isLoading).toBe(false)
    expect(store.audio.error).toBeTruthy()
    expect(store.audio.currentIndex).toBe(1)
    pending.resolve(null)
    await loading
    expect(store.audio.playlist).toHaveLength(2)
    expect(fetch).not.toHaveBeenCalled()
  })

  it('撤销清空队列时的迟到播放结果不能把旧进度写到新歌', async () => {
    const { store, audio, play, track } = await setup()
    const pending = Promise.withResolvers<void>()
    play.mockReturnValueOnce(pending.promise)
    const restoring = store.restoreQueueSnapshot({
      playlist: [track], originalPlaylist: [track], currentSong: track, currentIndex: 0,
      currentTime: 8, wasPlaying: true,
    })
    await store.playSong(song(2), 1, true)
    pending.reject(new Error('interrupted'))
    await restoring
    expect(audio.src).toContain('id=2')
    expect(audio.currentTime).toBe(0)
  })

  it('播放失败后选中其他歌曲，从开头播放而非在旧进度重试', async () => {
    const { store, audio } = await setup()
    await store.playSong()
    audio.currentTime = 8
    store.audio.error = 'old failure'
    const next = song(2)
    store.setPlaylist([next])
    await store.playSong(next, 0)
    audio.dispatchEvent(new Event('loadedmetadata'))
    expect(audio.currentTime).toBe(0)
    expect(new URL(audio.src).searchParams.has('nocache')).toBe(false)
    expect(store.audio.error).toBeNull()
  })

  it('失败后插播新录音从零开始，保留原队列且不触发原录音重试', async () => {
    const { store, audio, track } = await setup()
    store.setPlaylist([track, song(3)])
    await store.playSong()
    audio.currentTime = 8
    store.audio.error = 'old failure'
    const retry = vi.spyOn(store, 'retryCurrentSong')
    await store.playAfterCurrent(song(2))
    audio.dispatchEvent(new Event('loadedmetadata'))
    expect(audio.src).toContain('id=2')
    expect(audio.currentTime).toBe(0)
    expect(retry).not.toHaveBeenCalled()
    expect(store.audio.playlist.map(item => item.id)).toEqual([1, 2, 3])
    expect(store.audio.currentIndex).toBe(1)
  })

  it('换歌时旧曲目的本地恢复失败不能移除同 ID 的在线记录', async () => {
    const { store } = await setup()
    const local = { ...song(1), isLocal: true, url: 'blob:missing' }
    const online = song(1)
    store.setPlaylist([online, local], 1)
    vi.spyOn(store, '_findBlobForSong').mockResolvedValue(null)
    await store.playSong(local, 1)
    expect(store.audio.playlist).toEqual([online])
    expect(store.audio.originalPlaylist).toEqual([online])
    expect(store.audio.currentSong).toBeNull()
  })

  it('多个无响应的候选源共用一次起播期限', async () => {
    const { store, play } = await setup({ ...song(1), sources: [
      { platform: 'netease', platformId: '1' }, { platform: 'qq', platformId: '2' },
    ] })
    play.mockImplementation(() => new Promise(() => {}))
    void store.playSong()
    await vi.advanceTimersByTimeAsync(7500)
    expect(play).toHaveBeenCalledTimes(2)
    expect(store.audio.currentSong?.url).toContain('source=qq')
    await vi.advanceTimersByTimeAsync(7500)
    expect(store.audio.isLoading).toBe(false)
    expect(store.audio.error).toBeTruthy()
  })

  it('换源后恢复原位置，短暂 playing 再断流不会无限刷新', async () => {
    const { store, audio, play } = await setup({ ...song(1), sources: [
      { platform: 'netease', platformId: '1' }, { platform: 'qq', platformId: '2' },
    ] })
    await store.playSong()
    audio.currentTime = 6
    audio.dispatchEvent(new Event('waiting'))
    await vi.advanceTimersByTimeAsync(7500)
    expect(play).toHaveBeenCalledTimes(2)
    audio.currentTime = 0
    audio.dispatchEvent(new Event('loadedmetadata'))
    expect(audio.currentTime).toBe(6)
    audio.dispatchEvent(new Event('waiting'))
    await vi.advanceTimersByTimeAsync(15000)
    expect(play).toHaveBeenCalledTimes(2)
    expect(store.audio.error).toBeTruthy()
  })

  it('旧的本地曲目读取失败不能清除新曲目或暂停播放器', async () => {
    const { store, audio, pause } = await setup({ ...song(1), isLocal: true, url: 'blob:old' })
    let finish!: (blob: Blob | null) => void
    vi.spyOn(store, '_findBlobForSong').mockImplementation(() => new Promise(resolve => { finish = resolve }))
    const old = store.restoreCurrentSongSource()
    const current = song(2)
    store.setPlaylist([current])
    await store.playSong()
    finish(null)
    await old
    expect(audio.src).toContain('id=2')
    expect(pause).not.toHaveBeenCalled()
    expect(store.audio.isPlaying).toBe(true)
  })

  it('从收藏恢复本地曲目不能请求网络或读取整个文件库', async () => {
    const { store, audio } = await setup({ ...song(1), isLocal: true, url: undefined })
    const { downloadedMusicDB, localMusicDB } = await import('@/utils/indexedDB')
    vi.stubGlobal('indexedDB', {})
    vi.spyOn(downloadedMusicDB, 'get').mockResolvedValue(undefined)
    vi.spyOn(localMusicDB, 'get').mockResolvedValue({ id: '1', file: new Blob(['local']) } as any)
    vi.stubGlobal('URL', class extends URL { static createObjectURL() { return 'blob:restored' } })
    await store.playSong()
    expect(localMusicDB.get).toHaveBeenCalledWith('1')
    expect(audio.src).toBe('blob:restored')
    expect(fetch).not.toHaveBeenCalled()
  })
})
