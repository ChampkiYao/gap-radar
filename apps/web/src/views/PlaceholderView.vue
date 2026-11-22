<script setup lang="ts">
/**
 * 占位页：路由已通、菜单已亮，但功能还没实现时的落地页。
 *
 * 直接读 route.meta，不接 props——路由配置里已经写好了 title / hint。
 */
import { computed } from 'vue';
import { useRoute } from 'vue-router';

const route = useRoute();

const title = computed(() => (typeof route.meta['title'] === 'string' ? route.meta['title'] : '页面'));
const hint = computed(() => (typeof route.meta['hint'] === 'string' ? route.meta['hint'] : ''));
</script>

<template>
  <section class="page">
    <header class="page-head">
      <h1 class="page-title">{{ title }}</h1>
      <el-tag type="warning" effect="plain">待实现</el-tag>
    </header>

    <el-card shadow="never">
      <p class="page-tip">这一页的骨架与路由已就位，接下来会按 P0 → P1 → P2 逐步替换成真实功能。</p>
      <p v-if="hint" class="page-hint">计划内容：{{ hint }}</p>
    </el-card>
  </section>
</template>

<style scoped>
.page-tip {
  margin: 0 0 8px;
  color: var(--el-text-color-primary);
}

.page-hint {
  margin: 0;
  color: var(--el-text-color-secondary);
  font-size: 13px;
}
</style>
