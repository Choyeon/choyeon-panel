<script setup lang="ts">
defineProps<{ text?: string; hint?: string }>();
</script>

<template>
  <div class="eb" role="status">
    <svg width="32" height="32" viewBox="0 0 48 48" fill="none" stroke="currentColor" stroke-width="2" opacity="0.65" aria-hidden="true">
      <rect x="6" y="10" width="36" height="28" rx="3" />
      <path d="M6 18h36M14 27h10" />
    </svg>
    <p>{{ text || '暂无数据' }}</p>
    <p v-if="hint" class="eb-hint cp-break">{{ hint }}</p>
    <slot />
  </div>
</template>

<style scoped>
.eb {
  display: flex;
  flex-direction: column;
  align-items: center;
  gap: var(--space-2);
  min-width: 0;
  width: 100%;
  white-space: normal;
  overflow-wrap: anywhere;
  padding: var(--space-6) var(--space-4);
  color: var(--cp-text-mute);
  font-size: var(--fs-sm);
  text-align: center;
}
.eb p {
  margin: 0;
  max-width: min(42em, 100%);
  line-height: 1.6;
}
.eb-hint {
  font-size: var(--fs-2xs);
  line-height: 1.5;
  color: var(--cp-text-dim);
}
@media (max-width: 640px) {
  .eb { padding: var(--space-4) var(--space-2); }
}
</style>
