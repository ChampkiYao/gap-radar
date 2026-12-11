/**
 * 缺口报告生成：按批次重算并落库。
 *
 * 归档岗位不参与：用户手动归档「班主任」这类岗位后，重新生成的报告不应该再算进去。
 * 学习成本走缓存，重复生成不会重复花钱。
 */

import { gapReportPayloadSchema } from '@gap/shared';
import { computeBusinessTags } from '@gap/shared';
import type { GapReport, JobBusinessTag } from '@gap/shared';
import type { Db } from '../../db/client';
import { badRequest, notFound } from '../../lib/errors';
import { buildGapPayload } from './aggregate';
import { resolveLearnCosts } from './learn-cost';
import { canonicalizeSkill } from './skill-canonical';
import { canonicalKeySet } from './skill-canonical';
import { buildSkillTransfers } from './transfer';
import { getResume } from '../resume/store';
import { correctMissingSkills, parseResumeProficiency } from '../resume/proficiency';

interface MatchRow {
  job_id: number;
  score: number;
  missing_skills_json: string;
  matched_skills_json: string;
  salary_max: number | null;
  title: string;
  company: string;
  jd_text: string;
  skills_json: string;
}

function parseMissing(raw: string): string[] {
  try {
    const parsed: unknown = JSON.parse(raw);
    return Array.isArray(parsed) ? parsed.filter((item): item is string => typeof item === 'string') : [];
  } catch {
    return [];
  }
}

/** 把「前端 / 全栈」拆成多个 LIKE 条件（全局合并报告也用它）。 */
export function gapKeywordClause(keyword: string): { sql: string; params: string[] } {
  const words = keyword
    .split(/[/、,，]/)
    .map((item) => item.trim())
    .filter((item) => item.length > 0);

  if (words.length === 0) return { sql: '', params: [] };

  return {
    sql: ` and (${words.map(() => 'j.title like ?').join(' or ')})`,
    params: words.map((word) => `%${word}%`),
  };
}

export async function generateGapForAnalysis(
  db: Db,
  analysisId: string,
  keyword = '',
  tags: readonly JobBusinessTag[] = [],
): Promise<GapReport> {
  const analysis = db
    .prepare('select id, resume_id, job_count, cost_usd from analysis where id = ?')
    .get(analysisId) as
    | { id: string; resume_id: string; job_count: number; cost_usd: number }
    | undefined;

  if (!analysis) throw notFound(`批次 ${analysisId} 不存在`);

  const filter = gapKeywordClause(keyword);

  const rows = db
    .prepare(
      `select m.job_id, m.score, m.missing_skills_json, m.matched_skills_json,
              j.salary_max, j.title, j.company, j.jd_text, j.skills_json
       from matches m join jobs j on j.id = m.job_id
       where m.analysis_id = ? and j.archived_at = ''${filter.sql}`,
    )
    .all(analysis.id, ...filter.params) as unknown as MatchRow[];

  // 业务方向过滤：按标题/JD/技能推断标签（广告投放/游戏/中后台…）。
  const scoped =
    tags.length === 0
      ? rows
      : rows.filter((row) => {
          const jobTags = computeBusinessTags({
            title: row.title,
            jdText: row.jd_text,
            skills: parseMissing(row.skills_json),
          });
          return jobTags.some((tag) => tags.includes(tag));
        });

  if (scoped.length === 0) {
    const scope = [
      keyword ? `标题包含「${keyword}」` : '',
      tags.length > 0 ? `业务方向为「${tags.join('、')}」` : '',
    ]
      .filter(Boolean)
      .join('、');
    throw badRequest(
      scope
        ? `这个批次里没有${scope}的未归档岗位`
        : '这个批次没有未归档的匹配结果：先跑匹配，或把归档的岗位恢复',
    );
  }

  // 「仅了解」的技能不算已具备：旧匹配里被模型算进 matchedSkills 的，按 JD 提及移回缺口
  const resume = getResume(db, analysis.resume_id);
  const proficiency = resume
    ? parseResumeProficiency(resume)
    : { proficient: [] as string[], basic: [] as string[], basicKeys: [] as string[] };
  const basicKeys = proficiency.basicKeys;

  const matches = scoped.map((row) => ({
    jobId: row.job_id,
    score: row.score,
    missingSkills: correctMissingSkills({
      missing: parseMissing(row.missing_skills_json),
      matched: parseMissing(row.matched_skills_json),
      basicKeys,
      jdText: row.jd_text,
    }),
  }));

  const jobs = new Map(
    scoped.map((row) => [
      row.job_id,
      { id: row.job_id, title: row.title, company: row.company, salaryMax: row.salary_max },
    ]),
  );

  // 先归一化再查学习成本：让「React Hooks」也能命中 React 的成本档位
  const skills = [
    ...new Set(
      matches
        .flatMap((match) => match.missingSkills)
        .map((raw) => canonicalizeSkill(raw)?.display)
        .filter((value): value is string => typeof value === 'string'),
    ),
  ];
  const learnCosts = await resolveLearnCosts(db, skills);

  // 同族迁移折扣：会 Vue 的人学 React 成本更低（只打折，不合并技能）
  const transfers = buildSkillTransfers({
    // 只用「熟练」技能打迁移折扣；「仅了解」不构成会
    resumeSkillNames: proficiency.proficient,
    gapSkills: skills,
    learnCosts,
  });

  const payload = buildGapPayload(matches, jobs, {
    jobCount: jobs.size,
    costUsd: analysis.cost_usd,
    learnCosts,
    transfers,
    // 简历已经会的技能不算缺口（Vue3 归一化后也算 Vue）
    ownedSkills: canonicalKeySet(proficiency.proficient),
  });

  const validated = gapReportPayloadSchema.safeParse(payload);
  if (!validated.success) {
    throw badRequest('报告数据校验失败（聚合结果不符合 schema）', validated.error.issues);
  }

  const createdAt = new Date().toISOString();
  const info = db
    .prepare(
      `insert into gap_reports (analysis_id, created_at, payload_json, algo_version)
       values (?, ?, ?, 'v1')`,
    )
    .run(analysis.id, createdAt, JSON.stringify(payload));

  return {
    id: Number(info.lastInsertRowid),
    analysisId: analysis.id,
    createdAt,
    algoVersion: 'v1',
    ...payload,
  };
}
