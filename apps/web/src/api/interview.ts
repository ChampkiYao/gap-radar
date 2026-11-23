/**
 * 单岗面试宝典接口。
 */

import type { InterviewGuide } from '@gap/shared';
import { get, post } from './client';

export function fetchInterviewGuide(jobId: number, resumeId: string): Promise<InterviewGuide> {
  return get<InterviewGuide>(`/jobs/${jobId}/interview?resumeId=${encodeURIComponent(resumeId)}`);
}

export function generateInterviewGuide(jobId: number, resumeId: string): Promise<InterviewGuide> {
  return post<InterviewGuide>(`/jobs/${jobId}/interview`, { resumeId });
}
