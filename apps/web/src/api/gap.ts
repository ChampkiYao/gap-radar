/**
 * 缺口报告接口封装（含 Markdown 下载）。
 */

import type { GapReport } from '@gap/shared';
import { get, post } from './client';

/** 为某个批次生成报告（会调用一次 LLM 标注未知技能的学习成本）。 */
export function generateGap(analysisId: string): Promise<GapReport> {
  return post<GapReport>(`/analyses/${analysisId}/gap`, {});
}

/** 取该批次最近一次生成的报告。 */
export function fetchGap(analysisId: string): Promise<GapReport> {
  return get<GapReport>(`/analyses/${analysisId}/gap`);
}

/** 全库合并报告（每个岗位取最高分，不落库）。 */
export function fetchGlobalGap(): Promise<GapReport> {
  return get<GapReport>('/gap/global');
}

export interface RegenerateResult {
  analysisId: string;
  ok: boolean;
  gaps?: number;
  error?: string;
}

/** 批量重算多个批次的报告（归档岗位自动排除）。 */
export function regenerateGaps(analysisIds: string[]): Promise<{ results: RegenerateResult[] }> {
  return post<{ results: RegenerateResult[] }>('/gap/regenerate', { analysisIds });
}

/** 下载 Markdown 文本（前端自己触发下载，避免 window.open 被拦截）。 */
export async function downloadGapMarkdown(reportId: number): Promise<string> {
  const response = await fetch(`/api/gap-reports/${reportId}.md`);
  if (!response.ok) {
    throw new Error(`下载失败（HTTP ${response.status}）`);
  }
  return response.text();
}
