<script setup lang="ts">
import { nextTick, ref, watch } from 'vue';
import { NCard } from 'naive-ui';

const props = defineProps<{
  tabs: { key: string; label: string; badge?: boolean }[];
  value: string;
}>();
const emit = defineEmits<{ update: [key: string] }>();

const strip = ref<HTMLElement>();
function revealSelection() {
  const container = strip.value;
  const active = container?.querySelector<HTMLElement>('[aria-selected=true]');
  if (!container || !active) return;
  // 只滚动页签条，切换内容时保持正文位置。
  const bounds = container.getBoundingClientRect();
  const tab = active.getBoundingClientRect();
  if (tab.left < bounds.left) container.scrollLeft += tab.left - bounds.left;
  else if (tab.right > bounds.right) container.scrollLeft += tab.right - bounds.right;
}
watch(() => props.value, () => nextTick(revealSelection), { immediate: true });
function onKey(event: KeyboardEvent, index: number) {
  const count = props.tabs.length;
  const positions: Record<string, number> = {
    ArrowLeft: (index + count - 1) % count, ArrowRight: (index + 1) % count,
    Home: 0, End: count - 1,
  };
  if (!(event.key in positions)) return;
  event.preventDefault();
  const next = positions[event.key];
  strip.value?.querySelectorAll('button')[next]?.focus({ preventScroll: true });
  emit('update', props.tabs[next].key);
}
</script>

<template>
  <NCard size="small" :bordered="true" :content-style="{ padding: '0' }" class="ptb-card">
    <div class="ptb">
      <div ref="strip" class="ptb-tabs" role="tablist" aria-label="功能页签">
        <button
          v-for="(t, index) in tabs" :key="t.key" type="button" role="tab"
          class="ptb-tab cp-press" :class="{ on: t.key === value }"
          :tabindex="t.key === value ? 0 : -1" @keydown="onKey($event, index)"
          :aria-selected="t.key === value" @click="emit('update', t.key)"
        >
          <span class="ptb-dot" :class="{ show: t.badge }" aria-hidden="true"></span>{{ t.label }}
        </button>
      </div>
      <div class="ptb-extra"><slot name="extra" /></div>
    </div>
  </NCard>
</template>

<style scoped>
.ptb { display: flex; flex-wrap: wrap; align-items: center; gap: 0 12px; padding: 0 12px; min-width: 0; }
.ptb-tabs { display: flex; flex: 1 1 auto; min-width: 0; overflow-x: auto; overscroll-behavior-inline: contain; gap: 4px; }
.ptb-tab {
  flex-shrink: 0;
  padding: 0 12px;
  min-height: 48px;
  color: var(--cp-text-dim);
  background: none;
  font: inherit;
  font-size: var(--fs-sm);
  border: 0;
  border-bottom: 2px solid transparent;
  cursor: pointer;
  transition: color var(--dur) var(--ease), border-color var(--dur) var(--ease);
}
.ptb-tab:hover { color: var(--cp-brand); background: var(--cp-hover); }
.ptb-tab:focus-visible { outline-offset: -3px; }
.ptb-tab.on { color: var(--cp-brand); border-color: currentColor; font-weight: 600; }
.ptb-extra { display: flex; min-width: 0; max-width: 100%; align-items: center; gap: 8px; flex-wrap: wrap; padding-block: 8px; margin-left: auto; }
.ptb-extra:empty { display: none; }
.ptb-dot { display: none; width: 6px; height: 6px; border-radius: 50%; background: var(--cp-err); margin-right: 4px; }
.ptb-dot.show { display: inline-block; }
@media (max-width: 900px) {
  .ptb { padding: 0 8px; }
  .ptb-tabs { flex-basis: 100%; }
  .ptb-extra { width: 100%; justify-content: flex-end; border-top: 1px solid var(--cp-line); }
}
</style>
