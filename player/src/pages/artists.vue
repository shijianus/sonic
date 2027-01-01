<script setup lang="ts">
import { artistList, cloudSearch } from '@/api'
import { useI18n } from 'vue-i18n'
import {
  transformArtists,
  transformAlbums,
  type ArtistData,
  type AlbumData,
} from '@/utils/transformers'
import { formatCoverUrl } from '@/utils/imageUrl'
import InfiniteScroll from '@/components/Ui/InfiniteScroll.vue'
import PageSkeleton from '@/components/PageSkeleton.vue'
import LazyImage from '@/components/Ui/LazyImage.vue'
import FilterRow from '@/components/Ui/FilterRow.vue'

const { t } = useI18n()

interface ArtistItem extends Omit<ArtistData, 'alias'> {
  alias?: string
  trans?: string
}

// 分类筛选浏览状态
const state = reactive({
  artists: [] as ArtistItem[],
  isPageLoading: false,
  isLoadingMore: false,
  isLoadError: false,
  type: -1,
  area: -1,
  initial: '',
  sortBy: 'hot' as 'hot' | 'songs' | 'albums',
  selectedStyle: '' as string,
  offset: 0,
  limit: 30,
  hasMore: true,
})

const { type, area, initial, sortBy, selectedStyle } = toRefs(state)

// 专属搜索状态（专搜歌手本人和专辑，严格区分全局单曲/MV搜索）
const searchState = reactive({
  keyword: '',
  appliedKeyword: '',
  isSearching: false,
  isLoading: false,
  isLoadError: false,
  activeTab: 'all' as 'all' | 'artists' | 'albums',
  artists: [] as ArtistItem[],
  albums: [] as AlbumData[],
  artistTotal: 0,
  albumTotal: 0,
})

const typeOptions = computed(() => [
  { key: -1, label: t('artists.types.all') },
  { key: 1, label: t('artists.types.male') },
  { key: 2, label: t('artists.types.female') },
  { key: 3, label: t('artists.types.band') },
])

const areaOptions = computed(() => [
  { key: -1, label: t('artists.areas.all') },
  { key: 7, label: t('artists.areas.zh') },
  { key: 96, label: t('artists.areas.ea') },
  { key: 8, label: t('artists.areas.jp') },
  { key: 16, label: t('artists.areas.kr') },
  { key: 0, label: t('artists.areas.other') },
])

const initialOptions = computed(() => [
  { key: '', label: t('artists.initials.hot') },
  ...Array.from('ABCDEFGHIJKLMNOPQRSTUVWXYZ', letter => ({ key: letter, label: letter })),
  { key: '0', label: '#' },
])

const sortOptions = computed(() => [
  { key: 'hot', label: t('artists.sortOptions.hot') },
  { key: 'songs', label: t('artists.sortOptions.songs') },
  { key: 'albums', label: t('artists.sortOptions.albums') },
] as const)

const styleOptions = computed(() => [
  { key: '', label: t('artists.styles.all') },
  { key: 'pop', label: t('artists.styles.pop') },
  { key: 'rock', label: t('artists.styles.rock') },
  { key: 'folk', label: t('artists.styles.folk') },
  { key: 'hiphop', label: t('artists.styles.hiphop') },
  { key: 'electronic', label: t('artists.styles.electronic') },
  { key: 'gufeng', label: t('artists.styles.gufeng') },
  { key: 'rnb', label: t('artists.styles.rnb') },
  { key: 'acg', label: t('artists.styles.acg') },
])

const searchOptions = computed(() => [
  { key: 'all', label: t('artists.tabs.all') },
  { key: 'artists', label: `${t('artists.tabs.artists')} (${searchState.artists.length})` },
  { key: 'albums', label: `${t('artists.tabs.albums')} (${searchState.albums.length})` },
] as const)

// 排序后的分类歌手列表
const sortedArtists = computed(() => {
  const list = [...state.artists]
  if (state.sortBy === 'songs') {
    return list.sort((a, b) => (b.musicSize || 0) - (a.musicSize || 0))
  }
  if (state.sortBy === 'albums') {
    return list.sort((a, b) => (b.albumSize || 0) - (a.albumSize || 0))
  }
  return list
})

let artistGeneration = 0
let searchGeneration = 0

// 加载分类歌手列表；重置优先于仍在途的旧分页。
const loadArtists = async (reset = false) => {
  if (!reset && (state.isLoadingMore || state.isPageLoading)) return
  const generation = reset ? ++artistGeneration : artistGeneration
  if (reset) {
    state.isLoadingMore = false
    state.offset = 0
    state.artists = []
    state.hasMore = true
    state.isPageLoading = true
  } else {
    if (!state.hasMore) return
    state.isLoadingMore = true
  }
  state.isLoadError = false

  try {
    const params: Record<string, any> = {
      limit: state.limit,
      offset: state.offset,
    }
    if (state.type !== -1) params.type = state.type
    if (state.area !== -1) params.area = state.area
    if (state.initial !== '') params.initial = state.initial

    const res = await artistList(params)
    if (generation !== artistGeneration) return
    const artists = transformArtists(res as Record<string, unknown>)

    const mapped: ArtistItem[] = artists.map(it => ({
      ...it,
      alias: it.alias?.join(' / ') || '',
      trans: (it as any).trans || '',
    }))

    state.artists = reset ? mapped : [...state.artists, ...mapped]
    state.hasMore = artists.length === state.limit
    state.offset += state.limit
  } catch {
    if (generation !== artistGeneration) return
    state.isLoadError = true
    state.hasMore = false
  } finally {
    if (generation === artistGeneration) {
      if (reset) state.isPageLoading = false
      state.isLoadingMore = false
    }
  }
}

// 重置所有筛选条件
const resetFilters = () => {
  const changed =
    state.type !== -1 ||
    state.area !== -1 ||
    state.initial !== '' ||
    state.sortBy !== 'hot' ||
    state.selectedStyle !== ''

  state.type = -1
  state.area = -1
  state.initial = ''
  state.sortBy = 'hot'
  state.selectedStyle = ''

  if (!changed) {
    loadArtists(true)
  }
}

// 风格流派快速细分
const selectStyle = (styleKey: string) => {
  state.selectedStyle = styleKey
  if (styleKey) {
    // 快速联动搜索该风格下的代表歌手与专辑
    const styleLabel = t(`artists.styles.${styleKey}`)
    searchState.keyword = styleLabel
    triggerSearch(styleLabel)
  }
}

// 专属搜索逻辑（仅搜歌手与专辑）
let searchDebounceTimer: ReturnType<typeof setTimeout> | null = null

const onSearchInput = () => {
  if (searchDebounceTimer) clearTimeout(searchDebounceTimer)
  const val = searchState.keyword.trim()
  if (!val) {
    clearSearch()
    return
  }
  searchDebounceTimer = setTimeout(() => {
    triggerSearch()
  }, 350)
}

const triggerSearch = async (kw?: string) => {
  if (searchDebounceTimer) clearTimeout(searchDebounceTimer)
  const query = (kw !== undefined ? kw : searchState.keyword).trim()
  if (!query) {
    clearSearch()
    return
  }
  const generation = ++searchGeneration

  searchState.appliedKeyword = query
  searchState.isSearching = true
  searchState.isLoading = true
  searchState.isLoadError = false

  try {
    const [artistsRes, albumsRes] = await Promise.all([
      cloudSearch({ keywords: query, type: 100, limit: 36, offset: 0 }),
      cloudSearch({ keywords: query, type: 10, limit: 36, offset: 0 }),
    ])
    if (generation !== searchGeneration) return

    const rawArtists = transformArtists(artistsRes as Record<string, unknown>)
    searchState.artists = rawArtists.map(it => ({
      ...it,
      alias: it.alias?.join(' / ') || '',
      trans: (it as any).trans || '',
    }))
    searchState.artistTotal =
      (artistsRes as any)?.result?.artistCount ?? searchState.artists.length

    searchState.albums = transformAlbums(albumsRes as Record<string, unknown>)
    searchState.albumTotal =
      (albumsRes as any)?.result?.albumCount ?? searchState.albums.length
  } catch {
    if (generation !== searchGeneration) return
    searchState.isLoadError = true
    searchState.artists = []
    searchState.albums = []
  } finally {
    if (generation === searchGeneration) searchState.isLoading = false
  }
}

const clearSearch = () => {
  ++searchGeneration
  searchState.isLoading = false
  if (searchDebounceTimer) clearTimeout(searchDebounceTimer)
  searchState.keyword = ''
  searchState.appliedKeyword = ''
  searchState.isSearching = false
  searchState.artists = []
  searchState.albums = []
  searchState.artistTotal = 0
  searchState.albumTotal = 0
  searchState.activeTab = 'all'
}

// 监听分类条件变动即时重新加载
watch([type, area, initial], () => loadArtists(true))

onMounted(() => loadArtists(true))
onBeforeUnmount(() => {
  ++artistGeneration
  ++searchGeneration
  if (searchDebounceTimer) clearTimeout(searchDebounceTimer)
})
</script>

<template>
  <div class="flex h-full flex-1 flex-col overflow-hidden">
    <!-- 顶部控制与专属搜索区 -->
    <div class="glass-card mx-1 sm:mx-2 mt-1 mb-3 shrink-0 p-3 sm:p-4 transition-all">
      <!-- 第一栏：板块标题与专属搜索框 -->
      <div class="flex flex-col lg:flex-row lg:items-center justify-between gap-3 pb-3 border-b border-white/5">
        <div class="flex shrink-0 items-center gap-2.5">
          <div class="flex h-8 w-8 items-center justify-center rounded-lg bg-sky-500/20 text-sky-400">
            <span class="icon-[mdi--account-music] h-5 w-5" />
          </div>
          <h1 class="text-primary text-base sm:text-lg font-bold tracking-tight">
            {{ t('routes.artists') }}
          </h1>
        </div>

        <!-- 专属搜索框容器 -->
        <div class="flex min-w-0 items-center gap-2 w-full lg:w-auto">
          <div class="relative min-w-0 flex-1 lg:w-80 group">
            <span
              class="icon-[mdi--magnify] absolute left-3.5 top-1/2 -translate-y-1/2 h-4 w-4 text-primary/40 transition-colors group-focus-within:text-sky-400"
            />
            <input
              v-model="searchState.keyword"
              type="text"
              :placeholder="t('artists.searchPlaceholder')"
              class="w-full rounded-full border border-white/10 bg-white/5 py-1.5 pl-9 pr-8 text-xs sm:text-sm text-primary placeholder:text-primary/40 outline-none backdrop-blur-md transition-all focus:border-sky-500/50 focus:bg-white/10 focus:ring-2 focus:ring-sky-500/20"
              @input="onSearchInput"
              @keyup.enter="triggerSearch()"
            />
            <button
              v-if="searchState.keyword"
              class="absolute right-2.5 top-1/2 -translate-y-1/2 flex h-4 w-4 items-center justify-center rounded-full text-primary/40 hover:text-white"
              :title="t('artists.clearSearch')"
              @click="clearSearch"
            >
              <span class="icon-[mdi--close-circle] h-3.5 w-3.5" />
            </button>
          </div>

          <button
            class="shrink-0 flex items-center gap-1.5 rounded-full bg-sky-500/20 hover:bg-sky-500/30 border border-sky-500/30 px-3.5 py-1.5 text-xs font-medium text-sky-400 transition-all active:scale-95 cursor-pointer"
            :aria-label="t('common.search.label')"
            @click="triggerSearch()"
          >
            <span class="icon-[mdi--magnify] h-3.5 w-3.5" />
            <span class="hidden sm:inline">{{ t('common.search.label') }}</span>
          </button>

          <button
            v-if="searchState.isSearching"
            class="shrink-0 flex items-center gap-1 rounded-full bg-white/10 hover:bg-white/15 border border-white/10 px-3 py-1.5 text-xs text-primary/80 transition-all cursor-pointer"
            :aria-label="t('artists.backToBrowse')"
            @click="clearSearch"
          >
            <span class="icon-[mdi--arrow-left] h-3.5 w-3.5" />
            <span class="hidden sm:inline">{{ t('artists.backToBrowse') }}</span>
          </button>
        </div>
      </div>

      <div v-if="!searchState.isSearching" class="space-y-1.5 pt-3">
        <FilterRow v-model="area" :label="t('artists.area') + ':'" :options="areaOptions" />
        <FilterRow v-model="type" :label="t('artists.type') + ':'" :options="typeOptions" />
        <FilterRow
          v-model="initial"
          :label="t('artists.initial') + ':'"
          :options="initialOptions"
          scroll="horizontal"
        />
        <FilterRow
          :model-value="selectedStyle"
          :label="t('artists.genre') + ':'"
          :options="styleOptions"
          @update:model-value="selectStyle"
        />
        <FilterRow v-model="sortBy" :label="t('artists.sortBy') + ':'" :options="sortOptions">
          <template #actions>
            <button
              type="button"
              class="inline-flex min-h-8 cursor-pointer items-center gap-1 rounded-lg px-2.5 py-1 text-xs text-secondary transition-colors hover:bg-hover-glass hover:text-primary focus-visible:outline-2 focus-visible:-outline-offset-2 focus-visible:[outline-color:var(--glass-focus-outline)]"
              @click="resetFilters"
            >
              <span class="icon-[mdi--restart] h-3.5 w-3.5 shrink-0" aria-hidden="true" />
              <span>{{ t('artists.resetFilters') }}</span>
            </button>
          </template>
        </FilterRow>
      </div>

      <!-- 搜索状态下的信息条与 Tab 切换 -->
      <div v-else class="grid gap-2 pt-3">
        <div class="flex items-center gap-2">
          <span class="text-primary text-xs sm:text-sm font-semibold">
            “{{ searchState.appliedKeyword }}”
          </span>
          <span class="text-primary/40 text-xs">
            {{
              t('artists.searchResultCount', {
                artists: searchState.artistTotal,
                albums: searchState.albumTotal,
              })
            }}
          </span>
        </div>

        <FilterRow
          v-model="searchState.activeTab"
          :label="t('artists.results') + ':'"
          :options="searchOptions"
        />
      </div>
    </div>

    <!-- 主展示区：分类模式 或 搜索模式 -->
    <div class="flex-1 overflow-auto px-1 sm:px-2 pb-6">
      <!-- ═══════════════════════════════════════════════ -->
      <!-- 1. 专属搜索结果展示                             -->
      <!-- ═══════════════════════════════════════════════ -->
      <template v-if="searchState.isSearching">
        <!-- 搜索中加载骨架屏 -->
        <PageSkeleton
          v-if="searchState.isLoading"
          :sections="['grid']"
          :grid-count="12"
        />

        <!-- 空结果状态 -->
        <div
          v-else-if="!searchState.artists.length && !searchState.albums.length"
          class="flex flex-col items-center justify-center py-20 text-center"
        >
          <div class="mb-4 flex h-16 w-16 items-center justify-center rounded-full bg-white/5 text-primary/30">
            <span class="icon-[mdi--account-search-outline] h-8 w-8" />
          </div>
          <p class="text-primary/70 text-sm font-medium">
            {{ t('artists.noResults') }}
          </p>
          <p class="text-primary/40 text-xs mt-1 max-w-sm">
            未检索到包含「{{ searchState.appliedKeyword }}」的歌手或专辑，您可以尝试其他关键词。
          </p>
          <button
            class="mt-4 rounded-lg bg-sky-500/20 px-4 py-2 text-xs font-medium text-sky-400 hover:bg-sky-500/30 transition-all cursor-pointer"
            @click="clearSearch"
          >
            {{ t('artists.backToBrowse') }}
          </button>
        </div>

        <!-- 搜索结果内容区 -->
        <div v-else class="space-y-6">
          <!-- 匹配歌手模块（在 'all' 或 'artists' 下展示） -->
          <section
            v-if="
              (searchState.activeTab === 'all' || searchState.activeTab === 'artists') &&
              searchState.artists.length
            "
          >
            <div class="flex items-center justify-between mb-3 px-1">
              <h2 class="text-primary text-sm font-bold flex items-center gap-1.5">
                <span class="icon-[mdi--account] h-4 w-4 text-sky-400" />
                <span>{{ t('artists.tabs.artists') }}</span>
                <span class="text-primary/40 text-xs font-normal">({{ searchState.artists.length }})</span>
              </h2>
            </div>

            <div class="grid grid-cols-2 gap-4 sm:grid-cols-3 md:grid-cols-4 lg:grid-cols-5 xl:grid-cols-6">
              <router-link
                v-for="artist in searchState.artists"
                :key="artist.id"
                :to="`/artist/${artist.id}`"
                class="glass-card group flex flex-col items-center cursor-pointer overflow-hidden p-3 transition-all duration-300 hover:bg-white/10 hover:border-sky-500/30 hover:-translate-y-0.5"
              >
                <div class="relative mb-2 aspect-square w-full overflow-hidden rounded-full shadow-md">
                  <LazyImage
                    :src="formatCoverUrl(artist.picUrl, { size: 300, artist: artist.name })"
                    :alt="artist.name"
                    class="h-full w-full object-cover transition-transform duration-300 group-hover:scale-105"
                  />
                </div>
                <span class="text-primary min-w-0 whitespace-normal wrap-anywhere text-xs sm:text-sm font-medium transition-colors group-hover:text-sky-400">
                  {{ artist.name }}
                </span>
              </router-link>
            </div>
          </section>

          <!-- 歌手专辑模块（在 'all' 或 'albums' 下展示） -->
          <section
            v-if="
              (searchState.activeTab === 'all' || searchState.activeTab === 'albums') &&
              searchState.albums.length
            "
          >
            <div class="flex items-center justify-between mb-3 px-1">
              <h2 class="text-primary text-sm font-bold flex items-center gap-1.5">
                <span class="icon-[mdi--album] h-4 w-4 text-sky-400" />
                <span>{{ t('artists.tabs.albums') }}</span>
                <span class="text-primary/40 text-xs font-normal">({{ searchState.albums.length }})</span>
              </h2>
            </div>

            <div class="grid grid-cols-2 gap-4 sm:grid-cols-3 md:grid-cols-4 lg:grid-cols-5 xl:grid-cols-6">
              <router-link
                v-for="album in searchState.albums"
                :key="album.id"
                :to="`/album/${album.id}`"
                class="glass-card group cursor-pointer overflow-hidden p-2.5 transition-all duration-300 hover:bg-white/10 hover:border-sky-500/30 hover:-translate-y-0.5"
              >
                <div class="relative mb-2 aspect-square overflow-hidden rounded-lg shadow-md">
                  <LazyImage
                    :src="formatCoverUrl(album.picUrl, { size: 300, artist: album.artist })"
                    :alt="album.name"
                    class="h-full w-full object-cover transition-transform duration-300 group-hover:scale-105"
                  />
                  <div
                    class="absolute inset-0 flex items-center justify-center bg-black/0 opacity-0 transition-all group-hover:bg-black/30 group-hover:opacity-100"
                  >
                    <span class="icon-[mdi--play-circle] h-10 w-10 text-white" />
                  </div>
                </div>
                <div>
                  <p class="text-primary min-w-0 whitespace-normal wrap-anywhere text-xs sm:text-sm font-medium group-hover:text-sky-400 transition-colors">
                    {{ album.name }}
                  </p>
                  <router-link
                    v-if="album.artistId"
                    :to="`/artist/${album.artistId}`"
                    class="text-primary/60 hover:text-sky-400 min-w-0 whitespace-normal wrap-anywhere text-[11px] block transition-colors mt-0.5"
                    @click.stop
                  >
                    {{ album.artist }}
                  </router-link>
                  <p v-else class="text-primary/60 min-w-0 whitespace-normal wrap-anywhere text-[11px] mt-0.5">
                    {{ album.artist }}
                  </p>
                </div>
              </router-link>
            </div>
          </section>
        </div>
      </template>

      <!-- ═══════════════════════════════════════════════ -->
      <!-- 2. 分类筛选浏览列表                             -->
      <!-- ═══════════════════════════════════════════════ -->
      <template v-else>
        <PageSkeleton v-if="state.isPageLoading && !state.artists.length" :sections="['grid']" />
        <div v-else class="grid grid-cols-2 gap-4 sm:grid-cols-3 md:grid-cols-4 lg:grid-cols-5 xl:grid-cols-6">
          <router-link
            v-for="artist in sortedArtists"
            :key="artist.id"
            :to="`/artist/${artist.id}`"
            class="glass-card group flex flex-col items-center cursor-pointer overflow-hidden p-3 transition-all duration-300 hover:bg-white/10 hover:border-sky-500/30 hover:-translate-y-0.5"
          >
            <div class="relative mb-2 aspect-square w-full overflow-hidden rounded-full shadow-md">
              <LazyImage
                :src="formatCoverUrl(artist.picUrl, { size: 300, artist: artist.name })"
                :alt="artist.name"
                class="h-full w-full object-cover transition-transform duration-300 group-hover:scale-105"
              />
            </div>
            <span class="text-primary min-w-0 whitespace-normal wrap-anywhere text-xs sm:text-sm font-medium transition-colors group-hover:text-sky-400">
              {{ artist.name }}
            </span>
          </router-link>
        </div>

        <!-- 自动流式触底加载与超时自愈重试 -->
        <InfiniteScroll
          :loading="state.isLoadingMore"
          :has-more="state.hasMore"
          :error="state.isLoadError"
          :empty="!state.artists.length"
          :loading-text="t('common.loading')"
          :retry-text="t('artists.loadMore')"
          :reset-text="$t('components.infiniteScroll.reset')"
          @load="loadArtists(false)"
          @retry="loadArtists(false)"
          @reset="resetFilters"
        />
      </template>
    </div>
  </div>
</template>
