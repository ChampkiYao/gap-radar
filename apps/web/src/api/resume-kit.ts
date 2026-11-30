/** 岗位定制材料接口。 */

import type { ResumeVariant } from '@gap/shared';
import { get, post } from './client';

export function fetchResumeKit(jobId: number, resumeId: string): Promise<ResumeVariant | null> {
  return get<ResumeVariant | null>(`/jobs/${jobId}/resume-kit?resumeId=${encodeURIComponent(resumeId)}`);
}

export function generateResumeKit(jobId: number, resumeId: string): Promise<ResumeVariant> {
  return post<ResumeVariant>(`/jobs/${jobId}/resume-kit`, { resumeId });
}

export function resumeKitPrintUrl(jobId: number, resumeId: string): string {
  return `/api/jobs/${jobId}/resume-kit/print?resumeId=${encodeURIComponent(resumeId)}`;
}
