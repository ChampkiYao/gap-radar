/**
 * 匹配批次接口封装。
 */

import type { AnalysisDetail, MatchListItem } from '@gap/shared';
import { get, post, request } from './client';

/** 创建批次的参数。 */
export interface CreateAnalysisPayload {
  resumeId: string;
  onlyUnmatched: boolean;
  concurrency: number;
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

/** 单岗匹配（同步等待）。 */
export function matchSingleJob(
  jobId: number,
  resumeId: string,
): Promise<{ analysisId: string; match: MatchListItem }> {
  return post<{ analysisId: string; match: MatchListItem }>(`/matches/${jobId}`, { resumeId });
}
