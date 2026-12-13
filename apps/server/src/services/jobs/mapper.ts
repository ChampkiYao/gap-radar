/**
 * 数据库行 → API 模型。
 *
 * 集中做三件事：snake_case 转 camelCase、`*_json` 列解析（带兜底）、时间格式统一。
 * 这样路由层只处理「已经干净」的数据，不用每个接口各写一遍转换。
 */

import type { Job, JobBusinessTag } from '@gap/shared';
import { computeBusinessTags } from '@gap/shared';
import { z } from 'zod';

/** `jobs` 表的行（只列用得到的列）。 */
export interface JobRow {
  id: number;
  source: string;
  encrypt_job_id: string;
  title: string;
  company: string;
  city: string;
  area: string;
  salary_text: string;
  salary_min: number | null;
  salary_max: number | null;
  salary_months: number;
  experience: string;
  degree: string;
  skills_json: string;
  jd_text: string;
  url: string;
  fetched_at: string;
  /** 岗位级外包人工标记：1=外包，0=非外包，null/undefined=自动。 */
  outsourcing_override?: number | null;
}

const skillsSchema = z.array(z.string());

/** JSON 数组列解析：坏了就当空数组，绝不让一条脏数据炸整个列表。 */
export function parseStringArray(raw: string): string[] {
  try {
    const parsed: unknown = JSON.parse(raw);
    const result = skillsSchema.safeParse(parsed);
    return result.success ? result.data : [];
  } catch {
    return [];
  }
}

/** 把一行岗位转成 API 模型。 */
export function mapJobRow(row: JobRow): Job {
  const skills = parseStringArray(row.skills_json);
  const heuristicTags = computeBusinessTags({ title: row.title, jdText: row.jd_text, skills });

  // 外包：岗位级人工标记优先；没有标记才用关键词启发式
  const override = row.outsourcing_override;
  const outsourcing: Job['outsourcing'] = override === 1 ? 'yes' : override === 0 ? 'no' : 'auto';
  const tags: JobBusinessTag[] = heuristicTags.filter((tag) => tag !== '外包');
  if (outsourcing === 'yes' || (outsourcing === 'auto' && heuristicTags.includes('外包'))) {
    tags.push('外包');
  }

  return {
    id: row.id,
    source: row.source === 'manual' ? 'manual' : 'boss',
    encryptJobId: row.encrypt_job_id,
    title: row.title,
    company: row.company,
    city: row.city,
    area: row.area,
    salaryText: row.salary_text,
    salaryMin: row.salary_min,
    salaryMax: row.salary_max,
    salaryMonths: row.salary_months,
    experience: row.experience,
    degree: row.degree,
    skills,
    tags,
    outsourcing,
    jdText: row.jd_text,
    url: row.url,
    fetchedAt: row.fetched_at,
  };
}
