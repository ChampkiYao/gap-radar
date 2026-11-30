/** 简历审稿接口。 */

import type { ResumeReview } from '@gap/shared';
import { get, post } from './client';

export function fetchReview(jobId: number, resumeId: string): Promise<ResumeReview | null> {
  return get<ResumeReview | null>(`/jobs/${jobId}/review?resumeId=${encodeURIComponent(resumeId)}`);
}

export function generateReview(jobId: number, resumeId: string): Promise<ResumeReview> {
  return post<ResumeReview>(`/jobs/${jobId}/review`, { resumeId });
}
