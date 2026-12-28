<script setup lang="ts">
defineProps<{ title: string; sub?: string }>();
</script>

<template>
  <div class="ph">
    <div class="ph-main">
      <h2 class="ph-title">{{ title }}</h2>
      <p v-if="sub" class="ph-sub">{{ sub }}</p>
    </div>
    <div v-if="$slots.actions" class="ph-actions"><slot name="actions" /></div>
  </div>
</template>

<style scoped>
.ph {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: var(--space-4);
  margin-bottom: var(--space-4);
  flex-wrap: wrap;
}
.ph-main { min-width: 0; flex: 1 1 280px; }
.ph-title {
  margin: 0;
  font-size: var(--fs-xl);
  line-height: 1.4;
  font-weight: 600;
  text-wrap: balance;
  color: var(--cp-text-strong);
  overflow-wrap: anywhere;
}
.ph-sub {
  margin: var(--space-1) 0 0;
  font-size: var(--fs-sm);
  max-width: 72em;
  color: var(--cp-text-mute);
  overflow-wrap: anywhere;
}
.ph-actions {
  display: flex;
  align-items: center;
  max-width: 100%;
  min-width: 0;
  gap: var(--space-2);
  flex-wrap: wrap;
  justify-content: flex-end;
}
.ph-actions > :deep(.n-tag) { max-width: 100%; height: auto; min-height: 24px; white-space: normal; overflow-wrap: anywhere; }
@media (max-width: 640px) {
  .ph-title { font-size: 20px; }
  .ph-sub { font-size: var(--fs-xs); }
  .ph-main { flex-basis: auto; }
  .ph { gap: var(--space-3); margin-bottom: var(--space-4); }
  .ph-actions { width: 100%; justify-content: flex-start; }
  .ph-actions > :deep(.n-input) { min-width: 0; flex: 1 1 160px; }
  .ph-actions > :deep(.n-select) { min-width: 0; flex: 1 1 108px; }
}
</style>
