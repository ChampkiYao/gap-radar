/**
 * 缺口报告接口封装（含 Markdown 下载）。
 */

import type { GapReport, JobBusinessTag, MarketRanking } from '@gap/shared';
import { get, post } from './client';

/** 为某个批次生成报告（keyword / tags 可选：只统计匹配方向的岗位）。 */
export function generateGap(
  analysisId: string,
  keyword = '',
  tags: JobBusinessTag[] = [],
): Promise<GapReport> {
  return post<GapReport>(`/analyses/${analysisId}/gap`, { keyword, tags });
}

/** 取该批次最近一次生成的报告。 */
export function fetchGap(analysisId: string): Promise<GapReport> {
  return get<GapReport>(`/analyses/${analysisId}/gap`);
}

/** 全库合并报告（每个岗位取最高分，不落库）。 */
export function fetchGlobalGap(keyword = '', tags: JobBusinessTag[] = []): Promise<GapReport> {
  const params = new URLSearchParams();
  if (keyword.trim()) params.set('keyword', keyword.trim());
  if (tags.length > 0) params.set('tags', tags.join(','));
  const query = params.toString();
  return get<GapReport>(`/gap/global${query ? `?${query}` : ''}`);
}

/** 时代技能性价比榜（人工评级参考，不依赖岗位数据）。 */
export function fetchMarketRanking(): Promise<MarketRanking> {
  return get<MarketRanking>('/gap/market');
}

export interface RegenerateResult {
  analysisId: string;
  ok: boolean;
  gaps?: number;
  error?: string;
}

/** 批量重算多个批次的报告（归档岗位自动排除）。 */
export function regenerateGaps(
  analysisIds: string[],
  keyword = '',
  tags: JobBusinessTag[] = [],
): Promise<{ results: RegenerateResult[] }> {
  return post<{ results: RegenerateResult[] }>('/gap/regenerate', { analysisIds, keyword, tags });
}

/** 下载 Markdown 文本（前端自己触发下载，避免 window.open 被拦截）。 */
export async function downloadGapMarkdown(reportId: number): Promise<string> {
  const response = await fetch(`/api/gap-reports/${reportId}.md`);
  if (!response.ok) {
    throw new Error(`下载失败（HTTP ${response.status}）`);
  }
  return response.text();
}
