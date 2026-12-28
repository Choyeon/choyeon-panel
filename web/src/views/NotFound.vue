<script setup lang="ts">
import { NResult } from 'naive-ui';
import { NButton } from '../ui';
import { useRouter } from 'vue-router';

const router = useRouter();
</script>

<template>
  <div class="nf">
    <NResult status="404" title="页面不存在" description="请检查链接，或返回总览查找其他页面。">
      <template #icon><span class="nf-code mono">404</span></template>
      <template #footer>
        <NButton type="primary" size="small" @click="router.push('/dashboard')">回到总览</NButton>
      </template>
    </NResult>
  </div>
</template>

<style scoped>
.nf-code { font-size: var(--fs-3xl); color: var(--cp-text-dim); }
.nf {
  display: flex;
  align-items: center;
  justify-content: center;
  min-height: calc(var(--viewport-h) - var(--header-h) - var(--footer-h) - 2 * var(--page-pad));
}
</style>
