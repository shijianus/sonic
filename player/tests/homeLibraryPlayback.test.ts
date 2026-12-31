import { readFileSync } from 'node:fs'
import { dirname, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { computed, createApp, nextTick, reactive, ref, toRefs } from 'vue'
import { parse } from 'vue/compiler-sfc'
import ts from 'typescript'
import { createPinia, setActivePinia } from 'pinia'
import piniaPluginPersistedstate from 'pinia-plugin-persistedstate'
import type { Song } from '@/stores/interface'
import { useAudioStore } from '@/stores/modules/audio'
import { useLibraryStore } from '@/stores/modules/library'
import { songPlaybackSource, songSourceCandidates } from '@/utils/audioUtils'

vi.mock('@/stores/modules/recommend', () => ({ useRecommendStore: () => ({ recordEvent: vi.fn() }) }))
vi.mock('@/utils/sonicBlogBridge', () => ({ sonicBlogBridge: { broadcastTrack: vi.fn() } }))

function freshPinia() {
  const pinia = createPinia().use(piniaPluginPersistedstate)
  createApp({ render: () => null }).use(pinia)
  setActivePinia(pinia)
}

beforeEach(() => {
  localStorage.clear()
  freshPinia()
  vi.stubGlobal('fetch', vi.fn(async () => new Response(null, { status: 204 })))
})
afterEach(() => {
  vi.unstubAllGlobals()
  vi.restoreAllMocks()
})

const track = (id: Song['id']): Song => ({ id, name: `Song ${id}`, artist: 'Artist', duration: 90000 })

// Vitest 没有 Vue 编译插件；在内存执行首页 setup，保留真实播放 store，跳过挂载取数。
function loadBanner(page: string) {
  const file = resolve(dirname(fileURLToPath(import.meta.url)), '../src/pages', page)
  const { descriptor } = parse(readFileSync(file, 'utf8'), { filename: file })
  const { outputText } = ts.transpileModule(descriptor.scriptSetup!.content, {
    compilerOptions: { target: ts.ScriptTarget.ES2022, module: ts.ModuleKind.CommonJS },
  })
  const store = useAudioStore()
  const audio = document.createElement('audio')
  vi.spyOn(audio, 'play').mockResolvedValue(undefined)
  vi.spyOn(audio, 'load').mockImplementation(() => {})
  vi.spyOn(audio, 'pause').mockImplementation(() => {})
  store.audio.audio = audio
  const play = vi.spyOn(store, 'playSong')
  let finishA!: (result: { tracks: Song[] }) => void
  const fetchSimilar = vi.fn().mockReturnValueOnce(new Promise(resolve => { finishA = resolve }))
    .mockResolvedValueOnce({ tracks: [track(22)] })
  const show = vi.fn()
  const dependencies: Record<string, unknown> = {
    'vue-i18n': { useI18n: () => ({ t: (key: string) => key }) },
    '@vueuse/core': { usePreferredReducedMotion: () => ref('no-preference') },
    '@/stores/modules/global': { useGlobalStore: () => ({}) },
    '@/stores/modules/recommend': { useRecommendStore: () => ({ buildRequestHeaders: () => ({}) }) },
    '@/stores/modules/toast': { useToastStore: () => ({ show }) },
    '@/api/recommend': { fetchRecommendSimilar: fetchSimilar },
    '@/composables/usePlayActions': { usePlayActions: () => ({}) },
    '@/composables/useAudio': { useAudio: () => ({
      currentSong: computed(() => store.getCurrentSong), isPlaying: computed(() => store.getIsPlaying),
      setPlaylist: store.setPlaylist, play: store.playSong, addSongs: store.addSongs,
      beginDeferredPlayback: store.beginDeferredPlayback,
    }) },
  }
  const globals = { reactive, ref, computed, toRefs, watch: vi.fn(), onMounted: vi.fn(), useRouter: vi.fn() }
  const handler = new Function('require', 'exports', ...Object.keys(globals), `${outputText}\nreturn handlePlayBannerDirectly`)(
    (id: string) => dependencies[id] ?? {}, {}, ...Object.values(globals),
  )
  const click = (id: number): Promise<void> => handler({ targetType: 1, targetId: id, title: String(id) })
  return { store, audio, click, play, finishA, show }
}

describe.each(['index.vue', 'mobile/index.vue'])('首页推荐 %s', page => {
  it('A → B：迟到的 A 不改队列、媒体或提示；B 只追加且保留手动入队项', async () => {
    const { store, audio, click, play, finishA, show } = loadBanner(page)
    const a = click(1)
    await play.mock.results[0].value
    const b = click(2)
    const selected = store.audio.currentSong
    store.addSong(track(21))
    await Promise.all([b, play.mock.results[1].value])
    finishA({ tracks: [track(11)] })
    await a
    expect(store.audio.currentSong).toBe(selected)
    expect(store.audio.currentIndex).toBe(0)
    expect(store.audio.playlist.map(song => song.id)).toEqual([2, 21, 22])
    expect(store.audio.originalPlaylist.map(song => song.id)).toEqual([2, 21, 22])
    expect(new URL(audio.src).searchParams.get('id')).toBe('2')
    expect(show).toHaveBeenCalledOnce()
  })

  it('同 ID 的新队列也不接收旧推荐', async () => {
    const { store, click, play, finishA, show } = loadBanner(page)
    const a = click(1)
    await play.mock.results[0].value
    store.setPlaylist([track(3), track(1)], 1)
    finishA({ tracks: [track(11)] })
    await a
    expect(store.audio.playlist.map(song => song.id)).toEqual([3, 1])
    expect(store.audio.currentIndex).toBe(1)
    expect(show).not.toHaveBeenCalled()
  })
})

describe('收藏和自建歌单重新入队', () => {
  it('刷新后按已解析配对重建同源请求，保留候选，存储和同步队列不带原始地址或额外字段', async () => {
    const lib = useLibraryStore()
    const list = lib.createUserPlaylist('list')!
    const remote = 'https://cdn.invalid/file?signature=fixture'
    const song = {
      ...track('aggregate'), source: 'sonic', platform: 'tencent', platformId: 'Q123',
      cover: remote, url: remote, streamUrl: remote, extraKey: 'fixture',
      qualities: [{ level: 'standard', bitrate: '128', label: 'x', streamUrl: remote }],
      sources: [
        { platform: 'qq', platformId: 'qq:Q123', url: remote },
        { platform: 'kuwo', platformId: 'qq:mismatch' },
        { platform: 'qq', platformId: 'bad?signature=fixture' },
        { platform: 'kugou', platformId: 'hash', token: 'fixture' },
      ],
      resolvedSource: 'ncm', resolvedId: 'obsolete', resolvedPlatformId: 123,
    }
    lib.toggleLikeSong(song)
    lib.addSongToUserPlaylist(list.id, song)
    await nextTick()
    const raw = localStorage.getItem('library')!
    expect(raw).not.toMatch(/cdn\.invalid|fixture|signature|obsolete|mismatch|qualities|streamUrl|token|extraKey/)
    freshPinia()
    const restored = useLibraryStore()
    const liked = restored.toPlayableSongs()[0]
    const queued = restored.toPlayableSongsForUserPlaylist(list.id)[0]
    expect(liked.liked).toBe(true)
    for (const target of [liked, queued]) {
      expect(target).toMatchObject(track('aggregate'))
      expect(target.url).toBeUndefined()
      expect(songSourceCandidates(target)).toEqual([
        { platform: 'netease', platformId: '123' },
        { platform: 'qq', platformId: 'Q123' },
        { platform: 'kugou', platformId: 'hash' },
      ])
      await useAudioStore()._fetchAndApplyUrl(target)
      const url = new URL(target.url!, location.href)
      expect(url.origin).toBe(location.origin)
      expect(url.pathname).toBe('/api/music/stream')
      expect(url.searchParams.get('source')).toBe('netease')
      expect(url.searchParams.get('id')).toBe('123')
    }
  })

  it('收藏和自建歌单经同步还原后保留来源和完整音频限制，不同步临时地址', async () => {
    const { normalizeAccountMutation } = await import('../../functions/_lib/account/library')
    const lib = useLibraryStore()
    const list = lib.createUserPlaylist('list')!
    const song = {
      ...track('aggregate'), source: 'sonic', platform: 'qq', platformId: 'Q123',
      url: '/api/music/stream?id=Q123&source=qq&allowTrial=0&token=expired',
    }
    lib.toggleLikeSong(song)
    lib.addSongToUserPlaylist(list.id, song)
    const [liked, playlist] = normalizeAccountMutation({
      operationId: 'test-sync-1', baseVersion: 0, operations: [
        { type: 'upsert', collection: 'likedSongs', id: song.id, value: lib.likedSongs[0] },
        { type: 'upsert', collection: 'userPlaylists', id: list.id, value: lib.userPlaylists[0] },
      ],
    }).operations
    expect(JSON.stringify([liked, playlist])).not.toMatch(/expired|token|\/api\/music/)
    freshPinia()
    const restored = useLibraryStore()
    restored.applyPersistedNamespace({ likedSongs: [liked.value], userPlaylists: [playlist.value] })
    for (const saved of [restored.toPlayableSongs()[0], restored.toPlayableSongsForUserPlaylist(list.id)[0]]) {
      expect(songPlaybackSource(saved)).toEqual({ platform: 'qq', platformId: 'Q123' })
      await useAudioStore()._fetchAndApplyUrl(saved)
      expect(new URL(saved.url!, location.href).searchParams.get('allowTrial')).toBe('0')
    }
  })

  it('保留普通站内曲目封面与不含签名的封面图片', () => {
    const lib = useLibraryStore()
    const cover = '/api/music/cover?id=123&source=netease&size=300'
    const image = 'https://example.invalid/album.jpg?param=300y300'
    lib.toggleLikeSong({ ...track(1), cover })
    lib.toggleLikeSong({ ...track(2), cover: image })
    expect(lib.toPlayableSongs().map(item => item.cover)).toEqual([image, cover])
  })

  it('同源旧地址仅提取匹配的来源和 ID，丢弃签名及原始地址', () => {
    const lib = useLibraryStore()
    lib.toggleLikeSong({ ...track('mid'), url: '/api/music/stream?id=mid&source=qq&signature=fixture', cover: '/cover?key=fixture' })
    expect(songPlaybackSource(lib.toPlayableSongs()[0])).toEqual({ platform: 'qq', platformId: 'mid' })
    expect(localStorage.getItem('library')).not.toContain('fixture')
  })

  it('不把聚合数字 ID 或不匹配的来源猜成网易云 ID', () => {
    const lib = useLibraryStore()
    lib.toggleLikeSong({ ...track(777), source: 'sonic', sources: [{ platform: 'qq', platformId: 'kuwo:111' }] })
    expect(songPlaybackSource(lib.toPlayableSongs()[0])).toBeUndefined()
  })

  it('兼容无来源旧记录，不给本地音频附加网络映射或持久化 Blob 地址', () => {
    const lib = useLibraryStore()
    lib.applyPersistedNamespace({ likedSongs: [{ ...track(42), likedAt: 1, cover: 'song.jpg' }] })
    const local = { ...track('local_01'), isLocal: true, url: 'blob:local-file', cover: 'data:image/png;base64,AAAA' }
    lib.toggleLikeSong(local)
    const [file, legacy] = lib.toPlayableSongs()
    expect(file.isLocal).toBe(true)
    expect(file.sources).toBeUndefined()
    expect(file.cover).toBe(local.cover)
    expect(local.url).toBe('blob:local-file')
    expect(localStorage.getItem('library')).not.toContain('blob:')
    expect(legacy).toMatchObject({ id: 42, liked: true, cover: 'song.jpg' })
    expect(songPlaybackSource(legacy)).toEqual({ platform: 'netease', platformId: '42' })
  })
})
