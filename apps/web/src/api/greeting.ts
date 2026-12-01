/** 岗位招呼语接口。 */

import { get, post } from './client';

export function fetchJobGreeting(jobId: number): Promise<{ greeting: string }> {
  return get<{ greeting: string }>(`/jobs/${jobId}/greeting`);
}

export function generateJobGreeting(
  jobId: number,
): Promise<{ greeting: string; tokens: number; costUsd: number }> {
  return post<{ greeting: string; tokens: number; costUsd: number }>(`/jobs/${jobId}/greeting`, {});
}
