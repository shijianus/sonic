<script setup lang="ts" generic="T extends string | number">
const props = defineProps<{
  label: string
  options: readonly { key: T; label: string; icon?: string }[]
  modelValue?: T
  scroll?: 'horizontal' | 'vertical'
  optionsClass?: string
}>()

const emit = defineEmits<{
  'update:modelValue': [value: T]
}>()

const optionsRef = ref<HTMLElement | null>(null)
const trackRef = ref<HTMLElement | null>(null)
const optionsId = `filter-options-${Math.random().toString(36).slice(2)}`
const scrollState = reactive({ position: 0, max: 0, ratio: 1, viewport: 0 })
let observer: ResizeObserver | undefined
let dragOffset: number | null = null
const vertical = computed(() => props.scroll === 'vertical')
const updateScrollState = () => {
  const element = optionsRef.value
  if (!element || !props.scroll) return
  const viewport = vertical.value ? element.clientHeight : element.clientWidth
  const total = vertical.value ? element.scrollHeight : element.scrollWidth
  scrollState.viewport = viewport
  scrollState.max = Math.max(0, total - viewport)
  scrollState.position = vertical.value ? element.scrollTop : element.scrollLeft
  scrollState.ratio = Math.max(0.15, total ? viewport / total : 1)
}
const thumbStyle = computed(() => {
  const size = Math.min(1, scrollState.ratio)
  const offset = scrollState.max ? (scrollState.position / scrollState.max) * (1 - size) * 100 : 0
  return vertical.value
    ? { height: `${size * 100}%`, top: `${offset}%` }
    : { width: `${size * 100}%`, left: `${offset}%` }
})
const scrollToPosition = (position: number) => {
  const element = optionsRef.value
  if (!element) return
  const value = Math.min(scrollState.max, Math.max(0, position))
  if (vertical.value) element.scrollTop = value
  else element.scrollLeft = value
  updateScrollState()
}
const moveScrollbar = (event: PointerEvent) => {
  if (dragOffset === null || !trackRef.value) return
  const rect = trackRef.value.getBoundingClientRect()
  const length = vertical.value ? rect.height : rect.width
  const offset = (vertical.value ? event.clientY - rect.top : event.clientX - rect.left) - dragOffset
  scrollToPosition(offset / Math.max(1, length * (1 - scrollState.ratio)) * scrollState.max)
}
const startScrollbar = (event: PointerEvent) => {
  const rect = trackRef.value?.getBoundingClientRect()
  if (!rect || !trackRef.value) return
  const thumb = trackRef.value.firstElementChild?.getBoundingClientRect()
  const point = vertical.value ? event.clientY : event.clientX
  const start = thumb ? (vertical.value ? thumb.top : thumb.left) : 0
  const size = thumb ? (vertical.value ? thumb.height : thumb.width) : 0
  dragOffset = thumb && point >= start && point <= start + size ? point - start : size / 2
  trackRef.value.setPointerCapture(event.pointerId)
  moveScrollbar(event)
}
const scrollbarKey = (event: KeyboardEvent) => {
  const delta = ({ ArrowDown: 40, ArrowRight: 40, ArrowUp: -40, ArrowLeft: -40,
    PageDown: scrollState.viewport, PageUp: -scrollState.viewport } as Record<string, number>)[event.key]
  if (delta === undefined && event.key !== 'Home' && event.key !== 'End') return
  event.preventDefault()
  scrollToPosition(event.key === 'Home' ? 0 : event.key === 'End' ? scrollState.max : scrollState.position + delta)
}
onMounted(() => {
  observer = new ResizeObserver(updateScrollState)
  if (optionsRef.value) observer.observe(optionsRef.value)
  updateScrollState()
})
onBeforeUnmount(() => observer?.disconnect())
watch(() => props.options, async () => { await nextTick(); updateScrollState() })
watch(() => props.modelValue, async () => {
  await nextTick()
  const container = optionsRef.value
  const selected = container?.querySelector<HTMLElement>('[aria-pressed="true"]')
  if (!container || !selected || !props.scroll) return
  const parent = container.getBoundingClientRect()
  const child = selected.getBoundingClientRect()
  if (child.left < parent.left) container.scrollLeft -= parent.left - child.left
  else if (child.right > parent.right) container.scrollLeft += child.right - parent.right
  if (child.top < parent.top) container.scrollTop -= parent.top - child.top
  else if (child.bottom > parent.bottom) container.scrollTop += child.bottom - parent.bottom
  updateScrollState()
})
</script>

<template>
  <div
    class="grid grid-cols-[5rem_minmax(0,1fr)] items-start gap-2 sm:grid-cols-[5.75rem_minmax(0,1fr)]"
  >
    <span class="min-w-0 py-2 text-xs leading-4 font-medium wrap-anywhere text-secondary">
      {{ label }}
    </span>
    <div class="relative min-w-0">
      <div
        ref="optionsRef"
        :id="optionsId"
        class="filter-options flex min-w-0 items-start gap-1"
        :class="[
          optionsClass,
          scroll === 'horizontal' ? 'filter-options-horizontal overflow-x-auto' : 'flex-wrap',
          scroll === 'vertical' && 'filter-options-vertical max-h-26 overflow-y-auto',
        ]"
        role="group"
        :aria-label="label"
        :tabindex="scroll ? 0 : undefined"
        @scroll="updateScrollState"
      >
        <button
          v-for="option in options"
          :key="option.key"
          type="button"
          class="filter-option inline-flex min-h-8 min-w-8 max-w-full shrink-0 cursor-pointer items-center justify-center gap-1.5 rounded-lg border px-2.5 py-1 text-left text-xs leading-4 font-medium transition-colors"
          :class="
            props.modelValue === option.key
              ? 'border-sky-500/40 bg-sky-500/20 text-[color:var(--glass-accent-text)]'
              : 'border-transparent text-secondary hover:bg-hover-glass hover:text-primary'
          "
          :aria-pressed="props.modelValue === option.key"
          @click="emit('update:modelValue', option.key)"
        >
          <span v-if="option.icon" :class="[option.icon, 'h-3.5 w-3.5 shrink-0']" aria-hidden="true" />
          <span class="min-w-0 wrap-anywhere">{{ option.label }}</span>
        </button>
        <slot name="actions" />
      </div>
      <div
        v-if="scroll && scrollState.max > 1"
        ref="trackRef"
        role="scrollbar"
        tabindex="0"
        :aria-label="label"
        :aria-controls="optionsId"
        :aria-orientation="vertical ? 'vertical' : 'horizontal'"
        :aria-valuemin="0"
        :aria-valuemax="Math.round(scrollState.max)"
        :aria-valuenow="Math.round(scrollState.position)"
        class="filter-scroll-track"
        :class="vertical ? 'filter-scroll-track-vertical' : 'filter-scroll-track-horizontal'"
        @pointerdown.prevent="startScrollbar"
        @pointermove="moveScrollbar"
        @pointerup="dragOffset = null"
        @lostpointercapture="dragOffset = null"
        @keydown="scrollbarKey"
      >
        <span class="filter-scroll-thumb" :style="thumbStyle" />
      </div>
    </div>
  </div>
</template>

<style scoped>
.filter-options-horizontal,
.filter-options-vertical {
  scrollbar-width: none;
}

.filter-options-vertical {
  padding-right: 12px;
}

.filter-options-horizontal {
  padding-bottom: 10px;
}

.filter-options::-webkit-scrollbar {
  display: none;
}

.filter-scroll-track {
  position: absolute;
  border-radius: 9999px;
  background: var(--glass-border-strong);
  touch-action: none;
  cursor: pointer;
}

.filter-scroll-track-vertical {
  top: 0;
  right: 0;
  bottom: 0;
  width: 8px;
}

.filter-scroll-track-horizontal {
  bottom: 0;
  left: 0;
  right: 0;
  height: 6px;
}

.filter-scroll-thumb {
  position: absolute;
  display: block;
  border-radius: inherit;
  background: var(--glass-text-muted);
  min-width: 6px;
  min-height: 6px;
}

.filter-scroll-track-vertical .filter-scroll-thumb {
  width: 100%;
}

.filter-scroll-track-horizontal .filter-scroll-thumb {
  height: 100%;
}

.filter-scroll-track:focus-visible,
.filter-options:focus-visible,
.filter-option:focus-visible {
  outline: 2px solid var(--glass-focus-outline);
  outline-offset: -2px;
}
</style>
