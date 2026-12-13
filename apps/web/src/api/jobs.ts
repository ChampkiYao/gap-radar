/**
 * 岗位相关的接口调用。
 *
 * 查询参数拼装在 `buildQuery` 里做：空值不发送，数字转字符串，
 * 这样后端 zod 的 coerce 才能拿到干净输入。
 */

import type {
  BossJobDraft,
  ImportSummary,
  Job,
  JobFilters,
  JobListItem,
  ManualDraft,
  PageResult,
  StalePreview,
  TriageResult,
} from '@gap/shared';
import { get, post, request } from './client';

/** 列表查询参数（与后端 jobQuerySchema 对齐）。 */
export interface JobListParams {
  q?: string;
  city?: string;
  exp?: string;
  source?: 'boss' | 'manual';
  /** 业务标签（多选，按「任一」匹配）。 */
  tags?: Array<'广告投放' | '游戏' | '中后台' | '电商' | 'AI' | '外包'>;
  /** 区域（多选，按「任一」匹配，如 宝安区）。 */
  areas?: string[];
  salaryMin?: number;
  salaryMax?: number;
  onlyUnmatched?: boolean;
  /** 只看匹配分不低于该值的岗位。 */
  minScore?: number;
  /** true = 只看投递中（已投/已读/面试/Offer）。 */
  applyInProgress?: boolean;
  /** 只看最近 N 天新抓的岗位。 */
  freshDays?: number;
  /** true = 只看回收站（已归档）。 */
  archived?: boolean;
  /** 排除外包公司（人工标记优先，其次关键词启发式）。 */
  excludeOutsourcing?: boolean;
  page: number;
  pageSize: number;
  sort: 'salary_desc' | 'fetched_desc' | 'score_desc';
}

function buildQuery(params: JobListParams): string {
  const search = new URLSearchParams();

  if (params.q?.trim()) search.set('q', params.q.trim());
  if (params.city) search.set('city', params.city);
  if (params.exp) search.set('exp', params.exp);
  if (params.source) search.set('source', params.source);
  if (params.tags && params.tags.length > 0) search.set('tags', params.tags.join(','));
  if (params.areas && params.areas.length > 0) search.set('areas', params.areas.join(','));
  if (params.salaryMin !== undefined) search.set('salaryMin', String(params.salaryMin));
  if (params.salaryMax !== undefined) search.set('salaryMax', String(params.salaryMax));
  if (params.onlyUnmatched) search.set('onlyUnmatched', 'true');
  if (params.minScore !== undefined) search.set('minScore', String(params.minScore));
  if (params.applyInProgress) search.set('applyInProgress', 'true');
  if (params.freshDays) search.set('freshDays', String(params.freshDays));
  if (params.excludeOutsourcing) search.set('excludeOutsourcing', 'true');
  if (params.archived) search.set('archived', 'true');
  search.set('page', String(params.page));
  search.set('pageSize', String(params.pageSize));
  search.set('sort', params.sort);

  return search.toString();
}

/** 岗位列表。 */
export function fetchJobs(params: JobListParams): Promise<PageResult<JobListItem>> {
  return get<PageResult<JobListItem>>(`/jobs?${buildQuery(params)}`);
}

/** 筛选项。 */
export function fetchJobFilters(): Promise<JobFilters> {
  return get<JobFilters>('/jobs/filters');
}

/** 岗位详情（含 JD 全文）。 */
export function fetchJob(id: number): Promise<Job> {
  return get<Job>(`/jobs/${id}`);
}

/** 补/改岗位的 BOSS 链接（手动岗位常用）。 */
export function updateJobUrl(id: number, url: string): Promise<Job> {
  return request<Job>(`/jobs/${id}/url`, {
    method: 'PATCH',
    body: JSON.stringify({ url }),
  });
}

/** 岗位级外包标记；null = 恢复关键词自动判断。 */
export function setJobOutsourcing(id: number, outsourcing: boolean | null): Promise<Job> {
  return request<Job>(`/jobs/${id}/outsourcing`, {
    method: 'PATCH',
    body: JSON.stringify({ outsourcing }),
  });
}

/** 导入 jobpilot 导出的 items。 */
export function importJobs(items: unknown[]): Promise<ImportSummary> {
  return post<ImportSummary>('/jobs/import', { source: 'boss', items });
}

/** 行业补齐进度：还剩多少要判、已判多少。 */
export interface IndustryProgress {
  pending: number;
  judged: number;
}

export function fetchIndustryProgress(): Promise<IndustryProgress> {
  return get<IndustryProgress>('/jobs/industry/progress');
}

/** 一批行业判定的结果。 */
export interface IndustryBatchResult {
  processed: number;
  judged: number;
  failed: number;
  cached: number;
  tokens: number;
  costUsd: number;
  pending: number;
}

/** 用模型给「规则判不出标签」的岗位补行业，一次一批（前端循环调用）。 */
export function classifyIndustries(limit = 20): Promise<IndustryBatchResult> {
  return post<IndustryBatchResult>('/jobs/industry/classify', { limit });
}

/** 岗位整理：按批次匹配结果分四档。 */
export function fetchTriage(params: {
  analysisId: string;
  minScore: number;
  minSalary: number;
  keyword?: string;
}): Promise<TriageResult> {
  const search = new URLSearchParams({
    analysisId: params.analysisId,
    minScore: String(params.minScore),
    minSalary: String(params.minSalary),
  });
  if (params.keyword?.trim()) search.set('keyword', params.keyword.trim());
  return get<TriageResult>(`/jobs/triage?${search.toString()}`);
}

/** 归档岗位（软删除）。 */
export function archiveJobs(jobIds: number[]): Promise<{ archived: number }> {
  return post<{ archived: number }>('/jobs/archive', { jobIds });
}

/** 从回收站恢复。 */
export function restoreJobs(jobIds: number[]): Promise<{ restored: number }> {
  return post<{ restored: number }>('/jobs/restore', { jobIds });
}

/** 预览过期岗位。 */
export function fetchStaleJobs(days: number): Promise<StalePreview> {
  return get<StalePreview>(`/jobs/stale?days=${days}`);
}

/** 归档过期岗位。 */
export function archiveStaleJobs(days: number): Promise<{ archived: number; days: number }> {
  return post<{ archived: number; days: number }>('/jobs/stale/archive', { days });
}

/** 粘贴 JD 后自动识别字段（规则解析，不花钱）。 */
export function parseManualJd(text: string): Promise<ManualDraft> {
  return post<ManualDraft>('/jobs/manual/parse', { text });
}

/**
 * 用采集浏览器打开 BOSS 岗位链接并抓取字段（不落库）。
 *
 * 会复用「项目打开岗位」的标签页；首次调用可能拉起采集浏览器，
 * 慢的时候要等 20-30 秒（页面加载 + 轮询 DOM）。
 */
export function fetchBossDraft(url: string): Promise<BossJobDraft> {
  return post<BossJobDraft>('/jobs/fetch-boss', { url });
}

/** 手动岗位保存请求体。 */
export interface ManualJobPayload {
  title: string;
  company: string;
  city: string;
  area: string;
  salaryText: string;
  experience: string;
  degree: string;
  skills: string[];
  jdText: string;
  url: string;
}

/** 保存手动岗位（来源标 manual）。 */
export function createManualJob(payload: ManualJobPayload): Promise<Job> {
  return post<Job>('/jobs/manual', payload);
}
