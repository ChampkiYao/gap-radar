/** 面试复盘接口。 */

import type { InterviewNote } from '@gap/shared';
import { get, post, request } from './client';

export interface InterviewNotePayload {
  jobId?: number | null;
  company?: string;
  role?: string;
  round?: string;
  interviewedAt?: string;
  questions?: string[];
  notes?: string;
  result?: 'pending' | 'pass' | 'fail';
}

export function fetchInterviewNotes(): Promise<InterviewNote[]> {
  return get<InterviewNote[]>('/interviews');
}

/** 未通过面试的问题汇总（八股待补）。 */
export interface PracticeItem {
  question: string;
  count: number;
  companies: string[];
}

export function fetchPracticeList(): Promise<PracticeItem[]> {
  return get<PracticeItem[]>('/interviews/practice-list');
}

export function createInterviewNote(payload: InterviewNotePayload): Promise<InterviewNote> {
  return post<InterviewNote>('/interviews', payload);
}

export function updateInterviewNote(
  id: number,
  payload: InterviewNotePayload,
): Promise<InterviewNote> {
  return request<InterviewNote>(`/interviews/${id}`, {
    method: 'PATCH',
    body: JSON.stringify(payload),
  });
}

export function deleteInterviewNote(id: number): Promise<{ deleted: boolean }> {
  return request<{ deleted: boolean }>(`/interviews/${id}`, { method: 'DELETE' });
}
