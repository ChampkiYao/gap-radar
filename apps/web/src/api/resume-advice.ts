/**
 * 简历优化建议接口。
 */

import type { ResumeAdvice } from '@gap/shared';
import { get, post } from './client';

export function fetchResumeAdvice(resumeId: string): Promise<ResumeAdvice> {
  return get<ResumeAdvice>(`/resumes/${resumeId}/advice`);
}

export function generateResumeAdvice(
  resumeId: string,
  analysisId: string | null,
): Promise<ResumeAdvice> {
  return post<ResumeAdvice>(`/resumes/${resumeId}/advice`, { analysisId });
}
