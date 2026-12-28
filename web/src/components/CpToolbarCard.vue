<script setup lang="ts">
/** 列表页共用的标题、操作区和表格容器。 */
import { NCard } from 'naive-ui';

defineProps<{ title?: string }>();
</script>

<template>
  <NCard size="small" :bordered="true" class="cp-tool-card">
    <div class="cp-tool-head">
      <div v-if="title || $slots.left" class="cp-tool-left">
        <h2 v-if="title" class="cp-tool-title">{{ title }}</h2>
        <slot name="left" />
      </div>
      <div v-if="$slots.right" class="cp-tool-right"><slot name="right" /></div>
    </div>
    <div class="cp-tool-body"><slot /></div>
  </NCard>
</template>

<style scoped>
.cp-tool-head, .cp-tool-left, .cp-tool-right {
  display: flex;
  align-items: center;
  flex-wrap: wrap;
  gap: var(--space-2);
  max-width: 100%;
  min-width: 0;
}
.cp-tool-head { justify-content: space-between; gap: var(--space-3); margin-bottom: var(--space-4); }
.cp-tool-head:empty, .cp-tool-left:empty, .cp-tool-right:empty { display: none; }
.cp-tool-right { margin-left: auto; }
.cp-tool-title {
  margin: 0 var(--space-2) 0 0;
  font-size: var(--fs-title);
  font-weight: 600;
  line-height: var(--lh-title);
  color: var(--cp-text-strong);
  overflow-wrap: anywhere;
}
.cp-tool-body { min-width: 0; }
@media (max-width: 640px) {
  .cp-tool-right { margin-left: 0; flex: 1 1 100%; gap: 8px; }
  .cp-tool-right > :deep(.n-input) { flex: 1 1 144px; min-width: 0; }
  .cp-tool-right > :deep(.n-select) { flex: 1 1 128px; min-width: 0; }
  .cp-tool-head { margin-bottom: 12px; }
}
</style>
