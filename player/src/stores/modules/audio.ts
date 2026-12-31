/**
 * 音频播放器 Store
 * 核心模块：管理音频播放、播放列表、播放模式、音量等全部播放器状态
 */
import { defineStore } from 'pinia'
import type { SonicEventPayload } from '@/api/recommend'
import { Song, PlayMode, AudioStoreState } from '../interface'
import { useSettingsStore } from './settings'
import { useToastStore } from './toast'
import i18n from '@/languages'
import { downloadedMusicDB, localMusicDB } from '@/utils/indexedDB'
import { musicStreamUrl, normalizeGatewayQuality, requiresFullStream, samePlaybackSong, songPlaybackKey, songSourceCandidates, songPlaybackSource, songSourcePair, streamSourcePair } from '@/utils/audioUtils'
import { inspectGatewayHeaders, markStreamFailure, gatewayHealth } from '@/utils/gatewayHealth'
import { sonicBlogBridge } from '@/utils/sonicBlogBridge'
import { ListeningCoverage } from '@/utils/listeningCoverage'
import piniaPersistConfig from '../persist'

/** 全局 Audio 单例（整个应用只创建一个 HTMLAudioElement） */
let globalAudio: HTMLAudioElement | null = null
/** 标记事件是否已绑定，防止重复监听 */
let eventsBound = false
/** 标记当前播放歌曲是否已触发过下一首预加载，避免重复发起 */
let hasPreloadedNext = false
interface ListeningSession {
  songKey: string
  source: string
  coverage: ListeningCoverage
  started: boolean
  progressReported: boolean
}
let listeningSession: ListeningSession | null = null

let recommendStoreModule: Promise<typeof import('./recommend')> | undefined

function emitRecommendPlaybackEvent(payload: SonicEventPayload) {
  const modulePromise = (recommendStoreModule ??= import('./recommend'))
  modulePromise
    .then(({ useRecommendStore }) => {
      try {
        useRecommendStore().recordEvent(payload)
      } catch {}
    })
    .catch(() => {
      if (recommendStoreModule === modulePromise) recommendStoreModule = undefined
    })
}

type PlaybackErrorKind = 'network' | 'source' | 'copyright'

/** 将媒体错误/播放异常归类为网络、音源不可用或版权受限 */
export const classifyPlaybackError = (error?: MediaError | Error | null): PlaybackErrorKind => {
  if (typeof navigator !== 'undefined' && navigator.onLine === false) return 'network'
  const mediaError = error as MediaError | null
  if (mediaError && typeof mediaError.code === 'number') {
    if (mediaError.code === 2) return 'network'
    // MEDIA_ERR_SRC_NOT_SUPPORTED also covers invalid MIME types and undecodable audio.
    if (mediaError.code === 3 || mediaError.code === 4) return 'source'
  }
  const msg = String((error as Error | null)?.message || '').toLowerCase()
  if (msg.includes('network') || msg.includes('fetch') || msg.includes('timeout') || msg.includes('offline')) {
    return 'network'
  }
  if (msg.includes('403') || msg.includes('copyright') || msg.includes('版权')) {
    return 'copyright'
  }
  return 'source'
}

let lastPlaybackToastId: number | null = null
let lastPlaybackToastKey = ''
let lastPlaybackToastAt = 0
interface QualitySwitch {
  controller: AbortController
  song: Song
  previousSource: string
  position: number
  resumePlayback: boolean
}
let activeQualitySwitch: QualitySwitch | null = null
/** 只保留当前文件，队列中的旧地址在再次播放时按 ID 恢复。 */
let restoredBlobUrl: string | undefined
function releaseRestoredBlob() {
  if (!restoredBlobUrl) return
  URL.revokeObjectURL(restoredBlobUrl)
  restoredBlobUrl = undefined
}
/** 播放操作代次：新的切歌/重试会使旧的异步结果失效 */
let playbackGeneration = 0
let deferredPlaybackIntent: symbol | undefined
let localRead: AbortController | undefined
const metadataControllers = new Set<AbortController>()
const advancePlaybackGeneration = () => {
  playbackGeneration += 1
  localRead?.abort()
  clearStartupWatchdog()
  songUrlRequestVersions.clear()
  deferredPlaybackIntent = undefined
  const cancelledQualitySwitch = activeQualitySwitch
  activeQualitySwitch = null
  cancelledQualitySwitch?.controller.abort()
  for (const controller of metadataControllers) controller.abort()
  metadataControllers.clear()
  return playbackGeneration
}
/** 起播看门狗：上游返回响应头后挂起不发送音频时，媒体元素不会触发 error，需主动收敛错误态 */
let startupWatchdog: ReturnType<typeof setTimeout> | null = null
const STARTUP_WATCHDOG_MS = 15000

const clearStartupWatchdog = () => {
  if (startupWatchdog !== null) {
    clearTimeout(startupWatchdog)
    startupWatchdog = null
  }
}

let startupDeadline = 0
const armStartupWatchdog = (onTimeout: () => void, timeoutMs: number) => {
  clearStartupWatchdog()
  startupWatchdog = setTimeout(() => {
    startupWatchdog = null
    onTimeout()
  }, timeoutMs)
}
/** 同一首歌曲、同一来源的播放地址请求共享结果，避免切歌预加载重复请求 */
const pendingUrlRequests = new Map<string, { promise: Promise<string>; generation: number; version: number }>()
const songUrlRequestVersions = new Map<string, number>()
const streamMetadataProbes = new WeakMap<Song, { url: string; generation: number; promise: Promise<void> }>()
// 旧调用可继续传 ID；列表操作传完整曲目，避免命中同编号的其他音源。
const queueIndex = (songs: Song[], target: Song | Song['id']) => songs.findIndex(song =>
  typeof target === 'object' ? samePlaybackSong(song, target) : song.id === target
)

// 保留站内直接托管的音频；外站地址仍需由同源网关解析。
function isHostedAudio(value?: string): boolean {
  if (!value) return false
  try {
    const url = new URL(value, window.location.href)
    return url.origin === window.location.origin && !url.pathname.startsWith('/api/') &&
      /\.(?:mp3|m4a|aac|flac|ogg|opus|wav|webm)$/i.test(url.pathname)
  } catch {
    return false
  }
}

function listeningFor(song: Song | null, audio: HTMLAudioElement | null): ListeningSession | null {
  if (!song || song.isLocal || !audio || !listeningSession) return null
  if (listeningSession.songKey !== songPlaybackKey(song) || listeningSession.source !== audio.src ||
      (audio.currentSrc && audio.currentSrc !== listeningSession.source)) return null
  return listeningSession
}

function bindListeningSource(song: Song | null, audio: HTMLAudioElement) {
  if (!song || song.isLocal || !audio.src) {
    listeningSession = null
    return
  }
  const songKey = songPlaybackKey(song)
  if (listeningSession?.songKey === songKey) listeningSession.source = audio.src
  else listeningSession = { songKey, source: audio.src, coverage: new ListeningCoverage(), started: false, progressReported: false }
}
/** 仅对已验证来源进行有限次数的重试，绝不猜测跨平台 ID */
const MAX_SOURCE_RETRIES = 4
const sourceRetryLimit = (song: Song) => {
  const count = songSourceCandidates(song).length
  // 单源只刷新一次，多源不回到已经失败的平台。
  return count === 1 ? 1 : Math.max(0, Math.min(MAX_SOURCE_RETRIES, count - 1))
}
/** 同一次媒体错误还会拒绝 play()，只由媒体监听器负责换源和诊断。 */
let mediaFailureGeneration = -1
let gatewayFailure: { generation: number; url: string; status: number; headers: Headers } | undefined

const invalidGatewayResponse = ({ status, headers }: Pick<Response, 'status' | 'headers'>) =>
  status === 401 || (status === 200 && /text\/html|application\/json/i.test(headers.get('content-type') || ''))

/** 获取 Audio 单例（懒初始化） */
const getAudioSingleton = (): HTMLAudioElement => {
  if (!globalAudio) {
    const audio = new Audio()
    globalAudio = audio
    // 允许跨域，以便 AudioContext 进行音频可视化分析
    audio.crossOrigin = 'anonymous'
    audio.id = 'audioPlayer'
    if (typeof document !== 'undefined') {
      const attachAudio = () => {
        if (!document.getElementById('audioPlayer') && document.body) {
          document.body.appendChild(audio)
        }
      }
      if (document.body) {
        attachAudio()
      } else {
        document.addEventListener('DOMContentLoaded', attachAudio, { once: true })
      }
    }
    if (typeof window !== 'undefined') {
      ;(window as any).__audioPlayer = globalAudio
      ;(window as any).__sonicAudio = globalAudio
    }
  }
  return globalAudio
}

/**
 * Fisher-Yates 洗牌算法 —— 随机打乱数组
 * @param array 待打乱的数组
 * @returns 打乱后的新数组（不修改原数组）
 */
const shuffleArray = <T>(array: T[]): T[] => {
  const shuffled = [...array]
  for (let i = shuffled.length - 1; i > 0; i--) {
    const j = Math.floor(Math.random() * (i + 1))
    ;[shuffled[i], shuffled[j]] = [shuffled[j], shuffled[i]]
  }
  return shuffled
}

export const useAudioStore = defineStore('audio', {
  state: (): AudioStoreState => ({
    // 全局计数器
    count: 0,
    // 音频播放器状态
    audio: {
      // 音频实例
      audio: null,
      // 是否正在播放
      isPlaying: false,
      // 是否已暂停
      isPaused: false,
      // 是否正在加载
      isLoading: false,
      sourceRetries: 0,
      // 当前播放的歌曲
      currentSong: null,
      // 当前歌曲在播放列表中的索引
      currentIndex: -1,
      // 当前播放列表
      playlist: [] as Song[],
      // 原始播放列表（用于随机模式恢复）
      originalPlaylist: [],
      // 播放模式（列表循环/单曲循环/随机播放）
      playMode: PlayMode.LIST,
      // 音量大小（0-1）
      volume: 1,
      // 是否静音
      isMuted: false,
      // 当前播放时间（秒）
      currentTime: 0,
      // 歌曲总时长（秒）
      duration: 0,
      // 播放历史记录
      playHistory: [],
      // 错误信息
      error: null,
      // 记录静音前的音量
      previousVolume: 1,
    },
  }),

  getters: {
    // 获取当前播放的歌曲
    getCurrentSong: (state): Song | null => state.audio.currentSong,
    // 获取播放状态
    getIsPlaying: (state): boolean => state.audio.isPlaying,
    // 获取播放列表
    getPlaylist: (state): Song[] => state.audio.playlist,
    // 获取播放模式
    getPlayMode: (state): PlayMode => state.audio.playMode,
    // 获取音量
    getVolume: (state): number => state.audio.volume,
    // 获取是否静音
    getIsMuted: (state): boolean => state.audio.isMuted,
    // 获取当前播放时间
    getCurrentTime: (state): number => state.audio.currentTime,
    // 获取歌曲总时长
    getDuration: (state): number => state.audio.duration,
    // 获取播放进度百分比
    getProgress: (state): number => {
      return state.audio.duration > 0 ? (state.audio.currentTime / state.audio.duration) * 100 : 0
    },

    // 检查是否有下一首/上一首
    hasNext: (state): boolean => {
      if (state.audio.playMode === PlayMode.SINGLE) return true
      return state.audio.currentIndex < state.audio.playlist.length - 1
    },
    hasPrevious: (state): boolean => {
      if (state.audio.playMode === PlayMode.SINGLE) return true
      return state.audio.currentIndex > 0
    },
  },

  actions: {
    // 初始化音频播放器
    initAudio() {
      if (!this.audio.audio) {
        this.audio.audio = getAudioSingleton()
        this.setupAudioEvents()
        sonicBlogBridge.init()
        sonicBlogBridge.onCommand((cmd) => {
          if (cmd.action === 'SEEK' && typeof cmd.currentTime === 'number') {
            this.setCurrentTime(cmd.currentTime)
          } else if (cmd.action === 'PLAY') {
            if (this.audio.audio?.paused) {
              this.resume()
            }
          } else if (cmd.action === 'PAUSE') {
            this.pause()
          }
        })
        // 如果有歌曲的情况下
        if (this.audio.playlist.length > 0) {
          const index =
            typeof this.audio.currentIndex === 'number' &&
            this.audio.currentIndex >= 0 &&
            this.audio.currentIndex < this.audio.playlist.length
              ? this.audio.currentIndex
              : 0
          this.audio.currentIndex = index
          this.audio.currentSong = this.audio.playlist[index]
          // 恢复队列不设置网络 src，浏览器即使不调用 load() 也可能预取并触发错误重试。
          if (this._isStaleBlobUrl(this.audio.currentSong)) {
            this.restoreCurrentSongSource()
          }
        }
      }
    },

    /** blob: URL 仅在创建它的页面会话内有效；未重建过的视为失效 */
    _isStaleBlobUrl(song?: Song | null): boolean {
      return Boolean(song && (
        (song.isLocal && !song.url) ||
        (song.url?.startsWith('blob:') && restoredBlobUrl !== song.url)
      ))
    },

    /** 按歌曲 id 从下载库/本地音乐库取回原始 Blob */
    async _findBlobForSong(song: Song): Promise<Blob | null> {
      if (typeof indexedDB === 'undefined') throw new Error('Local storage unavailable')
      const id = String(song.id)
      let downloadFailed = false
      try {
        const downloaded = await downloadedMusicDB.get(song.id)
        if (downloaded?.file) return downloaded.file
        // 旧版本下载记录的键可能是数字，持久化队列中的同一个 ID 则是字符串。
        if (String(Number(id)) === id && Number.isSafeInteger(Number(id))) {
          const alternate = await downloadedMusicDB.get(typeof song.id === 'number' ? id : Number(id))
          if (alternate?.file) return alternate.file
        }
      } catch {
        downloadFailed = true
      }
      const local = await localMusicDB.get(id)
      if (!local?.file && downloadFailed) throw new Error('Download storage unavailable')
      return local?.file ?? null
    },

    /** 只有确认文件不存在才从队列移除；超时和临时读取错误允许原地重试。 */
    async _restoreBlobUrlForSong(song: Song): Promise<boolean> {
      if (!this._isStaleBlobUrl(song)) return true
      const generation = playbackGeneration
      const previousUrl = song.url
      localRead?.abort()
      const controller = new AbortController()
      localRead = controller
      const timer = setTimeout(() => controller.abort(), STARTUP_WATCHDOG_MS)
      try {
        const cancelled = new Promise<never>((_, reject) => {
          controller.signal.addEventListener('abort', () => reject(controller.signal.reason), { once: true })
        })
        const blob = await Promise.race([this._findBlobForSong(song), cancelled])
        if (generation !== playbackGeneration || controller.signal.aborted || song.url !== previousUrl) return false
        if (!blob) {
          this._handleMissingLocalFile(song)
          return false
        }
        const newUrl = URL.createObjectURL(blob)
        const matches = (item: Song) => item.url === previousUrl && String(item.id) === String(song.id) &&
          (!!previousUrl || item.isLocal)
        for (const item of [this.audio.currentSong, ...this.audio.playlist, ...this.audio.originalPlaylist, song]) {
          if (item && matches(item)) {
            item.url = newUrl
            item.isLocal = true
          }
        }
        releaseRestoredBlob()
        restoredBlobUrl = newUrl
        return true
      } catch {
        if (generation === playbackGeneration && localRead === controller && this.audio.isLoading) {
          this._reportPlaybackError(null, i18n.global.t('player.playbackError.localRead'))
        }
        return false
      } finally {
        clearTimeout(timer)
        if (localRead === controller) localRead = undefined
      }
    },

    /** 恢复持久化的当前歌曲；blob 源失效时重建，取不到则清除 */
    async restoreCurrentSongSource() {
      const song = this.audio.currentSong
      if (!song || !this._isStaleBlobUrl(song)) return
      const generation = playbackGeneration
      const restored = await this._restoreBlobUrlForSong(song)
      if (!restored || generation !== playbackGeneration || this.audio.currentSong !== song) return
      if (this.audio.audio && song.url) {
        this.audio.audio.src = song.url
        this.audio.audio.load()
      }
    },

    /** 本地/下载文件已被删除或 IndexedDB 不可用 */
    _handleMissingLocalFile(song: Song) {
      this.audio.isPlaying = false
      this.audio.isLoading = false
      if (this.audio.audio) {
        this.audio.audio.pause()
        this.audio.audio.removeAttribute('src')
        this.audio.audio.load()
      }
      const idx = queueIndex(this.audio.playlist, song)
      if (idx !== -1) {
        this.audio.playlist.splice(idx, 1)
        if (idx < this.audio.currentIndex) this.audio.currentIndex -= 1
      }
      const originalIndex = queueIndex(this.audio.originalPlaylist, song)
      if (originalIndex !== -1) this.audio.originalPlaylist.splice(originalIndex, 1)
      if (samePlaybackSong(song, this.audio.currentSong)) {
        this.audio.currentSong = null
        this.audio.currentIndex = -1
      }
      useToastStore().show({
        message: i18n.global.t('player.localFileMissing'),
        type: 'warning',
        duration: 6000,
      })
    },

    // 设置音频事件监听
    setupAudioEvents() {
      if (!this.audio.audio) return
      if (eventsBound) return

      const audio = this.audio.audio

      // play 仅代表浏览器收到了请求，真正起播以 playing 为准。
      audio.addEventListener('play', () => {
        if (audio.paused || (activeQualitySwitch && !activeQualitySwitch.resumePlayback)) return
        this.audio.isPaused = false
        this.audio.error = null
        this._dismissPlaybackErrorToast()
        if (gatewayHealth.statusKind === 'track-fail') {
          gatewayHealth.statusKind = gatewayHealth.degraded ? 'degraded' : 'normal'
          gatewayHealth.message = gatewayHealth.degraded
            ? '边缘降级模式 · 本地解析引擎重连中，当前由 Cloudflare 边缘提供检索与歌词'
            : ''
        }
      })

      // 播放暂停
      audio.addEventListener('pause', () => {
        // 切歌时旧 src 的 pause 可能排在新 play() 之后。
        if (audio.paused && !audio.error && !this.audio._isWaiting) {
          this.audio.isPlaying = false
          this.audio.isPaused = true
          clearStartupWatchdog()
          sonicBlogBridge.broadcastPlayback({
            isPlaying: false,
            currentTime: audio.currentTime || 0,
            duration: audio.duration || 0,
            volume: audio.volume,
            playbackRate: audio.playbackRate,
          })
        }
      })

      // 播放结束
      audio.addEventListener('ended', () => {
        if (activeQualitySwitch) return
        this.audio.isPlaying = false
        this.audio._isWaiting = false
        clearStartupWatchdog()
        this.handleSongEnd()
      })

      audio.addEventListener('loadstart', () => {
        if (!audio.paused) this.audio.isLoading = true
      })

      // 等媒体 GET 收到可解码的数据再取元信息，避免 HEAD 抢先触发第二次上游解析。
      audio.addEventListener('loadedmetadata', () => {
        const song = this.audio.currentSong
        if (!activeQualitySwitch && song && musicStreamUrl(song.url)?.href === audio.src) {
          void this._probeStreamMetadata(song)
        }
      })

      audio.addEventListener('canplay', () => {
        this.audio.duration = audio.duration || 0
      })

      // 起播、拖动进度和续播都可能耗尽缓冲。重复事件不能无限推迟截止时间。
      const onBuffering = () => {
        const song = this.audio.currentSong
        if (!song || activeQualitySwitch || audio.paused || audio.ended || audio.readyState >= 3) return
        this.audio._isWaiting = true
        this.audio.isLoading = true
        if (startupWatchdog === null) this._armStartupWatchdog(playbackGeneration, song.id)
      }
      audio.addEventListener('waiting', onBuffering)
      audio.addEventListener('stalled', onBuffering)

      // 实际开始播放（缓冲恢复后也会触发）
      audio.addEventListener('playing', () => {
        if (activeQualitySwitch && !activeQualitySwitch.resumePlayback) return
        clearStartupWatchdog()
        startupDeadline = 0
        gatewayFailure = undefined
        // playing 可能只播放了一个缓冲片段，不能重置这次选曲的重试上限。
        this.audio._isWaiting = false
        if (!activeQualitySwitch) this.audio.isLoading = false
        this.audio.isPlaying = true
        this.audio.isPaused = false

        sonicBlogBridge.broadcastPlayback({
          isPlaying: true,
          currentTime: audio.currentTime || 0,
          duration: audio.duration || 0,
          volume: audio.volume,
          playbackRate: audio.playbackRate,
        })

        const s = this.audio.currentSong
        const listening = listeningFor(s, audio)
        if (s && listening && !listening.started && s.streamType !== 'trial') {
          listening.started = true
          const durSec = Math.round(
            audio.duration || (s.duration ? s.duration / 1000 : 0)
          )
          emitRecommendPlaybackEvent({
            type: 'play_start',
            track: {
              id: s.id,
              title: s.name,
              artist: s.artist,
              album: s.album,
              duration: durSec > 0 ? durSec : undefined,
              cover: s.cover,
              streamType: s.streamType,
            },
          })
        }
      })

      // 时间更新
      audio.addEventListener('timeupdate', () => {
        const cur = audio.currentTime || 0
        this.audio.currentTime = cur
        const dur = audio.duration || 0
        sonicBlogBridge.broadcastTimeUpdate(cur, dur, !audio.paused)
        // 达到 50% 播放进度（或播放满 45 秒）上报一次有效播放进度信号
        const s = this.audio.currentSong
        const listening = listeningFor(s, audio)
        if (s && listening && !listening.progressReported && s.streamType !== 'trial' && Number.isFinite(dur) && dur > 20) {
          const played = Math.min(dur, listening.coverage.seconds(audio.played))
          if (played / dur >= 0.5 || played >= 45) {
            listening.progressReported = true
            emitRecommendPlaybackEvent({
              type: 'play_progress',
              track: {
                id: s.id,
                title: s.name,
                artist: s.artist,
                album: s.album,
                duration: Math.round(dur),
                cover: s.cover,
                streamType: s.streamType,
              },
              playedSeconds: Math.round(played),
              durationSeconds: Math.round(dur),
              progressRatio: Number((played / dur).toFixed(2)),
            })
          }
        }
        // 主动预判：当播放剩余时间少于 15 秒且非重复触发时，后台静默预解析下一首歌曲地址
        if (dur > 25 && dur - cur < 15 && !hasPreloadedNext) {
          hasPreloadedNext = true
          this.preloadNextTrack()
        }
      })

      // 音量变化
      audio.addEventListener('volumechange', () => {
        this.audio.volume = audio.volume
        this.audio.isMuted = audio.muted
      })

      // 浏览器也会拒绝同一次 play()，换源和 HTTP 诊断只在这里执行一次。
      audio.addEventListener('error', async () => {
        if (!audio.error || audio.error.code === 1 || activeQualitySwitch) return
        const song = this.audio.currentSong
        const failedSrc = audio.currentSrc || audio.src
        if (!song || !failedSrc || (this.audio.isPaused && !this.audio.isLoading)) return
        if (song.url && new URL(song.url, window.location.href).href !== audio.src) return
        const generation = playbackGeneration
        mediaFailureGeneration = generation
        this.audio.isPlaying = false
        this.audio._isWaiting = false
        clearStartupWatchdog()

        const known = gatewayFailure?.generation === generation && gatewayFailure.url === failedSrc
          ? gatewayFailure : undefined
        if (!song.isLocal && this.audio.sourceRetries < sourceRetryLimit(song) && (!known || (known.status !== 429 && !invalidGatewayResponse(known)))) {
          return this.refreshAndReplay(true)
        }

        this.audio.isLoading = false
        let diagnostic: Response | undefined
        if (musicStreamUrl(failedSrc)) {
          try {
            // HEAD 不能单独决定是否可播；真实媒体失败后才复用同一地址的错误响应。
            const result = known ?? (diagnostic = await fetch(failedSrc, {
              headers: { Range: 'bytes=0-0' },
              signal: AbortSignal.timeout(5000),
            }))
            if (generation !== playbackGeneration || this.audio.currentSong !== song) return
            inspectGatewayHeaders(result.headers)
            let message: string | undefined
            if (invalidGatewayResponse(result)) {
              message = i18n.global.t('player.playbackError.gateway')
            } else if (result.status >= 500) {
              message = i18n.global.t('player.playbackError.degraded')
              markStreamFailure('stream-degraded-fail', message)
            } else if (result.status === 404) {
              message = i18n.global.t('player.playbackError.source')
              markStreamFailure('track-fail', message)
            } else if (result.status === 429) {
              message = i18n.global.t('player.playbackError.rateLimited')
            } else if (result.status === 403) {
              message = i18n.global.t('player.playbackError.copyright')
            }
            if (message) return this._reportPlaybackError(audio.error, message)
          } catch {
            if (generation === playbackGeneration && this.audio.currentSong === song) {
              this._reportPlaybackError(new Error('network fetch failed'))
            }
            return
          } finally {
            void diagnostic?.body?.cancel().catch(() => {})
          }
        }
        this._reportPlaybackError(audio.error)
      })
      eventsBound = true
    },

    // A user may request playback before the playlist contents are available.
    beginDeferredPlayback(): () => boolean {
      const intent = Symbol()
      deferredPlaybackIntent = intent
      return () => deferredPlaybackIntent === intent
    },

    /** 播放歌曲（自动获取缺失的播放地址） */
    async playSong(song?: Song, index?: number, force = false): Promise<void> {
      this.initAudio()
      const targetSong = song || this.audio.currentSong
      if (this.audio.error && targetSong && this.audio.currentSong && !targetSong.isLocal &&
        songPlaybackKey(targetSong) === songPlaybackKey(this.audio.currentSong)) {
        return this.retryCurrentSong()
      }
      const generation = advancePlaybackGeneration()
      // URL resolution is separate from media startup; do not spend the first-byte
      // budget while waiting for the source-aware gateway response.
      startupDeadline = 0

      this.audio.sourceRetries = 0
      const prevSong = this.audio.currentSong
      const prevIndex = this.audio.currentIndex
      if (song && index !== undefined) {
        this.audio.currentSong = song
        this.audio.currentIndex = index
      }

      if (!this.audio.currentSong || !this.audio.audio) return
      const targetSongId = this.audio.currentSong.id
      const audio = this.audio.audio
      // 在异步读取之前提交选曲，连续点击下一首时以新索引为准。
      if (this._isStaleBlobUrl(this.audio.currentSong)) {
        startupDeadline = Date.now() + STARTUP_WATCHDOG_MS
        this.clearError()
        this.audio.isLoading = true
        this.audio.isPlaying = false
        this.audio._isWaiting = false
        this.audio.currentTime = 0
        this.audio.duration = 0
        listeningSession = null
        if (audio.getAttribute('src')) {
          audio.pause()
          audio.removeAttribute('src')
          audio.load()
        }
        const restored = await this._restoreBlobUrlForSong(this.audio.currentSong)
        if (!restored || generation !== playbackGeneration) return
      }
      const currentAudioSrc = audio.getAttribute('src') || audio.src
      const targetUrl = this.audio.currentSong.url
      const sameSrc = !!targetUrl && (currentAudioSrc === targetUrl || audio.src === new URL(targetUrl, window.location.href).href)
      // 列表点击会先写入新的 currentSong；此时只有媒体元素仍指向前一首。
      const isSwitchingSong = force || (!!currentAudioSrc && !sameSrc) || !!(
        song && (!samePlaybackSong(song, prevSong) || (index !== undefined && index !== prevIndex))
      )
      const isSrcUnchanged = !isSwitchingSong && sameSrc

      const isAtEnd =
        audio.ended || (audio.duration > 0 && audio.currentTime >= audio.duration - 0.1)

      if (isSwitchingSong || isAtEnd) listeningSession = null

      // 同一首歌播放结束后重新点击播放，重置到开头从头播放
      if (!isSwitchingSong && isSrcUnchanged && isAtEnd) {
        audio.currentTime = 0
        this.audio.currentTime = 0
      }

      // 正常续播不重载；若浏览器无法继续原连接，则走与首次播放相同的受限恢复路径。
      const resumeTime = isSrcUnchanged && !isAtEnd ? audio.currentTime || 0 : 0
      try {
        this.audio.error = null
        this.audio.isLoading = true
        this.audio.isPaused = false
        this.audio._isWaiting = false

        if (resumeTime > 0 && !audio.error && audio.readyState > 0 && audio.networkState !== 3) {
          this._armStartupWatchdog(generation, targetSongId)
          try {
            await audio.play()
            if (generation !== playbackGeneration || this.audio.currentSong?.id !== targetSongId) return
            if (!audio.error && audio.readyState > 0 && audio.networkState !== 3) return
          } catch (error) {
            if (generation !== playbackGeneration || mediaFailureGeneration === generation) return
            if ((error as Error)?.name === 'NotAllowedError') throw error
          }
        }

        const currentSong = this.audio.currentSong
        const gateway = musicStreamUrl(currentSong.url)
        const requestedPair = streamSourcePair(currentSong.url)
        const sourcePair = songPlaybackSource(currentSong)
        const wrongPair = gateway && !gateway.searchParams.has('target') && !gateway.searchParams.has('url') &&
          (!requestedPair || !sourcePair || requestedPair.platform !== sourcePair.platform || requestedPair.platformId !== sourcePair.platformId)
        // Repair a mapper's legacy default-source URL before loading a foreign provider ID.
        if (!currentSong.isLocal && !isHostedAudio(currentSong.url) && (!gateway || wrongPair)) {
          await this._fetchAndApplyUrl(currentSong)
        }

        if (generation !== playbackGeneration || this.audio.currentSong?.id !== targetSongId) return

        if (!this.audio.currentSong.url) {
          throw new Error('无法获取播放地址')
        }

        // 切歌时复位进度到开头，强制更新音频源，并重置预加载状态
        if (isSwitchingSong) {
          hasPreloadedNext = false
          audio.currentTime = 0
          this.audio.currentTime = 0
        }
        const replaying = !this.audio.currentSong.isLocal && !listeningSession && audio.played?.length > 0
        this._loadAudioSrc(this.audio.currentSong.url, isSwitchingSong || isAtEnd || replaying || resumeTime > 0, resumeTime)
        this._armStartupWatchdog(generation, targetSongId)
        await this.audio.audio.play()
        if (generation !== playbackGeneration || this.audio.currentSong?.id !== targetSongId) return

        // 添加到播放历史
        this.addToHistory(this.audio.currentSong)

        // 联动博客随身听：全链路广播当前曲目元数据与音频流
        if (this.audio.currentSong && this.audio.audio) {
          sonicBlogBridge.broadcastTrack(
            {
              id: this.audio.currentSong.id,
              name: this.audio.currentSong.name,
              artist: this.audio.currentSong.artists || (this.audio.currentSong as any).artist || '',
              album: (this.audio.currentSong as any).album || (this.audio.currentSong.al as any)?.name || '',
              coverUrl: this.audio.currentSong.picUrl || (this.audio.currentSong as any).cover || (this.audio.currentSong.al as any)?.picUrl || '',
              audioUrl: this.audio.currentSong.url || this.audio.audio.src,
              duration: this.audio.duration || (this.audio.currentSong.duration ? this.audio.currentSong.duration / 1000 : 0),
              source: 'sonic',
            },
            {
              isPlaying: true,
              currentTime: this.audio.currentTime || 0,
              duration: this.audio.duration || 0,
              volume: this.audio.audio.volume,
              playbackRate: this.audio.audio.playbackRate,
            }
          )
        }
      } catch (error: any) {
        // 过期请求（用户已切歌/暂停/停止）的失败不得覆盖新播放状态或弹出错误
        if (generation !== playbackGeneration || this.audio.currentSong?.id !== targetSongId || mediaFailureGeneration === generation) return
        clearStartupWatchdog()
        this.audio.isPlaying = false
        if (error?.name === 'NotAllowedError') {
          this._reportPlaybackError(error, i18n.global.t('player.playbackError.blocked'))
          return
        }

        // 播放失败时优先尝试自动刷新地址并切换候选源重试，若重试成功则无缝起播不弹窗
        const song = this.audio.currentSong
        if (song && !song.isLocal && this.audio.sourceRetries < sourceRetryLimit(song)) {
          return this.refreshAndReplay(true)
        }

        this._reportPlaybackError(error)
        console.error('Play error:', error)
      } finally {
        if (generation === playbackGeneration && !this.audio._isWaiting) {
          clearStartupWatchdog()
          this.audio.isLoading = false
        }
      }
    },

    /**
     * 刷新当前歌曲的播放地址并重试播放
     * 用于链接过期、流断开或音源 403/404 场景的多源自动 failover 与恢复
     */
    async refreshAndReplay(tryNextSource = false): Promise<void> {
      if (!this.audio.currentSong || !this.audio.audio) return
      if (this.audio.currentSong.isLocal) return

      const resumeTime = this.audio.audio.currentTime || 0
      const generation = advancePlaybackGeneration()
      if (!tryNextSource) {
        this.audio.sourceRetries = 0
        startupDeadline = 0
      }
      const targetSongId = this.audio.currentSong.id
      this.audio.isLoading = true
      this.audio.isPaused = false
      this.audio._isWaiting = false
      try {
        await this._fetchAndApplyUrl(this.audio.currentSong, true, tryNextSource)
        if (generation !== playbackGeneration || this.audio.currentSong?.id !== targetSongId || !this.audio.currentSong.url) return
        this._loadAudioSrc(this.audio.currentSong.url, true, resumeTime)
        this._armStartupWatchdog(generation, targetSongId)
        await this.audio.audio.play()
        if (generation !== playbackGeneration || this.audio.currentSong?.id !== targetSongId) return
        this.audio.error = null
        this._dismissPlaybackErrorToast()
        this.addToHistory(this.audio.currentSong)
      } catch (e) {
        if (generation !== playbackGeneration || this.audio.currentSong?.id !== targetSongId || mediaFailureGeneration === generation) return
        clearStartupWatchdog()
        this.audio.isPlaying = false
        if ((e as Error)?.name === 'NotAllowedError') {
          this._reportPlaybackError(e as Error, i18n.global.t('player.playbackError.blocked'))
          return
        }
        const song = this.audio.currentSong
        if (song && this.audio.sourceRetries < sourceRetryLimit(song)) {
          await this.refreshAndReplay(true)
          return
        }
        this._reportPlaybackError(e as Error)
      } finally {
        if (generation === playbackGeneration && !this.audio._isWaiting) {
          clearStartupWatchdog()
          this.audio.isLoading = false
        }
      }
    },

    /** 用户重试保留队列身份，但重新解析音源，不复用已过期的直连/品质 URL。 */
    async retryCurrentSong(): Promise<void> {
      const song = this.audio.currentSong
      if (!song) return
      this.clearError()
      if (song.isLocal) return this.playSong(song, this.audio.currentIndex, true)
      return this.refreshAndReplay()
    },

    /**
     * 智能预解析下一首歌曲播放地址
     * 实现用户切歌或歌曲自然结束时 0 延迟瞬时起播
     */
    async preloadNextTrack() {
      const { playlist, originalPlaylist, currentSong, currentIndex } = this.audio
      if (!playlist.length) return
      let nextIndex = currentIndex + 1
      if (nextIndex >= playlist.length) {
        if (this.audio.playMode !== PlayMode.LIST) return
        const generation = playbackGeneration
        const canContinue = () =>
          generation === playbackGeneration &&
          this.audio.playlist === playlist &&
          this.audio.originalPlaylist === originalPlaylist &&
          this.audio.currentSong === currentSong &&
          this.audio.currentIndex === currentIndex &&
          this.audio.playMode === PlayMode.LIST &&
          currentIndex + 1 === playlist.length
        nextIndex = 0
        // 若启用了 Auto DJ，在队尾即将结束时静默续接相似推荐曲目。
        try {
          const { useRecommendStore } = await import('./recommend')
          if (!canContinue()) return
          const recStore = useRecommendStore()
          if (recStore.autoDjEnabled && currentSong) {
            const moreSongs = await recStore.fetchAutoDjNextSongs(currentSong, 5)
            if (!canContinue() || !recStore.autoDjEnabled) return
            const existingIds = new Set(playlist.map((item: Song) => String(item.id)))
            const fresh = moreSongs.filter(item => !existingIds.has(String(item.id)))
            if (fresh.length > 0) {
              playlist.push(...fresh)
              if (originalPlaylist.length > 0) originalPlaylist.push(...fresh)
              nextIndex = currentIndex + 1
            }
          }
        } catch {
          if (!canContinue()) return
        }
      }
      const nextSong = playlist[nextIndex]
      if (nextSong && !nextSong.url && !nextSong.isLocal) {
        try {
          await this._fetchAndApplyUrl(nextSong)
        } catch {}
      }
    },

    /**
     * 内部方法：获取歌曲播放地址并同步到 currentSong 和 playlist
     * 抽取自 playSong 和 refreshAndReplay 的公共逻辑，支持传入目标歌曲进行预解析
     * @param forceFresh 是否强制跳过内存 Promise 缓存重新请求
     * @param tryNextSource 是否在发生错误时轮询切换下一个候选音源平台
     */
    async _fetchAndApplyUrl(targetSong?: Song, forceFresh = false, tryNextSource = false): Promise<void> {
      const song = targetSong || this.audio.currentSong
      if (!song) return
      const generation = playbackGeneration
      const settingsStore = useSettingsStore()
      const gatewayQuality = normalizeGatewayQuality(settingsStore.audioQuality)
      const songKey = songPlaybackKey(song)
      const candidates = songSourceCandidates(song)
      let chosen = songPlaybackSource(song)
      if (tryNextSource && chosen) {
        if (this.audio.sourceRetries >= sourceRetryLimit(song)) throw new Error('Audio source retry limit reached')
        this.audio.sourceRetries++
        const current = candidates.findIndex(pair => pair.platform === chosen!.platform && pair.platformId === chosen!.platformId)
        chosen = candidates[(current + 1) % candidates.length]
      }
      const fresh = forceFresh || tryNextSource
      const fullOnly = requiresFullStream(song)
      const requestKey = JSON.stringify([songKey, chosen?.platform, chosen?.platformId, gatewayQuality, fresh, fullOnly])
      let flight = pendingUrlRequests.get(requestKey)
      if (fresh || flight?.generation !== generation) flight = undefined
      if (!flight) {
        const version = (songUrlRequestVersions.get(songKey) || 0) + 1
        songUrlRequestVersions.set(songKey, version)
        const promise = (async () => {
          // Unmapped aggregate IDs are not provider IDs. Fail closed instead of playing another song.
          if (!chosen) throw new Error('No verified audio source mapping')
          const params = new URLSearchParams({ id: chosen.platformId, source: chosen.platform })
          const title = String(song.name || '').trim()
          const artist = String(song.artist || song.artists?.map((a: { name: string }) => a.name).join(' / ') || '').trim()
          if (title) params.set('title', title)
          if (artist) params.set('artist', artist)
          if (song.duration) params.set('duration', String(Math.round(song.duration > 1000 ? song.duration / 1000 : song.duration)))
          // 单源刷新时降至标准音质，不修改用户保存的首选档位。
          params.set('quality', tryNextSource && candidates.length === 1 ? '128' : gatewayQuality)
          if (fresh) params.set('nocache', '1')
          if (fullOnly) params.set('allowTrial', '0')
          return `/api/music/stream?${params.toString()}`
        })()
        flight = { promise, generation, version }
        pendingUrlRequests.set(requestKey, flight)
        const owned = flight
        void promise.finally(() => {
          if (pendingUrlRequests.get(requestKey) === owned) pendingUrlRequests.delete(requestKey)
        }).catch(() => {})
      }
      const url = await flight.promise
      // Guard the mutation itself, not merely the later audio.play(): a stopped or
      // superseded request must not overwrite a newer URL on the same Song object.
      if (generation !== playbackGeneration || flight.version !== songUrlRequestVersions.get(songKey)) return
      const pair = chosen!
      const bindingChanged = song.resolvedSource !== pair.platform || String(song.resolvedPlatformId ?? song.resolvedId ?? '') !== pair.platformId
      const patch: Partial<Song> = {
        url,
        resolvedSource: pair.platform,
        resolvedId: pair.platformId,
        resolvedPlatformId: pair.platformId,
        ...(bindingChanged ? { resolvedTitle: undefined, resolvedArtist: undefined } : {}),
      }
      Object.assign(song, patch)
      for (const item of [this.audio.currentSong, ...this.audio.playlist]) {
        if (item && songPlaybackKey(item) === songKey && requiresFullStream(item) === fullOnly) Object.assign(item, patch)
      }
      if (bindingChanged && typeof window !== 'undefined' && this.audio.currentSong && songPlaybackKey(this.audio.currentSong) === songKey) {
        window.dispatchEvent(new CustomEvent('sonic:stream-resolved', { detail: {
          songId: song.id, url, resolvedSource: pair.platform, resolvedId: pair.platformId, resolvedPlatformId: pair.platformId,
        } }))
      }
    },

    /**
     * 内部方法：异步探测并强绑定流响应头中的音源解析元数据
     * 读取网关返回的真实平台 (X-Sonic-Resolved-Source) 与真实 ID (X-Sonic-Resolved-Id)
     */
    _probeStreamMetadata(song: Song) {
      if (!song?.url || typeof fetch === 'undefined') return
      const targetUrl = song.url
      const probeUrl = musicStreamUrl(targetUrl)
      if (!probeUrl) return
      const generation = playbackGeneration
      const songKey = songPlaybackKey(song)
      const previous = streamMetadataProbes.get(song)
      if (previous?.url === targetUrl && previous.generation === generation) return previous.promise
      const controller = new AbortController()
      metadataControllers.add(controller)
      const timeout = setTimeout(() => controller.abort(), 8000)
      // 重试的 GET 已刷新解析缓存；读取元数据不应再强制刷新同一条地址。
      probeUrl.searchParams.delete('nocache')
      const promise = fetch(`${probeUrl.pathname}${probeUrl.search}`, { method: 'HEAD', signal: controller.signal })
        .then((res) => {
          if (controller.signal.aborted || generation !== playbackGeneration || song.url !== targetUrl) return
          if (!res.ok || invalidGatewayResponse(res)) {
            if (res.status !== 405 && res.status !== 501) {
              gatewayFailure = { generation, url: musicStreamUrl(targetUrl)!.href, status: res.status, headers: res.headers }
            }
            return
          }
          const streamType = res.headers.get('x-sonic-stream-type')
          const trialDuration = Number(res.headers.get('x-sonic-trial-duration'))
          const pair = songSourcePair(res.headers.get('x-sonic-resolved-source'), res.headers.get('x-sonic-resolved-id'))
          const decode = (value: string | null) => {
            try { return value ? decodeURIComponent(value) : undefined } catch { return undefined }
          }
          const patch: Partial<Song> = {}
          if (streamType === 'trial' || streamType === 'full') {
            patch.streamType = streamType
            patch.trialDuration = streamType === 'trial' && Number.isFinite(trialDuration) && trialDuration > 0 ? trialDuration : undefined
          }
          // Metadata is atomic: a provider header without its own ID cannot inherit
          // the old provider's ID. Stable Song.id/name/artist are never overwritten.
          if (pair) {
            patch.resolvedSource = pair.platform
            patch.resolvedId = pair.platformId
            patch.resolvedPlatformId = pair.platformId
            patch.resolvedTitle = decode(res.headers.get('x-sonic-resolved-title'))
            patch.resolvedArtist = decode(res.headers.get('x-sonic-resolved-artist'))
          }
          const changed = Object.entries(patch).some(([key, value]) => song[key as keyof Song] !== value)
          Object.assign(song, patch)
          for (const item of [this.audio.currentSong, ...this.audio.playlist]) {
            if (item && songPlaybackKey(item) === songKey && item.url === targetUrl) Object.assign(item, patch)
          }
          if (changed && typeof window !== 'undefined' && this.audio.currentSong && songPlaybackKey(this.audio.currentSong) === songKey && this.audio.currentSong.url === targetUrl) {
            window.dispatchEvent(new CustomEvent('sonic:stream-resolved', { detail: {
              songId: song.id, url: targetUrl, ...patch,
            } }))
          }
        })
        .catch(() => {})
        .finally(() => {
          clearTimeout(timeout)
          metadataControllers.delete(controller)
        })
      streamMetadataProbes.set(song, { url: targetUrl, generation, promise })
      return promise
    },

    /**
     * 内部方法：当 URL 变化（或 force=true 强制）时重新加载音频源
     */
    _loadAudioSrc(url: string, force = false, resumeTime = 0) {
      const audio = this.audio.audio
      if (!audio) return
      const currentSrc = audio.src
      const resolved =
        url && typeof window !== 'undefined' ? new URL(url, window.location.href).href : url
      const hasError = !!audio.error || audio.networkState === 3
      if (force || hasError || (currentSrc !== resolved && audio.getAttribute('src') !== url)) {
        listeningFor(this.audio.currentSong, audio)?.coverage.archive(audio.played)
        if (url !== restoredBlobUrl) releaseRestoredBlob()
        audio.src = url
        bindListeningSource(this.audio.currentSong, audio)
        if (resumeTime > 0) {
          const generation = playbackGeneration
          audio.addEventListener('loadedmetadata', () => {
            if (generation !== playbackGeneration || (audio.duration && resumeTime >= audio.duration)) return
            try { audio.currentTime = resumeTime } catch {}
          }, { once: true })
        }
        audio.load()
      } else {
        bindListeningSource(this.audio.currentSong, audio)
      }
    },

    /**
     * 起播看门狗：媒体元素收到响应头后若长期无数据，不会触发 error 或 canplay，
     * 必须在有限时间内收敛为可重试的网络错误，避免页面无限加载。
     */
    _armStartupWatchdog(generation: number, songId: string | number | null) {
      const song = this.audio.currentSong
      if (activeQualitySwitch || !song) return
      // 单源只在首包未到时刷新一次；已起播的单源不因缓冲再请求同一地址。
      const hasBackup = !song.isLocal && this.audio.sourceRetries < sourceRetryLimit(song) &&
        (songSourceCandidates(song).length > 1 || (this.audio.audio?.readyState === 0 && !!musicStreamUrl(song.url)))
      // 一次起播或断流的所有候选源共用同一个截止时间。
      if (!startupDeadline) startupDeadline = Date.now() + STARTUP_WATCHDOG_MS
      const remaining = Math.max(1, startupDeadline - Date.now())
      const timeout = hasBackup ? Math.ceil(remaining / 2) : remaining
      armStartupWatchdog(() => {
        if (generation !== playbackGeneration || this.audio.currentSong !== song || song.id !== songId) return
        const audio = this.audio.audio
        if (!audio || this.audio.error || this.audio.isPaused || !this.audio.isLoading) return
        if (hasBackup && Date.now() < startupDeadline) {
          void this.refreshAndReplay(true)
          return
        }
        this.audio.isLoading = false
        this.audio.isPlaying = false
        this.audio._isWaiting = false
        advancePlaybackGeneration()
        audio.pause()
        audio.removeAttribute('src')
        audio.load()
        this._reportPlaybackError(new Error('playback startup timeout'))
      }, timeout)
    },

    // 暂停播放
    pause() {
      deferredPlaybackIntent = undefined
      if (!this.audio.audio) return
      if (activeQualitySwitch) {
        activeQualitySwitch.resumePlayback = false
        this.audio.audio.pause()
        this.audio._isWaiting = false
        this.audio.isPlaying = false
        this.audio.isPaused = true
        return
      }
      // 用户在异步取流/起播期间暂停时，必须让在途的 playSong/refreshAndReplay 失效，
      // 否则迟到的 audio.play() 会在用户已暂停后重新起播。
      if (this.audio.isPlaying || this.audio.isLoading) {
        advancePlaybackGeneration()
        clearStartupWatchdog()
        this.audio.isLoading = false
        this.audio._isWaiting = false
        this.audio.audio.pause()
        this.audio.isPlaying = false
        this.audio.isPaused = true
      }
    },

    // 继续播放
    resume() {
      deferredPlaybackIntent = undefined
      if (activeQualitySwitch) {
        activeQualitySwitch.resumePlayback = true
        return
      }
      if (this.audio.currentSong) void this.playSong(this.audio.currentSong, this.audio.currentIndex)
    },

    // 播放/暂停切换（启动播放时会自动获取缺失的URL）
    togglePlay() {
      this.initAudio()
      if (!this.audio.audio) return

      // 加载中再次点击视为取消本次起播，避免用户点了暂停却仍在后台起播
      if (this.audio.isPlaying || this.audio.isLoading) {
        this.pause()
      } else {
        if (!this.audio.currentSong && this.audio.playlist.length > 0) {
          this.audio.currentSong = this.audio.playlist[0]
          this.audio.currentIndex = 0
        }
        if (this.audio.currentSong) {
          // 统一通过 playSong 执行，确保缺失URL的懒加载
          this.playSong(this.audio.currentSong, this.audio.currentIndex)
        }
      }
    },

    // 下一首
    nextSong(isAutoEnd = false, opts?: { suppressSkipSignal?: boolean }) {
      if (this.audio.playlist.length === 0) return

      // 手动切歌时：仅在播放正常（非缓冲卡顿、非报错、非试听受限）且收听不足 25s 时记录一次用户跳过信号
      // suppressSkipSignal: 播放失败 Toast 的"下一首"入口传入——播放失败不是用户嫌弃歌曲,不得记负反馈
      if (!isAutoEnd && !opts?.suppressSkipSignal && this.audio.currentSong && !this.audio.currentSong.isLocal) {
        const listening = listeningFor(this.audio.currentSong, this.audio.audio)
        const played = listening?.coverage.seconds(this.audio.audio?.played) ?? 0
        const dur =
          this.audio.audio?.duration ||
          this.audio.duration ||
          (this.audio.currentSong.duration ? this.audio.currentSong.duration / 1000 : 0)
        if (
          played > 0.5 &&
          played < 25 &&
          !this.audio._isWaiting &&
          !this.audio.error &&
          this.audio.currentSong.streamType !== 'trial'
        ) {
          emitRecommendPlaybackEvent({
            type: 'skip',
            reason: 'user_skip',
            track: {
              id: this.audio.currentSong.id,
              title: this.audio.currentSong.name,
              artist: this.audio.currentSong.artist,
              album: this.audio.currentSong.album,
              duration: dur > 0 ? Math.round(dur) : undefined,
              cover: this.audio.currentSong.cover,
            },
            playedSeconds: Math.round(played),
            durationSeconds: dur > 0 ? Math.round(dur) : undefined,
            progressRatio: dur > 0 ? Number(Math.min(1, played / dur).toFixed(2)) : undefined,
          })
        }
      }

      let nextIndex = this.audio.currentIndex

      // 如果是单曲播放结束触发的自动切歌，单曲循环模式下重播当前歌曲
      if (isAutoEnd && this.audio.playMode === PlayMode.SINGLE) {
        this.playSong(this.audio.currentSong!, this.audio.currentIndex, true)
        return
      }

      switch (this.audio.playMode) {
        case PlayMode.RANDOM:
          // 随机播放
          const availableIndexes = this.audio.playlist
            .map((_: any, index: any) => index)
            .filter((index: any) => index !== this.audio.currentIndex)

          if (availableIndexes.length > 0) {
            nextIndex = availableIndexes[Math.floor(Math.random() * availableIndexes.length)]
          } else {
            nextIndex = 0
          }
          break

        case PlayMode.SINGLE:
        case PlayMode.LIST:
        default:
          // 列表循环（单曲循环下手动点击下一首也切换到下一首）
          nextIndex = (this.audio.currentIndex + 1) % this.audio.playlist.length
          break
      }

      const nextSong = this.audio.playlist[nextIndex]
      if (nextSong) {
        this.playSong(nextSong, nextIndex, true)
      }
    },

    // 上一首
    previousSong() {
      if (this.audio.playlist.length === 0) return

      let prevIndex = this.audio.currentIndex

      switch (this.audio.playMode) {
        case PlayMode.RANDOM:
          // 随机播放 - 从历史记录中获取上一首
          if (this.audio.playHistory.length > 1) {
            const prevSong = this.audio.playHistory[this.audio.playHistory.length - 2]
            const foundIdx = queueIndex(this.audio.playlist, prevSong)
            prevIndex =
              foundIdx !== -1 ? foundIdx : Math.floor(Math.random() * this.audio.playlist.length)
          } else {
            // 如果没有历史记录，随机选择
            prevIndex = Math.floor(Math.random() * this.audio.playlist.length)
          }
          break

        case PlayMode.SINGLE:
        case PlayMode.LIST:
        default:
          // 列表循环（单曲循环下手动点击上一首也切换到上一首）
          prevIndex =
            this.audio.currentIndex <= 0
              ? this.audio.playlist.length - 1
              : this.audio.currentIndex - 1
          break
      }

      const prevSong = this.audio.playlist[prevIndex]
      if (prevSong) {
        this.playSong(prevSong, prevIndex, true)
      }
    },

    // 处理歌曲播放结束
    handleSongEnd() {
      const s = this.audio.currentSong
      const listening = listeningFor(s, this.audio.audio)
      const dur =
        this.audio.audio?.duration ||
        this.audio.duration ||
        (s?.duration ? s.duration / 1000 : 0)

      // 试听片段播放完毕：不静默跳歌，明确提示用户，且标记 reason='trial_end' 不计入负向反馈
      if (s?.streamType === 'trial') {
        emitRecommendPlaybackEvent({
          type: 'skip',
          reason: 'trial_end',
          track: {
            id: s.id,
            title: s.name,
            artist: s.artist,
            album: s.album,
            duration: dur > 0 ? Math.round(dur) : undefined,
            streamType: 'trial',
          },
        })
        const toastStore = useToastStore()
        toastStore.show({
          message: i18n.global.t('player.trialEnded'),
          type: 'warning',
          duration: 5000,
        })
        return
      }

      const played = Math.min(dur, listening?.coverage.seconds(this.audio.audio?.played) ?? 0)
      if (s && Number.isFinite(dur) && dur > 0 && played / dur >= 0.9) {
        emitRecommendPlaybackEvent({
          type: this.audio.playMode === PlayMode.SINGLE ? 'replay' : 'play_complete',
          track: {
            id: s.id,
            title: s.name,
            artist: s.artist,
            album: s.album,
            duration: dur > 0 ? Math.round(dur) : undefined,
            cover: s.cover,
            streamType: s.streamType,
          },
          playedSeconds: Math.round(played),
          durationSeconds: Math.round(dur),
          progressRatio: Number((played / dur).toFixed(2)),
        })
      }

      switch (this.audio.playMode) {
        case PlayMode.SINGLE:
          // 单曲循环
          this.playSong(this.audio.currentSong!, this.audio.currentIndex, true)
          break

        case PlayMode.LIST:
        case PlayMode.RANDOM:
        default:
          // 列表循环或随机播放
          this.nextSong(true)
          break
      }
    },

    /** 循环切换播放模式：列表循环 → 单曲循环 → 随机播放 */
    togglePlayMode() {
      const modes = [PlayMode.LIST, PlayMode.SINGLE, PlayMode.RANDOM]
      const currentIndex = modes.indexOf(this.audio.playMode)
      const nextIndex = (currentIndex + 1) % modes.length
      this.setPlayMode(modes[nextIndex])
    },

    /** 设置播放模式（随机模式自动打乱列表，切出时恢复原始顺序） */
    setPlayMode(mode: PlayMode) {
      this.audio.playMode = mode

      if (mode === PlayMode.RANDOM) {
        this.shufflePlaylist()
      } else if (this.audio.originalPlaylist.length > 0) {
        this._restoreOriginalPlaylist()
      }
    },

    /** 打乱播放列表（保留原始顺序的备份） */
    shufflePlaylist() {
      if (this.audio.playlist.length === 0) return

      // 首次打乱时保存原始顺序
      if (this.audio.originalPlaylist.length === 0) {
        this.audio.originalPlaylist = [...this.audio.playlist]
      }

      this.audio.playlist = shuffleArray(this.audio.playlist)
      this._syncCurrentIndex()
    },

    /** 内部方法：恢复原始播放列表顺序 */
    _restoreOriginalPlaylist() {
      this.audio.playlist = [...this.audio.originalPlaylist]
      this._syncCurrentIndex()
    },

    /** 内部方法：根据当前歌曲同步 currentIndex */
    _syncCurrentIndex() {
      if (this.audio.currentSong) {
        this.audio.currentIndex = queueIndex(this.audio.playlist, this.audio.currentSong)
      }
    },

    /** canplay 只说明已有缓冲，实际续播或切换取消前都要保留超时和错误监听。 */
    _waitForQualityPlayback(
      audio: HTMLAudioElement,
      url: string,
      signal: AbortSignal,
      timeoutMs: number,
      resume: () => Promise<void>,
    ): Promise<void> {
      const expected = new URL(url, window.location.href).href
      return new Promise<void>((resolve, reject) => {
        const finish = (error?: unknown) => {
          audio.removeEventListener('canplay', onReady)
          audio.removeEventListener('error', onError)
          signal.removeEventListener('abort', onAbort)
          clearTimeout(timer)
          if (error) reject(error)
          else resolve()
        }
        const matchesSource = () => !audio.currentSrc || audio.currentSrc === expected
        const onReady = () => {
          if (!matchesSource() || audio.readyState < 3) return
          audio.removeEventListener('canplay', onReady)
          void resume().then(() => finish(), err => finish(err || new Error('Audio playback failed')))
        }
        const onError = () => {
          if (matchesSource() && audio.error?.code !== 1) {
            finish(audio.error || new Error('Audio source unavailable'))
          }
        }
        const onAbort = () => finish(signal.reason)
        const timer = setTimeout(() => finish(new Error('Switch quality timeout')), timeoutMs)
        audio.addEventListener('canplay', onReady)
        audio.addEventListener('error', onError)
        signal.addEventListener('abort', onAbort, { once: true })
        if (signal.aborted) onAbort()
      })
    },

    /** 切换当前播放歌曲的音质等级；失败回滚旧音源并向上抛出 */
    async switchQuality(targetLevel: string): Promise<boolean> {
      const song = this.audio.currentSong
      const audio = this.audio.audio
      if (!song || !audio || song.isLocal) return false

      const previous = activeQualitySwitch?.song === song ? activeQualitySwitch : null
      const oldUrl = previous?.previousSource ?? (song.url || audio.getAttribute('src') || '')

      // 查找对应音质配置
      const qualityOpt = song.qualities?.find((q: { level: string }) => q.level === targetLevel)
      let newUrl = qualityOpt?.streamUrl || ''

      const brMap: Record<string, string> = {
        lossless: 'lossless',
        exhigh: '320',
        standard: '128',
      }
      const br = brMap[targetLevel] || '320'

      if (!isHostedAudio(newUrl)) {
        const pair = songPlaybackSource(song)
        if (!pair) throw new Error('No verified audio source mapping')
        const params = new URLSearchParams({
          id: pair.platformId, source: pair.platform, br,
          title: song.name || '', artist: song.artist || '',
        })
        if (song.duration > 0) params.set('duration', String(Math.round(song.duration / 1000)))
        if (requiresFullStream(song)) params.set('allowTrial', '0')
        newUrl = `/api/music/stream?${params.toString()}`
      }

      const badgeMap: Record<string, string> = {
        lossless: 'SQ',
        exhigh: 'HQ',
        standard: '标准',
      }
      const nextBadge = badgeMap[targetLevel] || song.qualityBadge

      const operation: QualitySwitch = {
        controller: new AbortController(),
        song,
        previousSource: oldUrl,
        position: previous?.position ?? (audio.currentTime || 0),
        resumePlayback: previous?.resumePlayback ?? this.audio.isPlaying,
      }
      const generation = advancePlaybackGeneration()
      activeQualitySwitch = operation
      clearStartupWatchdog()
      this.audio.isLoading = true
      const ownsSwitch = () => activeQualitySwitch === operation &&
        playbackGeneration === generation && this.audio.currentSong === song
      // 新音源与回滚共用 15 秒，为旧音源至少保留 5 秒。
      const deadline = Date.now() + STARTUP_WATCHDOG_MS
      const loadSource = (url: string, until: number) => {
        this._loadAudioSrc(url, true)
        return this._waitForQualityPlayback(audio, url, operation.controller.signal, Math.max(0, until - Date.now()), async () => {
          if (!ownsSwitch()) return
          try {
            audio.currentTime = Math.min(operation.position, audio.duration || operation.position)
            this.audio.currentTime = audio.currentTime
          } catch {}
          if (!operation.resumePlayback) return
          try {
            await audio.play()
          } catch (err) {
            // 用户暂停可以中断 play()，不必因此撤销已加载的音质。
            if (operation.resumePlayback) throw err
          }
        })
      }
      try {
        await loadSource(newUrl, oldUrl ? deadline - 5000 : deadline)
        if (!ownsSwitch()) return false

        // 新音源确认可用后才提交状态
        song.url = newUrl
        song.qualityBadge = nextBadge
        const queuedSong = this.audio.playlist[this.audio.currentIndex]
        if (queuedSong && songPlaybackKey(queuedSong) === songPlaybackKey(song)) {
          queuedSong.url = newUrl
          queuedSong.qualityBadge = nextBadge
        }
        this.audio.error = null
        this._probeStreamMetadata(song)
        return true
      } catch (err) {
        if (!ownsSwitch()) return false
        if (oldUrl) {
          try {
            await loadSource(oldUrl, deadline)
          } catch {
            if (!ownsSwitch()) return false
            audio.pause()
            this.audio.isPlaying = false
            this.audio.isPaused = true
          }
        } else {
          this.audio.isPlaying = false
          this.audio.isPaused = true
          audio.removeAttribute('src')
          listeningSession = null
          audio.load()
        }
        if (!ownsSwitch()) return false
        this.audio.error = null
        console.error('Switch quality failed:', err)
        throw err
      } finally {
        if (activeQualitySwitch === operation) {
          activeQualitySwitch = null
          this.audio.isLoading = false
          this.audio._isWaiting = false
        }
      }
    },

    // 设置音量
    setVolume(volume: number) {
      if (this.audio.audio) {
        this.audio.audio.volume = Math.max(0, Math.min(1, volume))
        this.audio.volume = this.audio.audio.volume
      }
    },

    // 静音切换
    toggleMute() {
      if (this.audio.audio) {
        if (this.audio.audio.muted) {
          // 恢复静音前的音量
          this.audio.audio.muted = false
          this.audio.isMuted = false
          this.setVolume(this.audio.previousVolume || 1)
        } else {
          // 开启静音，记录当前音量
          this.audio.previousVolume = this.audio.volume
          this.audio.audio.muted = true
          this.audio.isMuted = true
          this.setVolume(0)
        }
      }
    },

    // 设置播放进度
    setCurrentTime(time: number) {
      const validTime = Math.max(0, time)
      if (activeQualitySwitch) activeQualitySwitch.position = validTime
      if (this.audio.audio) {
        try {
          const maxTime = this.audio.duration > 0 ? this.audio.duration : validTime
          this.audio.audio.currentTime = Math.min(maxTime, validTime)
        } catch {}
      }
      this.audio.currentTime = validTime
      sonicBlogBridge.broadcastSeek(validTime)
    },

    // 设置播放进度（百分比）
    setProgress(progress: number) {
      if (this.audio.duration > 0) {
        const time = (progress / 100) * this.audio.duration
        this.setCurrentTime(time)
      }
    },

    // 添加歌曲到播放列表
    addSong(song: Song) {
      if (queueIndex(this.audio.playlist, song) === -1) {
        this.audio.playlist.push(song)
        if (this.audio.originalPlaylist.length > 0) {
          this.audio.originalPlaylist.push(song)
        }
      }
    },

    // 添加多首歌曲
    addSongs(songs: Song[]) {
      songs.forEach(song => this.addSong(song))
    },

    // 移动歌曲位置
    moveSong(fromIndex: number, toIndex: number) {
      if (fromIndex === toIndex) return
      if (fromIndex < 0 || fromIndex >= this.audio.playlist.length) return
      if (toIndex < 0 || toIndex >= this.audio.playlist.length) return
      const move = (arr: Song[]) => {
        const item = arr.splice(fromIndex, 1)[0]
        arr.splice(toIndex, 0, item)
      }
      move(this.audio.playlist)
      if (this.audio.originalPlaylist.length === this.audio.playlist.length)
        move(this.audio.originalPlaylist)
      if (this.audio.currentIndex === fromIndex) {
        this.audio.currentIndex = toIndex
      } else if (fromIndex < this.audio.currentIndex && toIndex >= this.audio.currentIndex) {
        this.audio.currentIndex -= 1
      } else if (fromIndex > this.audio.currentIndex && toIndex <= this.audio.currentIndex) {
        this.audio.currentIndex += 1
      }
    },

    // 将指定歌曲排到下一首播放
    queueNext(target: Song | Song['id']) {
      const idx = queueIndex(this.audio.playlist, target)
      const current = this.audio.currentIndex
      if (idx === -1 || idx === current) return
      this.moveSong(idx, Math.min(idx < current ? current : current + 1, this.audio.playlist.length - 1))
    },

    // 批量删除歌曲
    removeSongs(songs: Array<Song | Song['id']>) {
      songs.forEach(song => this.removeSong(song))
    },

    // 从播放列表删除歌曲
    removeSong(target: Song | Song['id']) {
      const index = queueIndex(this.audio.playlist, target)
      if (index !== -1) {
        const [removed] = this.audio.playlist.splice(index, 1)

        // 同时从原始播放列表删除
        const originalIndex = queueIndex(this.audio.originalPlaylist, removed)
        if (originalIndex !== -1) {
          this.audio.originalPlaylist.splice(originalIndex, 1)
        }

        // 如果删除的是当前播放的歌曲
        if (index === this.audio.currentIndex) {
          if (this.audio.playlist.length > 0) {
            // 播放下一首
            const nextIndex = Math.min(index, this.audio.playlist.length - 1)
            this.playSong(this.audio.playlist[nextIndex], nextIndex)
          } else {
            // 没有歌曲了，停止播放
            this.stop()
          }
        } else if (index < this.audio.currentIndex) {
          // 如果删除的歌曲在当前歌曲之前，更新索引
          this.audio.currentIndex--
        }
      }
    },

    /** 清空队列前保存快照，供撤销恢复 */
    createQueueSnapshot() {
      return {
        playlist: [...this.audio.playlist],
        originalPlaylist: [...this.audio.originalPlaylist],
        currentSong: this.audio.currentSong,
        currentIndex: this.audio.currentIndex,
        currentTime: this.audio.currentTime,
        wasPlaying: this.audio.isPlaying,
      }
    },

    /** 恢复清空前的队列与当前歌曲；此前正在播放的会继续播放 */
    async restoreQueueSnapshot(snapshot: {
      playlist: Song[]
      originalPlaylist: Song[]
      currentSong: Song | null
      currentIndex: number
      currentTime: number
      wasPlaying: boolean
    }) {
      this.audio.playlist = [...snapshot.playlist]
      this.audio.originalPlaylist = [...snapshot.originalPlaylist]
      this.audio.currentSong = snapshot.currentSong
      this.audio.currentIndex = snapshot.currentIndex
      this.audio.currentTime = snapshot.currentTime
      if (snapshot.wasPlaying && snapshot.currentSong) {
        const playback = this.playSong(snapshot.currentSong, snapshot.currentIndex, true)
        const generation = playbackGeneration
        await playback
        if (generation !== playbackGeneration || this.audio.error || !samePlaybackSong(snapshot.currentSong, this.audio.currentSong)) return
        try {
          if (this.audio.audio) this.audio.audio.currentTime = snapshot.currentTime
          this.audio.currentTime = snapshot.currentTime
        } catch {}
      }
    },

    // 清空播放列表
    clearPlaylist() {
      this.stop()
      releaseRestoredBlob()
      this.audio.playlist = []
      this.audio.originalPlaylist = []
      this.audio.currentSong = null
      this.audio.currentIndex = -1
    },

    /**
     * 插入到当前播放之后并立即播放，保留现有队列
     * 队列为空时作为第一首；已存在的同曲目会先移出避免重复
     */
    playAfterCurrent(song: Song) {
      const list = this.audio.playlist
      const currentIndex = this.audio.currentIndex
      const songKey = songPlaybackKey(song)
      const existing = list.findIndex((item: Song) => songPlaybackKey(item) === songKey)

      if (existing !== -1 && existing === currentIndex) {
        this.playSong(this.audio.currentSong || song, currentIndex)
        return
      }

      if (existing !== -1) {
        list.splice(existing, 1)
        if (existing < currentIndex) this.audio.currentIndex -= 1
      }

      const insertAt = this.audio.currentIndex + 1
      list.splice(insertAt, 0, song)
      this.audio.originalPlaylist = [...list]
      return this.playSong(song, insertAt, true)
    },

    // 设置播放列表
    setPlaylist(songs: Song[], startIndex: number = 0) {
      deferredPlaybackIntent = undefined
      this.audio.playlist = [...songs]
      this.audio.originalPlaylist = [...songs]

      // 只设置当前歌曲和索引，不自动播放
      if (songs.length > 0 && startIndex >= 0 && startIndex < songs.length) {
        const next = songs[startIndex]
        const current = this.audio.currentSong
        if (current && samePlaybackSong(next, current) && requiresFullStream(next) === requiresFullStream(current)) {
          // 重建相同队列时保留正在播放的对象，超时、音质切换和文件读取仍属于本次选曲。
          if (this.audio.isLoading || this.audio.isPlaying || localRead) {
            this.audio.playlist[startIndex] = current
            this.audio.originalPlaylist[startIndex] = current
          }
        } else {
          advancePlaybackGeneration()
          this.clearError()
          this.audio.sourceRetries = 0
          this.audio.currentTime = 0
          this.audio.duration = 0
          this.audio._isWaiting = false
          this.audio.isLoading = false
          hasPreloadedNext = false
        }
        this.audio.currentSong = this.audio.playlist[startIndex]
        this.audio.currentIndex = startIndex
      }
    },

    // 播放指定索引的歌曲
    playByIndex(index: number) {
      if (index >= 0 && index < this.audio.playlist.length) {
        const isCurrent = index === this.audio.currentIndex
        this.playSong(this.audio.playlist[index], index, !isCurrent)
      }
    },

    // 停止播放
    stop() {
      // 停止同样需要让在途的异步起播失效，避免取流完成后自动恢复播放
      advancePlaybackGeneration()
      listeningSession = null
      clearStartupWatchdog()
      this.audio.isLoading = false
      if (this.audio.audio) {
        this.audio.audio.pause()
        this.audio.audio.currentTime = 0
      }
      this.audio.isPlaying = false
      this.audio.isPaused = false
      this.audio.currentTime = 0
    },

    // 添加到播放历史
    addToHistory(song: Song) {
      // 移除已存在的相同歌曲（避免重复）
      const existingIndex = queueIndex(this.audio.playHistory, song)

      if (existingIndex !== -1) {
        this.audio.playHistory.splice(existingIndex, 1)
      }

      // 添加到历史记录末尾
      this.audio.playHistory.push(song)

      // 限制历史记录数量
      if (this.audio.playHistory.length > 100) {
        this.audio.playHistory.shift()
      }
    },

    // 清空播放历史
    clearHistory() {
      this.audio.playHistory = []
    },

    /** 播放失败：写入 audio.error 并弹出全局 Toast（重试/下一首），同类错误节流 10 秒；messageOverride 用于网关降级等已探明的具体原因 */
    _reportPlaybackError(error?: MediaError | Error | null, messageOverride?: string) {
      clearStartupWatchdog()
      const kind = classifyPlaybackError(error)
      const message = messageOverride || i18n.global.t(`player.playbackError.${kind}`)
      this.audio.error = message
      this.audio.isLoading = false

      const songId = this.audio.currentSong?.id ?? ''
      const key = `${songId}:${kind}:${message}`
      const now = Date.now()
      if (lastPlaybackToastId !== null && key === lastPlaybackToastKey && now - lastPlaybackToastAt < 10000) {
        return
      }
      lastPlaybackToastKey = key
      lastPlaybackToastAt = now
      if (lastPlaybackToastId !== null) {
        useToastStore().dismiss(lastPlaybackToastId)
      }

      lastPlaybackToastId = useToastStore().show({
        message,
        type: 'error',
        duration: 0,
        actions: [
          {
            label: i18n.global.t('common.retry'),
            primary: true,
            handler: () => this.retryCurrentSong(),
          },
          {
            label: i18n.global.t('player.next'),
            handler: () => {
              // 播放失败后切下一首:抑制 user_skip 负反馈(该跳过由故障触发,非用户口味信号)
              this.clearError()
              this.nextSong(false, { suppressSkipSignal: true })
            },
          },
        ],
      })
    },

    /** 播放恢复后关闭残留的播放错误 Toast */
    _dismissPlaybackErrorToast() {
      if (lastPlaybackToastId !== null) {
        useToastStore().dismiss(lastPlaybackToastId)
        lastPlaybackToastId = null
        lastPlaybackToastKey = ''
      }
    },

    // 清除错误信息
    clearError() {
      this.audio.error = null
      this._dismissPlaybackErrorToast()
    },

    // 销毁音频播放器
    destroy() {
      advancePlaybackGeneration()
      releaseRestoredBlob()
      listeningSession = null
      clearStartupWatchdog()
      if (this.audio.audio) {
        this.audio.audio.pause()
        this.audio.audio.src = ''
        this.audio.audio = null
      }

      this.audio.isPlaying = false
      this.audio.isPaused = false
      this.audio.isLoading = false
      this.audio.currentSong = null
      this.audio.currentIndex = -1
      this.audio.currentTime = 0
      this.audio.duration = 0
      this.audio.error = null
    },
  },

  persist: piniaPersistConfig('audio', [
    'count',
    'audio.currentSong',
    'audio.currentIndex',
    'audio.playlist',
    'audio.originalPlaylist',
    'audio.playMode',
    'audio.volume',
    'audio.isMuted',
    'audio.playHistory',
  ]),
})
