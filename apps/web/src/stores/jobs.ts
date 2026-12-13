/**
 * 岗位库状态：筛选条件、列表、详情抽屉。
 *
 * 把 query 放 store 而不是组件里，是为了「去别的页面再回来，筛选条件还在」——
 * 这是筛选类页面最基本的手感要求。
 */

import { defineStore } from 'pinia';
import { reactive, ref } from 'vue';
import type { Job, JobFilters, JobListItem } from '@gap/shared';
import { fetchJob, fetchJobFilters, fetchJobs } from '@/api/jobs';

interface QueryState {
  q: string;
  exp: string;
  source: '' | 'boss' | 'manual';
  tags: Array<'广告投放' | '游戏' | '中后台' | '电商' | 'AI' | '外包'>;
  areas: string[];
  salaryMin: number | undefined;
  salaryMax: number | undefined;
  onlyUnmatched: boolean;
  applyInProgress: boolean;
  minScore: number | '';
  freshDays: number | '';
  /** 回收站：只看已归档岗位。 */
  archived: boolean;
  /** 排除外包公司（人工标记优先）。 */
  excludeOutsourcing: boolean;
  sort: 'salary_desc' | 'fetched_desc' | 'score_desc';
  page: number;
  pageSize: number;
}

function defaultQuery(): QueryState {
  return {
    q: '',
    exp: '',
    source: '',
    tags: [],
    areas: [],
    salaryMin: undefined,
    salaryMax: undefined,
    onlyUnmatched: false,
    applyInProgress: false,
    minScore: '',
    freshDays: '',
    archived: false,
    excludeOutsourcing: false,
    sort: 'fetched_desc',
    page: 1,
    pageSize: 20,
  };
}

export const useJobsStore = defineStore('jobs', () => {
  const items = ref<JobListItem[]>([]);
  const total = ref(0);
  const loading = ref(false);
  const error = ref<string | null>(null);

  const filters = ref<JobFilters | null>(null);
  const query = reactive<QueryState>(defaultQuery());

  const detail = ref<Job | null>(null);
  const detailLoading = ref(false);
  const detailVisible = ref(false);

  /** 拉列表；筛选条件变了记得先把 page 归 1。 */
  async function load(): Promise<void> {
    loading.value = true;
    error.value = null;
    try {
      const result = await fetchJobs({
        q: query.q,
        exp: query.exp || undefined,
        source: query.source || undefined,
        tags: query.tags.length > 0 ? query.tags : undefined,
        areas: query.areas.length > 0 ? query.areas : undefined,
        salaryMin: query.salaryMin,
        salaryMax: query.salaryMax,
        onlyUnmatched: query.onlyUnmatched,
        applyInProgress: query.applyInProgress,
        minScore: query.minScore === '' ? undefined : query.minScore,
        freshDays: query.freshDays === '' ? undefined : query.freshDays,
        archived: query.archived,
        excludeOutsourcing: query.excludeOutsourcing,
        page: query.page,
        pageSize: query.pageSize,
        sort: query.sort,
      });
      items.value = result.items;
      total.value = result.total;
    } catch (caught) {
      error.value = caught instanceof Error ? caught.message : '加载失败';
    } finally {
      loading.value = false;
    }
  }

  /** 拉筛选项（城市/经验/薪资范围/技能频次）。 */
  async function loadFilters(): Promise<void> {
    try {
      filters.value = await fetchJobFilters();
    } catch {
      // 筛选项失败不阻塞列表，用户仍可搜索
      filters.value = null;
    }
  }

  /** 应用筛选：重置到第一页再查。 */
  async function applyFilters(): Promise<void> {
    query.page = 1;
    await load();
  }

  /** 清空所有筛选。 */
  async function resetFilters(): Promise<void> {
    Object.assign(query, defaultQuery());
    await load();
  }

  /** 打开详情抽屉（先展示已有行数据，再补 JD 全文）。 */
  async function openDetail(id: number): Promise<void> {
    detailVisible.value = true;
    detailLoading.value = true;
    detail.value = null;
    try {
      detail.value = await fetchJob(id);
    } catch {
      detail.value = null;
    } finally {
      detailLoading.value = false;
    }
  }

  /** 导入完成后刷新列表与筛选项。 */
  async function refreshAfterImport(): Promise<void> {
    await Promise.all([load(), loadFilters()]);
  }

  return {
    items,
    total,
    loading,
    error,
    filters,
    query,
    detail,
    detailLoading,
    detailVisible,
    load,
    loadFilters,
    applyFilters,
    resetFilters,
    openDetail,
    refreshAfterImport,
  };
});
