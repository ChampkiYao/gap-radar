/**
 * 全库合并的缺口输入：每个岗位取「当前简历历史最高分」那次匹配。
 *
 * 首页概览与「全部批次」报告共用这一份口径。
 *
 * 为什么要按简历过滤：同一个岗位会被多份简历、多个批次反复打分，
 * 混在一起算会出现「B 简历跑的高分掩盖了 A 简历的缺口」。
 * 现在只统计当前启用简历的匹配，换简历后报告跟着变；单批次报告天然只属于一份简历。
 *
 * 全局池子混着不同方向（前端/Java/AI），只保留出现 ≥3 次的技能，
 * 否则长尾冷门词会把排名搅乱；按批次看报告时不做这个过滤。
 */

import type { Db } from '../../db/client';
import type { JobBusinessTag } from '@gap/shared';
import { computeBusinessTags } from '@gap/shared';
import { correctMissingSkills } from '../resume/proficiency';
import type { JobInput, MatchInput } from './aggregate';
import { gapKeywordClause } from './generate';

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

function parseStringArray(raw: string): string[] {
  try {
    const parsed: unknown = JSON.parse(raw);
    return Array.isArray(parsed) ? parsed.filter((item): item is string => typeof item === 'string') : [];
  } catch {
    return [];
  }
}

export interface GlobalGapInput {
  matches: MatchInput[];
  jobs: Map<number, JobInput>;
  jobCount: number;
}

/**
 * 收集全库合并缺口的原料。
 *
 * `resumeId` 为空时退回旧口径（所有简历混算），现在只有显式传 null 才会走到；
 * 一个匹配都没有时抛错，调用方自己决定怎么兜底。
 */
export function collectGlobalGapInput(
  db: Db,
  keyword = '',
  tags: readonly JobBusinessTag[] = [],
  resumeId: string | null = null,
  basicKeys: readonly string[] = [],
): GlobalGapInput {
  const filter = gapKeywordClause(keyword);

  // 按简历过滤：主查询和「取最高分」子查询都要带上，否则最高分会取到别的简历
  const resumeJoin = resumeId ? ' join analysis a on a.id = m.analysis_id' : '';
  const resumeWhere = resumeId ? ' and a.resume_id = ?' : '';
  const resumeSubJoin = resumeId ? ' join analysis a2 on a2.id = m2.analysis_id' : '';
  const resumeSubWhere = resumeId ? ' and a2.resume_id = ?' : '';
  const params: string[] = [...filter.params];
  if (resumeId) params.push(resumeId, resumeId);

  const rows = db
    .prepare(
      `select m.job_id, m.score, m.missing_skills_json, m.matched_skills_json,
              j.salary_max, j.title, j.company, j.jd_text, j.skills_json
       from matches m join jobs j on j.id = m.job_id${resumeJoin}
       where j.archived_at = ''${filter.sql}${resumeWhere}
         and m.score = (
           select max(m2.score) from matches m2${resumeSubJoin}
           where m2.job_id = m.job_id${resumeSubWhere}
         )`,
    )
    .all(...params) as unknown as MatchRow[];

  if (rows.length === 0) {
    throw new Error(
      resumeId
        ? '当前启用的简历在未归档岗位里还没有匹配结果：去「匹配工作台」用这份简历跑一轮'
        : '还没有任何匹配结果，先去「匹配工作台」跑一轮',
    );
  }

  // 业务方向过滤：按标题/JD/技能推断标签（广告投放/游戏/中后台…），
  // 比「标题 LIKE 前端」更贴近「我的目标市场」。
  const scoped =
    tags.length === 0
      ? rows
      : rows.filter((row) => {
          const jobTags = computeBusinessTags({
            title: row.title,
            jdText: row.jd_text,
            skills: parseStringArray(row.skills_json),
          });
          return jobTags.some((tag) => tags.includes(tag));
        });

  // 同一岗位可能被多个批次都打到了同一个「最高分」，只算一次。
  const seen = new Set<number>();
  const unique = scoped.filter((row) => {
    if (seen.has(row.job_id)) return false;
    seen.add(row.job_id);
    return true;
  });

  if (unique.length === 0) {
    throw new Error('当前筛选条件下没有匹配结果：放宽岗位方向 / 业务方向再试');
  }

  // 旧匹配兜底：模型曾把「仅了解」的技能算成已具备，这里按 JD 是否提及移回缺口。
  // 新批次在 matchJob 里已经修正过，这里不会重复加词。
  const corrected = unique.map((row) => ({
    row,
    missing: correctMissingSkills({
      missing: parseStringArray(row.missing_skills_json),
      matched: parseStringArray(row.matched_skills_json),
      basicKeys,
      jdText: row.jd_text,
    }),
  }));

  const freq = new Map<string, number>();
  for (const item of corrected) {
    for (const skill of item.missing) {
      freq.set(skill, (freq.get(skill) ?? 0) + 1);
    }
  }

  const matches: MatchInput[] = corrected.map((item) => ({
    jobId: item.row.job_id,
    score: item.row.score,
    missingSkills: item.missing.filter((skill) => (freq.get(skill) ?? 0) >= 3),
  }));

  const jobs = new Map<number, JobInput>(
    unique.map((row) => [
      row.job_id,
      {
        id: row.job_id,
        title: row.title,
        company: row.company,
        salaryMax: row.salary_max,
      },
    ]),
  );

  return { matches, jobs, jobCount: unique.length };
}
