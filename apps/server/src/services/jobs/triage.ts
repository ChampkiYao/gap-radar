/**
 * 岗位整理：把匹配结果分成「推荐 / 可转岗 / 低性价比 / 不匹配」四档。
 *
 * 关键约束：**可转岗单独一档，永远不会进入「建议归档」名单**。
 * 判定可转岗看两个信号：岗位标题属于相邻职能，或缺失技能里有一半以上是一周能补的。
 *
 * 规则是纯函数（classifyJob），阈值可调，方便单测与以后做界面滑条。
 */

import type { TriageBucketName, TriageJob, TriageResult } from '@gap/shared';
import { lookupLearnCost } from '@gap/shared';
import type { Db } from '../../db/client';

/** 整理阈值。 */
export interface TriageOptions {
  /** 低于这个分视为不匹配（默认 45）。 */
  minScore: number;
  /** 低于这个月薪（K）视为性价比低（默认 12）。 */
  minSalary: number;
}

/** 相邻职能关键词：这些岗位即使分数低，也可能值得转。 */
const TRANSFERABLE_TITLE = /(全栈|node|小程序|产品|测试|运维|实施|技术支持|数据|设计|运营|解决方案)/i;

/** 缺失技能里有多少个「一周能补」的，才算值得转。 */
const TRANSFERABLE_LEARNABLE_COUNT = 2;

/** 单个岗位的判定结果。 */
export interface Classification {
  bucket: TriageBucketName;
  reason: string;
}

/**
 * 判定一个岗位的档位。
 *
 * 顺序很重要：先看可转岗信号，避免把「差一点但方向对」的岗位误归档。
 */
export function classifyJob(
  job: {
    title: string;
    salaryMax: number | null;
    score: number;
    missingSkills: string[];
  },
  options: TriageOptions,
): Classification {
  const learnable = job.missingSkills.filter((skill) => lookupLearnCost(skill) === 1).length;
  const titleHit = TRANSFERABLE_TITLE.test(job.title);
  const transferable = learnable >= TRANSFERABLE_LEARNABLE_COUNT || titleHit;
  const salaryKnown = job.salaryMax !== null;
  const salaryOk = !salaryKnown || (job.salaryMax ?? 0) >= options.minSalary;

  if (job.score >= options.minScore && salaryOk) {
    return {
      bucket: 'recommended',
      reason: `匹配分 ${job.score.toFixed(0)}，薪资${salaryKnown ? ` ${job.salaryMax}K` : '未标'}，值得投`,
    };
  }

  if (job.score >= options.minScore && !salaryOk) {
    return {
      bucket: 'lowValue',
      reason: `匹配分 ${job.score.toFixed(0)} 够得着，但薪资 ${job.salaryMax}K 低于 ${options.minSalary}K`,
    };
  }

  // 分数不够，但方向对：标题相邻职能，或缺失技能多半能快速补
  if (transferable && job.score >= 25) {
    const why = titleHit
      ? `岗位方向可转（${job.title}）`
      : `缺口里 ${learnable} 个技能一周内能补`;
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

/**
 * 生成整理结果。
 *
 * @returns 批次不存在返回 null（由路由转 404）。
 */
export function buildTriage(
  db: Db,
  analysisId: string,
  options: TriageOptions,
): TriageResult | null {
  const analysis = db.prepare('select id from analysis where id = ?').get(analysisId) as
    | { id: string }
    | undefined;
  if (!analysis) return null;

  const rows = db
    .prepare(
      `select m.job_id, m.score, m.missing_skills_json,
              j.title, j.company, j.salary_text, j.salary_max
       from matches m join jobs j on j.id = m.job_id
       where m.analysis_id = ? and j.archived_at = ''
       order by m.score desc`,
    )
    .all(analysisId) as unknown as MatchRow[];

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

  for (const row of rows) {
    const missingSkills = parseMissing(row.missing_skills_json);
    const { bucket, reason } = classifyJob(
      {
        title: row.title,
        salaryMax: row.salary_max,
        score: row.score,
        missingSkills,
      },
      options,
    );

    counts[bucket] += 1;

    // 每个桶最多展示 50 条，避免一次传几千条给前端
    if (buckets[bucket].length < 50) {
      buckets[bucket].push({
        jobId: row.job_id,
        title: row.title,
        company: row.company,
        salaryText: row.salary_text,
        salaryMax: row.salary_max,
        score: row.score,
        reason,
        missingSkills: missingSkills.slice(0, 6),
      });
    }

    if (bucket === 'lowValue' || bucket === 'mismatch') {
      archiveCandidateIds.push(row.job_id);
    }
  }

  return {
    analysisId,
    thresholds: { minScore: options.minScore, minSalary: options.minSalary },
    buckets,
    counts,
    archiveCandidateIds,
  };
}
