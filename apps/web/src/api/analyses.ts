/**
 * 匹配批次接口封装。
 */

import type { AnalysisDetail, CounterfactualResult, MatchListItem } from '@gap/shared';
import { get, post, request } from './client';

/** 创建批次的参数。 */
export interface CreateAnalysisPayload {
  resumeId: string;
  onlyUnmatched: boolean;
  concurrency: number;
  /** 岗位过滤（如 q=前端，只匹配标题/公司匹配的岗位）。 */
  filter?: { q?: string };
}

/** 创建（202，后台跑）。 */
export function createAnalysis(payload: CreateAnalysisPayload): Promise<{
  analysisId: string;
  jobCount: number;
}> {
  return post<{ analysisId: string; jobCount: number }>('/analyses', {
    jobIds: null,
    filter: {},
    ...payload,
  });
}

/** 历史批次。 */
export function fetchAnalyses(): Promise<AnalysisDetail[]> {
  return get<AnalysisDetail[]>('/analyses');
}

/** 单个批次进度。 */
export function fetchAnalysis(id: string): Promise<AnalysisDetail> {
  return get<AnalysisDetail>(`/analyses/${id}`);
}

/** 继续已暂停的批次（已跑过的命中缓存）。 */
export function resumeAnalysis(id: string, concurrency = 3): Promise<{ id: string }> {
  return post<{ id: string }>(`/analyses/${id}/resume`, { concurrency });
}

/** 取消。 */
export function cancelAnalysis(id: string): Promise<{ id: string; status: string }> {
  return post<{ id: string; status: string }>(`/analyses/${id}/cancel`, {});
}

/** 删除批次（连带匹配结果）。 */
export function deleteAnalysis(id: string): Promise<{ id: string; deleted: boolean }> {
  return request<{ id: string; deleted: boolean }>(`/analyses/${id}`, { method: 'DELETE' });
}

/** 结果列表。 */
export function fetchMatches(
  id: string,
  limit = 100,
): Promise<{ items: MatchListItem[] }> {
  return get<{ items: MatchListItem[] }>(`/analyses/${id}/matches?limit=${limit}`);
}

/** 反事实：补某个技能后的分数推演。 */
export function fetchCounterfactual(
  analysisId: string,
  jobId: number,
): Promise<CounterfactualResult> {
  return get<CounterfactualResult>(`/analyses/${analysisId}/matches/${jobId}/counterfactual`);
}

/** 招呼语单独生成（使用设置里的招呼语温度）。 */
export function generateGreeting(
  analysisId: string,
  jobId: number,
): Promise<{ greeting: string; tokens: number; costUsd: number }> {
  return post<{ greeting: string; tokens: number; costUsd: number }>(
    `/analyses/${analysisId}/matches/${jobId}/greeting`,
    {},
  );
}

/** 单岗匹配（同步等待）。 */
export function matchSingleJob(
  jobId: number,
  resumeId: string,
): Promise<{ analysisId: string; match: MatchListItem }> {
  return post<{ analysisId: string; match: MatchListItem }>(`/matches/${jobId}`, { resumeId });
}
