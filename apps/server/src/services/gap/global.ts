/**
 * 全库合并的缺口输入：每个岗位取「历史最高分」那次匹配。
 *
 * 首页概览与「全部批次」报告共用这一份口径，不再看「最近一份报告属于哪个批次」，
 * 避免某个单岗试算批次的报告把结论带偏。
 *
 * 全局池子混着不同方向（前端/Java/AI），只保留出现 ≥3 次的技能，
 * 否则长尾冷门词会把排名搅乱；按批次看报告时不做这个过滤。
 */

import type { Db } from '../../db/client';
import type { JobInput, MatchInput } from './aggregate';
import { gapKeywordClause } from './generate';

interface MatchRow {
  job_id: number;
  score: number;
  missing_skills_json: string;
  salary_max: number | null;
  title: string;
  company: string;
}

function parseMissing(raw: string): string[] {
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

/** 收集全库合并缺口的原料；一个匹配都没有时抛错，调用方自己决定怎么兜底。 */
export function collectGlobalGapInput(db: Db, keyword = ''): GlobalGapInput {
  const filter = gapKeywordClause(keyword);
  const rows = db
    .prepare(
      `select m.job_id, m.score, m.missing_skills_json, j.salary_max, j.title, j.company
       from matches m join jobs j on j.id = m.job_id
       where j.archived_at = ''${filter.sql}
         and m.score = (select max(m2.score) from matches m2 where m2.job_id = m.job_id)`,
    )
    .all(...filter.params) as unknown as MatchRow[];

  // 同一岗位可能被多个批次都打到了同一个「最高分」，只算一次。
  const seen = new Set<number>();
  const unique = rows.filter((row) => {
    if (seen.has(row.job_id)) return false;
    seen.add(row.job_id);
    return true;
  });

  if (unique.length === 0) throw new Error('还没有任何匹配结果');

  const freq = new Map<string, number>();
  for (const row of unique) {
    for (const skill of parseMissing(row.missing_skills_json)) {
      freq.set(skill, (freq.get(skill) ?? 0) + 1);
    }
  }

  const matches: MatchInput[] = unique.map((row) => ({
    jobId: row.job_id,
    score: row.score,
    missingSkills: parseMissing(row.missing_skills_json).filter(
      (skill) => (freq.get(skill) ?? 0) >= 3,
    ),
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
