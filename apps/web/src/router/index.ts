/**
 * 路由与导航的唯一来源：左侧菜单、面包屑、路由表都读 `NAV_ITEMS`。
 *
 * 现在六个页面都指向占位组件，后续每个 P0/P1/P2 任务只替换对应 component。
 */

import { createRouter, createWebHistory } from 'vue-router';
import type { RouteRecordRaw } from 'vue-router';

/** 一个导航项 = 一条路由 = 菜单里的一项。 */
export interface NavItem {
  path: string;
  title: string;
  /** 页面还没实现时，占位页显示的说明。 */
  hint: string;
}

/** 菜单顺序即用户使用顺序：先有岗位，再写简历，再匹配，最后看报告。 */
export const NAV_ITEMS: readonly NavItem[] = [
  { path: '/jobs', title: '岗位库', hint: '列表 + 薪资/经验/关键词筛选 + JD 详情抽屉 + JSON 导入' },
  { path: '/resume', title: '简历', hint: 'Markdown 编辑 + 技能/项目结构化' },
  { path: '/analysis', title: '匹配工作台', hint: '单岗/批量匹配、进度、花费统计' },
  { path: '/gap', title: '缺口报告', hint: 'Top5 缺口 + 出现率 + 优先级 + 导出 Markdown' },
  { path: '/crawl', title: '采集', hint: 'Playwright 采集、限速、暂停/续爬（P1）' },
  { path: '/settings', title: '设置', hint: 'LLM 配置、计价参数、缓存清理' },
];

const routes: RouteRecordRaw[] = [
  { path: '/', redirect: '/jobs' },
  ...NAV_ITEMS.map<RouteRecordRaw>((item) => ({
    path: item.path,
    name: item.path.slice(1),
    component: () => import('@/views/PlaceholderView.vue'),
    meta: { title: item.title, hint: item.hint },
  })),
  { path: '/:pathMatch(.*)*', redirect: '/jobs' },
];

export const router = createRouter({
  history: createWebHistory(),
  routes,
  scrollBehavior: () => ({ top: 0 }),
});

router.afterEach((to) => {
  const title = typeof to.meta['title'] === 'string' ? to.meta['title'] : 'Gap Radar';
  document.title = `${title} · Gap Radar`;
});
