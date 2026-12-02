/** 投递跟踪接口。 */

import type {
  Application,
  ApplicationStats,
  ApplicationStatus,
  ApplicationTier,
  PrepChecklistKey,
} from '@gap/shared';
import { get, post, request } from './client';

export interface ApplicationPatch {
  status?: ApplicationStatus;
  tier?: ApplicationTier;
  appliedAt?: string;
  followUpAt?: string;
  note?: string;
  referralContact?: string;
  referralStatus?: '' | 'requested' | 'submitted' | 'interview';
  referralNote?: string;
  prepChecklist?: PrepChecklistKey[];
}

export function fetchApplications(status?: ApplicationStatus): Promise<Application[]> {
  const query = status ? `?status=${status}` : '';
  return get<Application[]>(`/applications${query}`);
}

export function fetchApplicationStats(): Promise<ApplicationStats> {
  return get<ApplicationStats>('/applications/stats');
}

/** 新增或更新（按 jobId 幂等）。 */
export function saveApplication(jobId: number, patch: ApplicationPatch = {}): Promise<Application> {
  return post<Application>('/applications', { jobId, ...patch });
}

export function updateApplication(jobId: number, patch: ApplicationPatch): Promise<Application> {
  return request<Application>(`/applications/${jobId}`, {
    method: 'PATCH',
    body: JSON.stringify(patch),
  });
}

export function removeApplication(jobId: number): Promise<{ deleted: boolean }> {
  return request<{ deleted: boolean }>(`/applications/${jobId}`, { method: 'DELETE' });
}
