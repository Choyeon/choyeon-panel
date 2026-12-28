<script setup lang="ts">
import { computed, nextTick, onBeforeUnmount, onMounted, ref, watch, type VNode } from 'vue';
import { NIcon, NInput, NModal, type InputInst } from 'naive-ui';
import { icons } from '../icons';

const props = defineProps<{
  items: { key: string; label: string; icon: () => VNode }[];
  mobile: boolean;
}>();
const emit = defineEmits<{ select: [key: string] }>();
const visible = ref(false);
const query = ref('');
const current = ref(0);
const input = ref<InputInst>();
const results = computed(() => {
  const term = query.value.trim().toLowerCase();
  return props.items.filter(item => item.label.includes(term) || item.key.includes(term));
});
const shortcut = /Mac|iPhone|iPad/.test(navigator.platform) ? '⌘ K' : 'Ctrl K';
watch(results, () => { current.value = 0; reveal(); });

function open() {
  query.value = '';
  current.value = 0;
  visible.value = true;
}
function select(index: number) {
  const item = results.value[index];
  if (!item) return;
  visible.value = false;
  emit('select', item.key);
}
function reveal() {
  nextTick(() => document.getElementById('page-option-' + current.value)?.scrollIntoView({ block: 'nearest' }));
}
function navigate(event: KeyboardEvent) {
  if (event.isComposing || !results.value.length) return;
  if (event.key === 'Enter') {
    event.preventDefault();
    select(current.value);
  } else if (event.key === 'ArrowDown' || event.key === 'ArrowUp') {
    event.preventDefault();
    const count = results.value.length;
    current.value = (current.value + (event.key === 'ArrowDown' ? 1 : -1) + count) % count;
    reveal();
  }
}
function onShortcut(event: KeyboardEvent) {
  if (event.defaultPrevented || event.isComposing || event.altKey || event.shiftKey) return;
  if (!(event.ctrlKey || event.metaKey) || event.key.toLowerCase() !== 'k') return;
  if (document.querySelector('.n-modal, .n-drawer, .xterm') || visible.value) return;
  event.preventDefault();
  open();
}
onMounted(() => window.addEventListener('keydown', onShortcut));
onBeforeUnmount(() => window.removeEventListener('keydown', onShortcut));
</script>

<template>
  <button type="button" class="finder" aria-label="搜索页面" aria-haspopup="dialog" @click="open">
    <NIcon :component="icons.SearchOutline" :size="18" />
    <template v-if="!mobile">搜索页面 <kbd>{{ shortcut }}</kbd></template>
  </button>
  <NModal v-model:show="visible" preset="card" title="搜索页面" class="finder-dialog"
          style="width: 460px; max-width: 94vw" @after-enter="input?.focus()">
    <NInput ref="input" v-model:value="query" placeholder="输入页面名称或路径" clearable
            :input-props="{ 'aria-label': '页面名称或路径', role: 'combobox', 'aria-controls': 'page-results',
              'aria-expanded': true, 'aria-activedescendant': results.length ? 'page-option-' + current : undefined }"
            @keydown="navigate">
      <template #prefix><NIcon :component="icons.SearchOutline" /></template>
    </NInput>
    <div id="page-results" class="results" role="listbox" aria-label="页面">
      <button v-for="(item, index) in results" :id="'page-option-' + index" :key="item.key"
              type="button" role="option" :aria-selected="index === current" tabindex="-1"
              @click="select(index)">
        <component :is="item.icon" />{{ item.label }}
        <span class="mono">{{ item.key }}</span>
      </button>
    </div>
    <p v-if="!results.length" role="status">没有匹配的页面，请换个关键词</p>
  </NModal>
</template>

<style scoped>
.finder, .results button {
  display: flex;
  gap: var(--space-2);
  align-items: center;
  font: inherit;
  border-radius: var(--radius);
  cursor: pointer;
}
.finder {
  padding: 0 8px 0 12px;
  height: 32px;
  font-size: var(--fs-sm);
  color: var(--cp-text-dim);
  border: 1px solid var(--cp-border);
  background: var(--cp-bg-2);
}
kbd {
  padding: 0 4px;
  margin-left: 16px;
  border: 1px solid var(--cp-border);
  border-radius: var(--radius-sm);
  background: var(--cp-bg-1);
  color: var(--cp-text-dim);
  font: 12px/18px var(--font-mono);
}
.results { max-height: min(360px, calc(var(--viewport-h) * 0.5)); overflow-y: auto; margin-top: var(--space-3); }
.results button { background: none; color: var(--cp-text); padding: 0 12px; height: 40px; width: 100%; border: none; }
.results .mono { margin-left: auto; color: var(--cp-text-mute); font-size: var(--fs-xs); }
.results button[aria-selected=true] { background: var(--cp-selected); color: var(--cp-brand); }
.finder:hover, .results button:hover { background: var(--cp-hover); color: var(--cp-brand); }
p { color: var(--cp-text-dim); text-align: center; }
@media (max-width: 900px) {
  .finder { width: 44px; height: 44px; justify-content: center; border: none; background: transparent; }
  .results button { height: 44px; }
}
</style>
