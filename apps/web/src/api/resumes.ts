/**
 * 简历接口封装。
 */

import type { Resume } from '@gap/shared';
import { get, post, request } from './client';

/** 表单提交体（与后端 resumeInputSchema 对齐）。 */
export interface ResumePayload {
  name: string;
  summaryMd: string;
  skills: string[];
  projects: Array<{ name: string; role: string; period: string; highlights: string[] }>;
  years: number | null;
  degree: string;
  city: string;
}

/** 列表。 */
export function fetchResumes(): Promise<Resume[]> {
  return get<Resume[]>('/resumes');
}

/** 新建。 */
export function createResume(payload: ResumePayload): Promise<Resume> {
  return post<Resume>('/resumes', payload);
}

/** 更新（整份覆盖）。 */
export function updateResume(id: string, payload: ResumePayload): Promise<Resume> {
  return request<Resume>(`/resumes/${id}`, { method: 'PUT', body: JSON.stringify(payload) });
}

/** 设为当前使用。 */
export function activateResume(id: string): Promise<Resume> {
  return post<Resume>(`/resumes/${id}/activate`, {});
}
