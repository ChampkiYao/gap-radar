/**
 * 岗位整理：把匹配结果分成「推荐 / 可转岗 / 转岗成本高 / 不匹配」四档。
 *
 * 关键约束：**可转岗单独一档，永远不会进入「建议归档」名单**。
 *
 * 「转岗成本高」不是「薪资低」，而是：方向能转，但代价太大——
 * 要补的技能太多、经验要降级、或者降薪超过 20%。这类才建议你放弃。
 */

import type { TriageBucketName, TriageJob, TriageResult } from '@gap/shared';
import { lookupLearnCost } from '@gap/shared';
import type { Db } from '../../db/client';

/** 整理阈值。 */
export interface TriageOptions {
  /** 低于这个分视为不匹配（默认 45）。 */
  minScore: number;
  /** 目标月薪（K）：低于它的 80% 视为「降薪太多」。 */
  minSalary: number;
}

/** 相邻职能关键词：这些岗位即使分数低，也可能值得转。 */
const TRANSFERABLE_TITLE = /(全栈|node|小程序|产品|测试|运维|实施|技术支持|数据|设计|运营|解决方案)/i;

/** 缺失技能里有多少个「一周能补」的，才算方向可转。 */
const TRANSFERABLE_LEARNABLE_COUNT = 2;

/** 技能学习成本合计达到这个值（约 4.5 个月）就算「要补太多」。 */
const HEAVY_SKILL_COST = 4.5;

/** 经验分低于这个值，说明资历/级别不匹配（转过去要降级）。 */
const SENIORITY_MISMATCH = 40;

/** 降薪超过 20% 就算代价太大。 */
const SALARY_CUT_RATIO = 0.8;

/** 单个岗位的判定结果。 */
export interface Classification {
  bucket: TriageBucketName;
  reason: string;
}

/** 学习成本换算成「月」：1=一周，2=一个月，4=一个季度。 */
function costMonths(skills: string[]): number {
  return skills.reduce((sum, skill) => {
    const cost = lookupLearnCost(skill) ?? 2;
    if (cost === 1) return sum + 0.25;
    if (cost === 2) return sum + 1;
    return sum + 3;
  }, 0);
}

/**
 * 判定一个岗位的档位。
 *
 * 顺序：先推荐 → 再「能转但代价大」→ 再「能转且代价可接受」→ 最后不匹配。
 * 这样不会把「方向对、但代价太高」的岗位误当成完全不匹配。
 */
export function classifyJob(
  job: {
    title: string;
    salaryMax: number | null;
    score: number;
    missingSkills: string[];
    /** 经验子分（0-100）；不传按 70 处理。 */
    experienceScore?: number;
  },
  options: TriageOptions,
): Classification {
  const learnable = job.missingSkills.filter((skill) => lookupLearnCost(skill) === 1).length;
  const totalMonths = costMonths(job.missingSkills);
  const titleHit = TRANSFERABLE_TITLE.test(job.title);
  const salaryKnown = job.salaryMax !== null;
  const salary = job.salaryMax ?? 0;
  const salaryOk = !salaryKnown || salary >= options.minSalary;
  const payCut = salaryKnown && salary < options.minSalary * SALARY_CUT_RATIO;
  const heavySkills = totalMonths >= HEAVY_SKILL_COST;
  const seniorityMismatch = (job.experienceScore ?? 70) < SENIORITY_MISMATCH;

  // 方向相关：相邻职能、缺口大多能快速补，或分数已经接近可投线。
  // 不能只看「分数 ≥25」——机械/电气这类岗位也会拿到 20+ 分，会被误判成可转岗。
  const directionRelated =
    titleHit || learnable >= TRANSFERABLE_LEARNABLE_COUNT || job.score >= options.minScore * 0.75;

  if (job.score >= options.minScore && salaryOk && !seniorityMismatch && !(titleHit && heavySkills)) {
    return {
      bucket: 'recommended',
      reason: `匹配分 ${job.score.toFixed(0)}，薪资${salaryKnown ? ` ${salary}K` : '未标'}，值得投`,
    };
  }

  const highCost =
    payCut || seniorityMismatch || (titleHit && heavySkills);

  if (directionRelated && highCost) {
    const reasons: string[] = [];
    if (payCut) {
      const cut = Math.round((1 - salary / options.minSalary) * 100);
      reasons.push(`薪资 ${salary}K 比目标 ${options.minSalary}K 低 ${cut}%`);
    }
    if (titleHit && heavySkills) {
      reasons.push(`换方向要补 ${job.missingSkills.length} 个技能，约 ${Math.ceil(totalMonths)} 个月`);
    }
    if (seniorityMismatch) reasons.push('经验要求偏高，转过去要降级');

    return {
      bucket: 'lowValue',
      reason: `方向能转，但代价大：${reasons.join('；')}`,
    };
  }

  if (directionRelated) {
    const why = titleHit
      ? `岗位方向可转（${job.title}）`
      : learnable >= TRANSFERABLE_LEARNABLE_COUNT
        ? `缺口里 ${learnable} 个技能一周内能补`
        : '方向有重合';
    return {
      bucket: 'transferable',
      reason: `匹配分 ${job.score.toFixed(0)} 偏低，但${why}，先留着`,
    };
  }

  return {
    bucket: 'mismatch',
    reason: `匹配分 ${job.score.toFixed(0)}，技能与方向都不匹配`,
  };
}

interface MatchRow {
  job_id: number;
  score: number;
  sub_scores_json: string;
  missing_skills_json: string;
  title: string;
  company: string;
  salary_text: string;
  salary_max: number | null;
}

function parseMissing(raw: string): string[] {
  try {
    const parsed: unknown = JSON.parse(raw);
    return Array.isArray(parsed) ? parsed.filter((item): item is string => typeof item === 'string') : [];
  } catch {
    return [];
  }
}

/** 从子分里取经验分；坏数据当作没传。 */
function parseExperienceScore(raw: string): number | undefined {
  try {
    const parsed: unknown = JSON.parse(raw);
    if (typeof parsed !== 'object' || parsed === null) return undefined;
    const value = (parsed as Record<string, unknown>)['experience'];
    return typeof value === 'number' && Number.isFinite(value) ? value : undefined;
  } catch {
    return undefined;
  }
}

/**
 * 生成整理结果。
 *
 * @returns 批次不存在返回 null（由路由转 404）。
 */function buildFromRows(
  analysisId: string,
  rows: MatchRow[],
  options: TriageOptions,
  isOutside?: (title: string) => boolean,
): Omit<TriageResult, 'excluded'> {
  const buckets: Record<TriageBucketName, TriageJob[]> = {
    recommended: [],
    transferable: [],
    lowValue: [],
    mismatch: [],
  };
  const counts: Record<TriageBucketName, number> = {
    recommended: 0,
    transferable: 0,
    lowValue: 0,
    mismatch: 0,
  };
  const archiveCandidateIds: number[] = [];
  const archiveCandidates: { lowValue: number[]; mismatch: number[] } = {
    lowValue: [],
    mismatch: [],
  };

  for (const row of rows) {
    const missingSkills = parseMissing(row.missing_skills_json);
    const { bucket, reason } = classifyJob(
      {
        title: row.title,
        salaryMax: row.salary_max,
        score: row.score,
        missingSkills,
        experienceScore: parseExperienceScore(row.sub_scores_json),
      },
      options,
    );

    counts[bucket] += 1;

    // 展示上限放宽：328 条量级直接全给前端，支持搜索和逐条归档
    if (buckets[bucket].length < 500) {
      buckets[bucket].push({
        jobId: row.job_id,
        title: row.title,
        company: row.company,
        salaryText: row.salary_text,
        salaryMax: row.salary_max,
        score: row.score,
        reason,
        missingSkills: missingSkills.slice(0, 6),
        ...(isOutside?.(row.title) ? { outsideDirection: true } : {}),
      });
    }

    if (bucket === 'lowValue' || bucket === 'mismatch') {
      archiveCandidateIds.push(row.job_id);
      archiveCandidates[bucket].push(row.job_id);
    }
  }

  return {
    analysisId,
    thresholds: { minScore: options.minScore, minSalary: options.minSalary },
    buckets,
    counts,
    archiveCandidateIds,
    archiveCandidates,
  };
}

/** 方向判断：标题是否命中求职方向里的任意关键词。 */
function outsidePredicate(keyword: string): ((title: string) => boolean) | undefined {
  const words = keyword
    .split(/[/、,，]/)
    .map((item) => item.trim())
    .filter((item) => item.length > 0)
    .map((item) => item.toLowerCase());

  if (words.length === 0) return undefined;

  return (title: string) => {
    const lower = title.toLowerCase();
    return !words.some((word) => lower.includes(word));
  };
}

/** 方向外的在库岗位数量与样例（它们仍会参与分档，这里只做提示）。 */
function excludedOf(db: Db, keyword: string): TriageResult['excluded'] {
  const words = keyword
    .split(/[/、,，]/)
    .map((item) => item.trim())
    .filter((item) => item.length > 0);

  if (words.length === 0) return { count: 0, ids: [], jobs: [] };

  const likes = words.map((word) => `%${word}%`);
  const notClause = likes.map(() => 'j.title like ?').join(' or ');

  const countRow = db
    .prepare(
      `select count(*) as total from jobs j
       where j.archived_at = '' and not (${notClause})`,
    )
    .get(...likes) as { total: number };

  const idRows = db
    .prepare(
      `select j.id from jobs j
       where j.archived_at = '' and not (${notClause})
       order by j.fetched_at desc
       limit 2000`,
    )
    .all(...likes) as unknown as Array<{ id: number }>;

  const rows = db
    .prepare(
      `select j.id, j.title, j.company, j.salary_text,
              (select max(m.score) from matches m where m.job_id = j.id) as best_score
       from jobs j
       where j.archived_at = '' and not (${notClause})
       order by best_score desc, j.fetched_at desc
       limit 50`,
    )
    .all(...likes) as unknown as Array<{
    id: number;
    title: string;
    company: string;
    salary_text: string;
    best_score: number | null;
  }>;

  return {
    count: countRow.total,
    ids: idRows.map((row) => row.id),
    jobs: rows.map((row) => ({
      jobId: row.id,
      title: row.title,
      company: row.company,
      salaryText: row.salary_text,
      bestScore: row.best_score,
    })),
  };
}

export function buildTriage(
  db: Db,
  analysisId: string,
  options: TriageOptions,
  keyword = '',
): TriageResult | null {
  const analysis = db.prepare('select id from analysis where id = ?').get(analysisId) as
    | { id: string }
    | undefined;
  if (!analysis) return null;

  const rows = db
    .prepare(
      `select m.job_id, m.score, m.sub_scores_json, m.missing_skills_json,
              j.title, j.company, j.salary_text, j.salary_max
       from matches m join jobs j on j.id = m.job_id
       where m.analysis_id = ? and j.archived_at = ''
       order by m.score desc`,
    )
    .all(analysisId) as unknown as MatchRow[];

  return {
    ...buildFromRows(analysisId, rows, options, outsidePredicate(keyword)),
    excluded: excludedOf(db, keyword),
  };
}

/**
 * 全库合并整理：每个岗位取历史最高分的那次匹配。
 *
 * 用于「不想按批次看，只想看现在整个库该怎么处理」。
 */
export function buildTriageAll(db: Db, options: TriageOptions, keyword = ''): TriageResult {
  const rows = db
    .prepare(
      `select m.job_id, m.score, m.sub_scores_json, m.missing_skills_json,
              j.title, j.company, j.salary_text, j.salary_max
       from matches m join jobs j on j.id = m.job_id
       where j.archived_at = ''
         and m.score = (select max(m2.score) from matches m2 where m2.job_id = m.job_id)
       order by m.score desc`,
    )
    .all() as unknown as MatchRow[];

  // 同一岗位可能在不同批次拿到同分：按 job_id 去重，只留一条
  const seen = new Set<number>();
  const unique = rows.filter((row) => {
    if (seen.has(row.job_id)) return false;
    seen.add(row.job_id);
    return true;
  });

  return {
    ...buildFromRows('all', unique, options, outsidePredicate(keyword)),
    excluded: excludedOf(db, keyword),
  };
}
