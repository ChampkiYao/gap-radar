/**
 * 转岗路径：从当前简历到某个目标角色，差哪些技能、按什么顺序补。
 *
 * 纯聚合，不调模型：
 * - 目标角色的技能需求来自「标题匹配该角色的在库岗位」；
 * - 简历里已有的算共通技能，缺的按出现频率 × 学习成本排优先级；
 * - 分三阶段：一周能补 / 一两个月 / 三个月以上。
 */

import { lookupLearnCost } from '@gap/shared';
import type { CareerPath, CareerRole } from '@gap/shared';
import type { Db } from '../../db/client';
import { getActiveResume } from '../resume/store';
import type { Resume } from '@gap/shared';

const ROLES: Array<{ key: string; label: string; pattern: string }> = [
  { key: 'presales', label: '售前 / 解决方案', pattern: '售前|解决方案|方案架构|售前工程师' },
  { key: 'product', label: '产品经理', pattern: '产品经理|产品专家' },
  { key: 'test', label: '测试', pattern: '测试' },
  { key: 'ops', label: '运维 / SRE', pattern: '运维|SRE' },
  { key: 'fullstack', label: '全栈 / Node', pattern: '全栈|Node' },
  { key: 'pm', label: '项目经理 / 交付', pattern: '项目经理|交付' },
  { key: 'data', label: '数据 / BI', pattern: '数据|BI' },
  { key: 'support', label: '技术支持 / 实施', pattern: '技术支持|实施' },
];

function parseSkills(raw: string): string[] {
  try {
    const parsed: unknown = JSON.parse(raw);
    return Array.isArray(parsed) ? parsed.filter((item): item is string => typeof item === 'string') : [];
  } catch {
    return [];
  }
}

function resumeText(resume: Resume): string {
  return [
    resume.skills.join(' '),
    resume.summaryMd,
    ...resume.projects.flatMap((project) => [project.name, project.role, ...project.highlights]),
  ]
    .join(' ')
    .toLowerCase();
}

/** 可选的转岗目标（有在库岗位的才返回）。 */
export function listCareerRoles(db: Db): CareerRole[] {
  return ROLES.map((role) => {
    const keywords = role.pattern.split('|').map((item) => `%${item}%`);
    const where = keywords.map(() => 'title like ?').join(' or ');

    const row = db
      .prepare(
        `select count(*) as total, min(salary_min) as salary_min, max(salary_max) as salary_max
         from jobs
         where archived_at = '' and (${where})`,
      )
      .get(...keywords) as { total: number; salary_min: number | null; salary_max: number | null };

    return {
      key: role.key,
      label: role.label,
      jobCount: row.total,
      salaryMin: row.salary_min,
      salaryMax: row.salary_max,
    };
  }).filter((role) => role.jobCount > 0);
}

/** 计算到某个关键词对应角色的路径。 */
export function buildCareerPath(db: Db, keyword: string): CareerPath {
  const resume = getActiveResume(db);
  if (!resume) {
    return {
      keyword,
      jobCount: 0,
      salaryMin: null,
      salaryMax: null,
      readiness: 0,
      sharedSkills: [],
      phases: [],
      sampleJobs: [],
      resumeName: '',
    };
  }

  const keywords = keyword
    .split(/[/、,，]/)
    .map((item) => item.trim())
    .filter((item) => item.length > 0);
  const likes = keywords.map((item) => `%${item}%`);
  const where = likes.map(() => 'title like ?').join(' or ');

  const jobs = db
    .prepare(
      `select id, title, company, salary_text, skills_json, salary_min, salary_max
       from jobs
       where archived_at = '' and (${where})
       order by fetched_at desc
       limit 120`,
    )
    .all(...likes) as unknown as Array<{
    id: number;
    title: string;
    company: string;
    salary_text: string;
    skills_json: string;
    salary_min: number | null;
    salary_max: number | null;
  }>;

  const counter = new Map<string, number>();
  for (const job of jobs) {
    for (const skill of parseSkills(job.skills_json)) {
      // 过滤 JD 抽取留下的短语噪声（如「学前教育专业」「售前技术支持经验」）
      if (skill.length > 12 || /(经验|专业|能力|优先|熟悉|了解|具备|要求)/.test(skill)) continue;
      counter.set(skill, (counter.get(skill) ?? 0) + 1);
    }
  }

  const text = resumeText(resume);
  const resumeSkills = new Set(resume.skills.map((skill) => skill.toLowerCase()));

  const ranked = [...counter.entries()]
    .map(([skill, count]) => {
      const cost = lookupLearnCost(skill) ?? 2;
      const have = resumeSkills.has(skill.toLowerCase()) || text.includes(skill.toLowerCase());
      return { skill, count, learnCost: cost, have };
    })
    .sort((a, b) => b.count - a.count)
    .slice(0, 15);

  const totalWeight = ranked.reduce((sum, item) => sum + item.count, 0);
  const haveWeight = ranked.filter((item) => item.have).reduce((sum, item) => sum + item.count, 0);

  const phases: CareerPath['phases'] = [
    { title: '两周内能补（快速加分）', items: [] },
    { title: '1~2 个月（面试前搞定）', items: [] },
    { title: '3 个月以上（长期投资）', items: [] },
  ];

  for (const item of ranked) {
    if (item.have) continue;
    const phase = item.learnCost === 1 ? phases[0] : item.learnCost === 2 ? phases[1] : phases[2];
    phase?.items.push({ skill: item.skill, count: item.count, learnCost: item.learnCost });
  }

  const salaryMins = jobs.map((job) => job.salary_min).filter((value): value is number => value !== null);
  const salaryMaxs = jobs.map((job) => job.salary_max).filter((value): value is number => value !== null);

  return {
    keyword,
    jobCount: jobs.length,
    salaryMin: salaryMins.length > 0 ? Math.min(...salaryMins) : null,
    salaryMax: salaryMaxs.length > 0 ? Math.max(...salaryMaxs) : null,
    readiness: totalWeight > 0 ? Math.round((haveWeight / totalWeight) * 100) : 0,
    sharedSkills: ranked.filter((item) => item.have).slice(0, 10).map((item) => item.skill),
    phases: phases.filter((phase) => phase.items.length > 0),
    sampleJobs: jobs.slice(0, 8).map((job) => ({
      id: job.id,
      title: job.title,
      company: job.company,
      salaryText: job.salary_text,
    })),
    resumeName: resume.name,
  };
}
