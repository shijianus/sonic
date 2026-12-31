<script setup lang="ts">
import { useAudio } from '@/composables/useAudio'
import { useLyrics } from '@/composables/useLyrics'
import { useSettingsStore } from '@/stores/modules/settings'
import { storeToRefs } from 'pinia'
import MusicProgress from '@/components/Ui/MusicProgress.vue'
import Button from '@/components/Ui/Button.vue'
import { DEFAULT_COVER_DATA_URI, formatCoverUrl } from '@/utils/imageUrl'
import { useI18n } from 'vue-i18n'

const { t } = useI18n()
const settingsStore = useSettingsStore()

const { footerLyrics } = storeToRefs(settingsStore)
const {
  currentSong,
  isPlaying,
  isLoading,
  togglePlay,
  next,
  formattedCurrentTime,
  formattedDuration,
  currentTime,
} = useAudio()

const { mergedLines, activeTimeline, fetchLyrics } = useLyrics()

const lyric = reactive({ idx: 0 })
const updateLyricIdx = () => {
  const times = activeTimeline.value
  if (!times.length) {
    lyric.idx = 0
    return
  }
  const t = currentTime.value
  let i = times.findIndex((time, k) => {
    const next = times[k + 1]
    return t >= time && (next === undefined || t < next)
  })
  if (i === -1) {
    if (t < times[0]) i = 0
    else if (t >= times[times.length - 1]) i = times.length - 1
    else i = times.findIndex(time => time > t)
  }
  if (i !== -1) lyric.idx = i
}

watch(
  () => currentSong.value,
  s => fetchLyrics(s)
)
watch(() => currentTime.value, updateLyricIdx)

const rootRef = useTemplateRef('rootRef')
let ro: ResizeObserver | null = null
const updateMiniplayerHeight = () => {
  const h = rootRef.value?.offsetHeight ?? 0
  document.documentElement.style.setProperty('--mobile-miniplayer-h', `${h}px`)
}
watch(rootRef, element => {
  ro?.disconnect()
  updateMiniplayerHeight()
  if (element) {
    ro = new ResizeObserver(updateMiniplayerHeight)
    ro.observe(element)
  }
}, { flush: 'post' })
onUnmounted(() => {
  ro?.disconnect()
  ro = null
  document.documentElement.style.setProperty('--mobile-miniplayer-h', '0px')
})
</script>

<template>
  <div
    v-if="currentSong"
    ref="rootRef"
    class="miniplayer-root mask-glass fixed right-0 left-0 z-50 backdrop-blur-md"
    style="
      bottom: calc(
        env(safe-area-inset-bottom, 0px) + var(--mobile-tabbar-h, 56px) + 12px
      );
    "
  >
    <div class="miniplayer-card glass-card flex items-center gap-3 rounded-t-2xl rounded-tl-2xl rounded-b-none p-3">
      <button
        type="button"
        class="miniplayer-cover relative h-12 w-12 shrink-0 overflow-hidden rounded-lg focus-visible:ring-2 focus-visible:ring-sky-400/70 focus-visible:outline-none"
        :aria-label="$t('player.nowPlaying')"
        @click="$emit('open')"
      >
        <img
          v-if="currentSong.cover"
          :src="formatCoverUrl(currentSong.cover, { size: 200, artist: currentSong.artist })"
          alt="cover"
          class="h-full w-full object-cover"
          referrerpolicy="no-referrer"
          @error="(e: Event) => {
            const el = e.target as HTMLImageElement;
            if (el && !el.src.includes('data:image')) {
              el.src = DEFAULT_COVER_DATA_URI
            }
          }"
        />
        <div v-else class="glass-button flex h-full w-full items-center justify-center rounded-lg">
          🎵
        </div>
      </button>
      <div class="min-w-0 flex-1">
        <div class="flex items-start gap-3">
          <div class="min-w-0 flex-1">
            <div class="flex items-start gap-1.5 min-w-0">
              <p data-testid="now-playing-title" class="text-primary min-w-0 break-words whitespace-normal text-sm font-medium">{{ currentSong.name }}</p>
              <span
                v-if="currentSong?.streamType === 'trial'"
                :title="t('player.trialTooltip')"
                class="shrink-0 inline-flex items-center px-1.5 py-0.5 rounded text-[10px] font-medium leading-none select-none border border-amber-500/30 bg-amber-500/10 text-amber-500 dark:text-amber-400"
              >
                {{ t('player.trialBadge') }}
              </span>
            </div>
            <p class="text-primary/70 break-words whitespace-normal text-xs">{{ currentSong.artist || '' }}</p>
          </div>
          <div v-if="footerLyrics.enabled && mergedLines.length" class="hidden min-w-0 flex-1 text-right sm:block">
            <p
              v-if="footerLyrics.modes.includes('original')"
              class="text-primary truncate text-sm font-medium"
            >
              {{ mergedLines[lyric.idx]?.ori || '' }}
            </p>
            <p v-if="footerLyrics.modes.includes('trans')" class="text-primary/70 truncate text-xs">
              {{ mergedLines[lyric.idx]?.tran || '' }}
            </p>
            <p v-if="footerLyrics.modes.includes('roma')" class="text-primary/70 truncate text-xs">
              {{ mergedLines[lyric.idx]?.roma || '' }}
            </p>
          </div>
        </div>
        <div class="miniplayer-progress mt-2 flex items-center gap-2">
          <span class="text-primary/75 text-[11px]">{{ formattedCurrentTime }}</span>
          <MusicProgress class="flex-1" />
          <span class="text-primary/75 text-[11px]">{{ formattedDuration }}</span>
        </div>
      </div>
      <!-- Loading remains cancellable through the existing togglePlay action. -->
      <Button
        data-testid="player-toggle"
        size="icon-lg"
        rounded="full"
        class="shrink-0"
        :icon="isLoading ? 'icon-[mdi--loading]' : isPlaying ? 'icon-[mdi--pause]' : 'icon-[mdi--play]'"
        :icon-class="['h-5 w-5', { 'animate-spin': isLoading }]"
        :aria-busy="isLoading"
        :title="isLoading ? $t('common.cancel') : isPlaying ? $t('player.pause') : $t('player.play')"
        :aria-label="isLoading ? $t('common.cancel') : isPlaying ? $t('player.pause') : $t('player.play')"
        @click="togglePlay"
      />
      <Button
        size="icon-lg"
        rounded="full"
        icon="icon-[mdi--skip-next]"
        icon-class="h-5 w-5"
        class="ml-1 shrink-0"
        :title="$t('player.next')"
        :aria-label="$t('player.next')"
        @click="next"
      />
    </div>
  </div>
</template>

<style scoped>
/* 横屏手机：隐藏进度行，压缩卡片高度，避免挤占内容区 */
@media (max-height: 500px) {
  .miniplayer-card {
    padding: 0.5rem 0.75rem;
  }

  .miniplayer-progress {
    display: none;
  }

  .miniplayer-cover {
    width: 2.75rem;
    height: 2.75rem;
  }
}
</style>
