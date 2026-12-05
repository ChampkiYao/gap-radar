/**
 * 简历接口封装。
 */

import type { Resume, ResumeDraft, ResumeTailorResult } from '@gap/shared';
import { get, post, request } from './client';

/** 列文件转 base64（分块，避免大数组一次性展开爆栈）。 */
function toBase64(buffer: ArrayBuffer): string {
  const bytes = new Uint8Array(buffer);
  let binary = '';
  const chunk = 0x8000;

  for (let index = 0; index < bytes.length; index += chunk) {
    binary += String.fromCharCode(...bytes.subarray(index, index + chunk));
  }

  return btoa(binary);
}

/** 上传简历文件，让后端解析成结构化草稿（不落库）。 */
export async function parseResumeFile(file: File): Promise<ResumeDraft> {
  const buffer = await file.arrayBuffer();
  return post<ResumeDraft>('/resumes/parse', {
    filename: file.name,
    contentBase64: toBase64(buffer),
  });
}

/** 表单提交体（与后端 resumeInputSchema 对齐）。 */
export interface ResumePayload {
  name: string;
  summaryMd: string;
  skills: string[];
  projects: Array<{ name: string; role: string; period: string; highlights: string[] }>;
  works: Array<{ company: string; role: string; period: string; highlights: string[] }>;
  years: number | null;
  degree: string;
  school: string;
  major: string;
  city: string;
  phone: string;
  email: string;
  expectedSalary: string;
  links: string[];
  certificates: string[];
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

/** 保存原始简历文件（PDF/DOCX/MD/TXT，≤5MB，覆盖旧文件）。 */
export async function uploadResumeFile(id: string, file: File): Promise<Resume> {
  const buffer = await file.arrayBuffer();
  return post<Resume>(`/resumes/${id}/file`, {
    fileName: file.name,
    dataBase64: toBase64(buffer),
  });
}

/** 设为当前使用。 */
export function activateResume(id: string): Promise<Resume> {
  return post<Resume>(`/resumes/${id}/activate`, {});
}

/** 针对某个岗位改写简历：关键词覆盖 + 摘要 + 要点。 */
export function tailorResume(resumeId: string, jobId: number): Promise<ResumeTailorResult> {
  return post<ResumeTailorResult>(`/resumes/${resumeId}/tailor`, { jobId });
}

/** 删除简历（启用中/有批次的不让删）。 */
export function deleteResume(id: string): Promise<{ deleted: boolean }> {
  return request<{ deleted: boolean }>(`/resumes/${id}`, { method: 'DELETE' });
}
