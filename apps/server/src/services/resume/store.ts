/**
 * 简历存取：可多份，始终最多一份 `is_active`。
 *
 * 技能与项目存 JSON 列，读写都走 zod 校验，避免「手一抖存进去一个字符串」。
 */

import { randomUUID } from 'node:crypto';
import type { Resume, ResumeInput, ResumeProject } from '@gap/shared';
import { z } from 'zod';
import type { Db } from '../../db/client';
import { notFound, badRequest } from '../../lib/errors';
import { parseStringArray } from '../jobs/mapper';

interface ResumeRow {
  id: string;
  name: string;
  summary_md: string;
  skills_json: string;
  projects_json: string;
  works_json: string;
  years: number | null;
  degree: string;
  school: string;
  major: string;
  city: string;
  phone: string;
  email: string;
  expected_salary: string;
  links_json: string;
  certificates_json: string;
  source_path: string;
  source_name: string;
  source_size: number;
  is_active: number;
  updated_at: string;
}

/** 工作经历 JSON 解析（公司/岗位/时间/要点）。 */
function parseWorks(raw: string): Resume['works'] {
  try {
    const parsed: unknown = JSON.parse(raw);
    const result = worksSchema.safeParse(parsed);
    return result.success ? result.data : [];
  } catch {
    return [];
  }
}

const projectsSchema = z.array(
  z.object({
    name: z.string().default(''),
    role: z.string().default(''),
    period: z.string().default(''),
    highlights: z.array(z.string()).default([]),
  }),
);

const worksSchema = z.array(
  z.object({
    company: z.string().default(''),
    role: z.string().default(''),
    period: z.string().default(''),
    highlights: z.array(z.string()).default([]),
  }),
);

/** 行 → API 模型。 */
function mapRow(row: ResumeRow): Resume {
  return {
    id: row.id,
    name: row.name,
    summaryMd: row.summary_md,
    skills: parseStringArray(row.skills_json),
    projects: parseProjects(row.projects_json),
    works: parseWorks(row.works_json),
    years: row.years,
    degree: row.degree,
    school: row.school,
    major: row.major,
    city: row.city,
    phone: row.phone,
    email: row.email,
    expectedSalary: row.expected_salary,
    links: parseStringArray(row.links_json),
    certificates: parseStringArray(row.certificates_json),
    sourceName: row.source_name,
    sourceSize: row.source_size,
    sourceUrl: row.source_path ? `/api/resumes/${row.id}/file` : '',
    isActive: row.is_active === 1,
    updatedAt: row.updated_at,
  };
}

/** 项目 JSON 解析：坏数据按空数组，不让一条脏行炸简历页。 */
function parseProjects(raw: string): ResumeProject[] {
  try {
    const parsed: unknown = JSON.parse(raw);
    const result = projectsSchema.safeParse(parsed);
    return result.success ? result.data : [];
  } catch {
    return [];
  }
}

/** 列表（按更新时间倒序）。 */
export function listResumes(db: Db): Resume[] {
  const rows = db
    .prepare('select * from resume order by is_active desc, updated_at desc')
    .all() as unknown as ResumeRow[];
  return rows.map(mapRow);
}

/** 单份。 */
export function getResume(db: Db, id: string): Resume | null {
  const row = db.prepare('select * from resume where id = ?').get(id) as unknown as
    | ResumeRow
    | undefined;
  return row ? mapRow(row) : null;
}

/** 当前启用的简历；没有启用时退回最新一份。 */
export function getActiveResume(db: Db): Resume | null {
  const active = db.prepare('select * from resume where is_active = 1 limit 1').get() as unknown as
    | ResumeRow
    | undefined;
  if (active) return mapRow(active);

  const latest = db.prepare('select * from resume order by updated_at desc limit 1').get() as unknown as
    | ResumeRow
    | undefined;
  return latest ? mapRow(latest) : null;
}

/** 新建：第一份自动设为启用。 */
export function createResume(db: Db, input: ResumeInput): Resume {
  const id = `rs_${randomUUID().replace(/-/g, '').slice(0, 8)}`;
  const count = db.prepare('select count(*) as total from resume').get() as { total: number } | undefined;

  db.prepare(
    `insert into resume (
       id, name, summary_md, skills_json, projects_json, works_json,
       years, degree, school, major, city, phone, email, expected_salary,
       links_json, certificates_json, is_active, updated_at
     ) values (
       @id, @name, @summaryMd, @skillsJson, @projectsJson, @worksJson,
       @years, @degree, @school, @major, @city, @phone, @email, @expectedSalary,
       @linksJson, @certificatesJson, @isActive, @updatedAt
     )`,
  ).run({
    id,
    name: input.name,
    summaryMd: input.summaryMd,
    skillsJson: JSON.stringify(input.skills),
    projectsJson: JSON.stringify(input.projects),
    worksJson: JSON.stringify(input.works),
    years: input.years,
    degree: input.degree,
    school: input.school,
    major: input.major,
    city: input.city,
    phone: input.phone,
    email: input.email,
    expectedSalary: input.expectedSalary,
    linksJson: JSON.stringify(input.links),
    certificatesJson: JSON.stringify(input.certificates),
    isActive: (count?.total ?? 0) === 0 ? 1 : 0,
    updatedAt: new Date().toISOString(),
  });

  const created = getResume(db, id);
  if (!created) throw notFound('简历创建失败');
  return created;
}

/** 更新：整份覆盖（表单就是整份提交的，语义更简单）。 */
export function updateResume(db: Db, id: string, input: ResumeInput): Resume {
  const exists = getResume(db, id);
  if (!exists) throw notFound(`简历 ${id} 不存在`);

  db.prepare(
    `update resume set
       name = @name,
       summary_md = @summaryMd,
       skills_json = @skillsJson,
       projects_json = @projectsJson,
       works_json = @worksJson,
       years = @years,
       degree = @degree,
       school = @school,
       major = @major,
       city = @city,
       phone = @phone,
       email = @email,
       expected_salary = @expectedSalary,
       links_json = @linksJson,
       certificates_json = @certificatesJson,
       updated_at = @updatedAt
     where id = @id`,
  ).run({
    id,
    name: input.name,
    summaryMd: input.summaryMd,
    skillsJson: JSON.stringify(input.skills),
    projectsJson: JSON.stringify(input.projects),
    worksJson: JSON.stringify(input.works),
    years: input.years,
    degree: input.degree,
    school: input.school,
    major: input.major,
    city: input.city,
    phone: input.phone,
    email: input.email,
    expectedSalary: input.expectedSalary,
    linksJson: JSON.stringify(input.links),
    certificatesJson: JSON.stringify(input.certificates),
    updatedAt: new Date().toISOString(),
  });

  const updated = getResume(db, id);
  if (!updated) throw notFound(`简历 ${id} 不存在`);
  return updated;
}

/** 删除简历：当前启用的、或有历史批次的都不让删。 */
export function deleteResume(db: Db, id: string): void {
  const exists = getResume(db, id);
  if (!exists) throw notFound(`简历 ${id} 不存在`);
  if (exists.isActive) throw badRequest('不能删除当前启用的简历，先切换到其他简历');
  const used = db.prepare('select 1 from analysis where resume_id = ? limit 1').get(id);
  if (used) throw badRequest('这份简历有历史匹配批次，不能删除');

  db.prepare('delete from resume where id = ?').run(id);
}

/** 切换启用（事务里先全置 0 再置 1）。 */
export function activateResume(db: Db, id: string): Resume {
  const exists = getResume(db, id);
  if (!exists) throw notFound(`简历 ${id} 不存在`);

  const run = db.transaction(() => {
    db.prepare('update resume set is_active = 0').run();
    db.prepare('update resume set is_active = 1 where id = ?').run(id);
  });
  run();

  const activated = getResume(db, id);
  if (!activated) throw notFound(`简历 ${id} 不存在`);
  return activated;
}
