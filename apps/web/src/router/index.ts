/**
 * 路由与导航的唯一来源：左侧菜单、面包屑、路由表都读 `NAV_ITEMS`。
 *
 * 现在只有岗位库是真实页面，其余五个指向占位组件，后续每个任务只替换对应 component。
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
  { path: '/overview', title: '概览', hint: '岗位、匹配、缺口与采集状态一屏看' },
  { path: '/jobs', title: '岗位库', hint: '列表 + 薪资/经验/关键词筛选 + JD 详情抽屉 + 粘贴 JD' },
  { path: '/companies', title: '公司', hint: '同公司多岗位聚合 + 外包/挂岗/重复发布提示' },
  { path: '/career', title: '转岗', hint: '到目标角色还差什么、按什么顺序补' },
  { path: '/resume', title: '简历', hint: '文件解析 + Markdown 编辑 + 技能/项目结构化' },
  { path: '/profile', title: '档案', hint: 'AI 结构化档案：优势、差距、推荐方向、改写原则' },
  { path: '/analysis', title: '匹配工作台', hint: '单岗/批量匹配、进度、花费统计' },
  { path: '/applications', title: '投递', hint: '投递状态、跟进提醒、转化漏斗' },
  { path: '/salary', title: '薪资', hint: '同岗位薪资分位 + 匹配分档对应薪资' },
  { path: '/interviews', title: '面试', hint: '面试问题、复盘与结果记录' },
  { path: '/gap', title: '缺口报告', hint: 'Top5 缺口 + 出现率 + 优先级 + 导出 Markdown' },
  { path: '/triage', title: '整理', hint: '过期清理 + 低性价比/不匹配归档（可转岗单独保留）' },
  { path: '/crawl', title: '采集', hint: 'Playwright 采集、限速、暂停/续爬' },
  { path: '/settings', title: '设置', hint: 'LLM 配置、招呼语偏好、黑名单' },
];

/**
 * 已实现的页面登记在这里；没登记的走占位页。
 * 加页面时只加一行映射，不改路由表结构。
 */
const VIEW_COMPONENTS: Record<string, RouteRecordRaw['component']> = {
  '/overview': () => import('@/views/OverviewView.vue'),
  '/jobs': () => import('@/views/JobsView.vue'),
  '/companies': () => import('@/views/CompaniesView.vue'),
  '/career': () => import('@/views/CareerView.vue'),
  '/resume': () => import('@/views/ResumeView.vue'),
  '/profile': () => import('@/views/ProfileView.vue'),
  '/analysis': () => import('@/views/AnalysisView.vue'),
  '/applications': () => import('@/views/ApplicationsView.vue'),
  '/salary': () => import('@/views/SalaryView.vue'),
  '/interviews': () => import('@/views/InterviewsView.vue'),
  '/gap': () => import('@/views/GapView.vue'),
  '/triage': () => import('@/views/TriageView.vue'),
  '/crawl': () => import('@/views/CrawlView.vue'),
  '/settings': () => import('@/views/SettingsView.vue'),
};

const routes: RouteRecordRaw[] = [
  { path: '/', redirect: '/overview' },
  ...NAV_ITEMS.map<RouteRecordRaw>((item) => ({
    path: item.path,
    name: item.path.slice(1),
    component: VIEW_COMPONENTS[item.path] ?? (() => import('@/views/PlaceholderView.vue')),
    meta: { title: item.title, hint: item.hint },
  })),
  { path: '/:pathMatch(.*)*', redirect: '/jobs' },
  // 书签脚本落点：不在导航里，直接访问 /import?text=...
  {
    path: '/import',
    name: 'import',
    component: () => import('@/views/ImportView.vue'),
    meta: { title: '快速导入' },
  },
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
