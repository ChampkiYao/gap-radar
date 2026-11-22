<script setup lang="ts">
/**
 * 应用外壳：顶栏（品牌 + 导航 + 状态）+ 主内容区。
 *
 * 布局用 Element Plus 的 el-container，不加自定义 CSS 框架——个人工具没必要。
 */
import { computed } from 'vue';
import { useRoute } from 'vue-router';
import { NAV_ITEMS } from '@/router';
import { useAppStore } from '@/stores/app';

const route = useRoute();
const app = useAppStore();

/** el-menu 的 default-active 要跟着路由走，刷新后菜单才不会丢高亮。 */
const activePath = computed(() => route.path);
</script>

<template>
  <el-container class="app-shell">
    <el-header class="app-header" height="56px">
      <div class="brand">
        <span class="brand-mark">GR</span>
        <span class="brand-name">Gap Radar</span>
        <el-tag size="small" type="info" effect="plain">v{{ app.version }}</el-tag>
        <el-tag v-if="app.mockEnabled" size="small" type="warning" effect="plain">MOCK</el-tag>
      </div>

      <el-menu
        :default-active="activePath"
        class="app-nav"
        mode="horizontal"
        router
        :ellipsis="false"
      >
        <el-menu-item v-for="item in NAV_ITEMS" :key="item.path" :index="item.path">
          {{ item.title }}
        </el-menu-item>
      </el-menu>
    </el-header>

    <el-main class="app-main">
      <router-view />
    </el-main>
  </el-container>
</template>

<style scoped>
.app-shell {
  min-height: 100vh;
}

.app-header {
  display: flex;
  align-items: center;
  gap: 24px;
  border-bottom: 1px solid var(--el-border-color-light);
  background: var(--el-bg-color);
}

.brand {
  display: flex;
  align-items: center;
  gap: 8px;
  white-space: nowrap;
}

.brand-mark {
  display: inline-flex;
  align-items: center;
  justify-content: center;
  width: 28px;
  height: 28px;
  border-radius: 8px;
  background: var(--el-color-primary);
  color: #fff;
  font-size: 12px;
  font-weight: 700;
}

.brand-name {
  font-size: 15px;
  font-weight: 600;
}

.app-nav {
  flex: 1;
  border-bottom: none;
}

.app-main {
  padding: 20px 24px 40px;
  max-width: 1400px;
  width: 100%;
  margin: 0 auto;
}
</style>
