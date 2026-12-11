/**
 * 缺口聚合（纯函数）：输入「匹配结果 + 岗位薪资」，输出缺口列表与结论。
 *
 * 两步处理：
 * 1. 技能归一化（skill-canonical）：把「React Hooks / React Router」收敛成 React；
 * 2. 加权排序：
 *    priority = 100 × (0.50 × 出现率归一
 *                     + 0.30 × 薪资溢价归一
 *                     + 0.20 × 学习成本省力得分)
 *               × 置信度（覆盖数 / 5，封顶 1）
 *
 * 置信度这一项很关键：只出现 1 次的技能样本太少，直接按出现率排序会让
 * 「某个高薪岗位要的冷门库」冲上第一。样本不足就降权，是统计上的常识。
 */

import type { GapReport, LearnCost, SkillGap } from '@gap/shared';
import {
  GAP_WEIGHTS,
  learnCostSaving,
  normalizeRate,
  normalizeSalaryLift,
  normalizeSkillName,
  TIER_THRESHOLDS,
} from '@gap/shared';
import { canonicalizeSkill, skillKey } from './skill-canonical';

/** 一条匹配里聚合需要的字段。 */
export interface MatchInput {
  jobId: number;
  score: number;
  missingSkills: string[];
}

/** 岗位里聚合需要的字段。 */
export interface JobInput {
  id: number;
  title: string;
  company: string;
  salaryMax: number | null;
}

/** 聚合选项。 */
export interface AggregateOptions {
  /** 批次计划匹配的岗位数（含失败），用于报告里的样本量说明。 */
  jobCount: number;
  /** 本批次花费（美元）。 */
  costUsd: number;
  /** 技能名（normalize 后）→ 学习成本；缺的按默认 2 处理。 */
  learnCosts: ReadonlyMap<string, LearnCost>;
  /** 全局合并时混了不同方向，薪资溢价没有可比基准，置空。 */
  ignoreSalaryLift?: boolean;
  /** 同族技能迁移折扣（key 为 normalize 后的技能名）。 */
  transfers?: ReadonlyMap<string, { from: string; cost: LearnCost }>;
  /**
   * 简历「熟练」技能的归一化 key 集合。
   *
   * 聚合时直接跳过这些技能：模型偶尔会把「Vue」判成缺口，
   * 但简历里 Vue3 已经算会，归一化后是同一个技能。
   */
  ownedSkills?: ReadonlySet<string>;
}

/** 报告正文（不含 id / 时间 / 算法版本等存储字段）。 */
export type GapPayload = Omit<GapReport, 'id' | 'analysisId' | 'createdAt' | 'algoVersion'>;

interface Bucket {
  display: string;
  count: number;
  jobIds: number[];
  salarySum: number;
  salaryCount: number;
  known: boolean;
}

/** 置信度满格所需的覆盖数。 */
const FULL_CONFIDENCE_COUNT = 5;

/**
 * 未收录进技能表的长尾词，覆盖不足这个数就不参与排名。
 *
 * Babel / Liquid 这类偶尔被 JD 提到、但不像「通用技能」的词，
 * 量少时会把真正的缺口挤下去；出现得足够多才值得看一眼。
 */
const UNKNOWN_MIN_COUNT = 8;

const DEFAULT_COST: LearnCost = 2;

/** JD 抽取残留的短语噪声：不是技能词，统计进去会污染缺口排名。 */
function isNoiseSkill(skill: string): boolean {
  if (skill.length > 16) return true;
  return /(经验|专业|优先|熟悉|了解|具备|要求|能力|教学|招生|教育)/.test(skill);
}

/**
 * 生成报告。
 *
 * @param matches 成功的匹配结果
 * @param jobs 本次批次涉及的岗位（用 id 关联薪资）
 * @param options 样本量与学习成本
 */
export function buildGapPayload(
  matches: MatchInput[],
  jobs: ReadonlyMap<number, JobInput>,
  options: AggregateOptions,
): GapPayload {
  const buckets = new Map<string, Bucket>();
  let salarySumAll = 0;
  let salaryCountAll = 0;

  for (const match of matches) {
    const job = jobs.get(match.jobId);
    const salary = job?.salaryMax ?? null;
    if (salary !== null) {
      salarySumAll += salary;
      salaryCountAll += 1;
    }

    // 同一岗位里多个原始写法可能归一成同一个技能（React / React Hooks）：
    // 每个岗位只计一次，否则 rate 会超过 1，报告 schema 直接校验失败。
    const seenSkills = new Set<string>();

    for (const raw of match.missingSkills) {
      const canonical = canonicalizeSkill(raw);
      if (!canonical) continue;
      if (isNoiseSkill(canonical.display)) continue;

      const key = skillKey(canonical.display);
      // 简历「熟练」里已有的技能不算缺口（Vue3 归一化后也是 vue）
      if (options.ownedSkills?.has(key)) continue;
      if (seenSkills.has(key)) continue;
      seenSkills.add(key);
      const bucket = buckets.get(key) ?? {
        display: canonical.display,
        count: 0,
        jobIds: [],
        salarySum: 0,
        salaryCount: 0,
        known: canonical.known,
      };

      bucket.count += 1;
      bucket.jobIds.push(match.jobId);
      if (salary !== null) {
        bucket.salarySum += salary;
        bucket.salaryCount += 1;
      }
      buckets.set(key, bucket);
    }
  }

  const matchedCount = matches.length;
  const overallAvgSalary = salaryCountAll > 0 ? salarySumAll / salaryCountAll : null;

  const gaps: SkillGap[] = [];

  for (const bucket of buckets.values()) {
    const rate = matchedCount > 0 ? bucket.count / matchedCount : 0;
    const avgSalaryMax = bucket.salaryCount > 0 ? bucket.salarySum / bucket.salaryCount : null;
    const salaryLift =
      !options.ignoreSalaryLift && avgSalaryMax !== null && overallAvgSalary !== null && overallAvgSalary > 0
        ? avgSalaryMax / overallAvgSalary
        : null;

    const gapNorm = normalizeSkillName(bucket.display);
    const originalLearnCost = options.learnCosts.get(gapNorm) ?? DEFAULT_COST;
    const transfer = options.transfers?.get(gapNorm);
    const learnCost = transfer?.cost ?? originalLearnCost;
    const priority = computePriority(rate, salaryLift, learnCost, bucket.count);

    // 长尾词过滤：没进技能表、覆盖又少的词不参与排名
    if (!bucket.known && bucket.count < UNKNOWN_MIN_COUNT) continue;

    gaps.push({
      skill: bucket.display,
      count: bucket.count,
      rate: round(rate, 4),
      avgSalaryMax: avgSalaryMax === null ? null : round(avgSalaryMax, 1),
      salaryLift: salaryLift === null ? null : round(salaryLift, 3),
      learnCost,
      ...(transfer ? { transferFrom: transfer.from, originalLearnCost } : {}),
      priority: round(priority, 1),
      tier: tierOf(priority),
      evidenceJobIds: bucket.jobIds.slice(0, 8),
      reason: buildReason(
        rate,
        avgSalaryMax,
        overallAvgSalary,
        learnCost,
        bucket.count,
        bucket.known,
        transfer?.from,
      ),
    });
  }

  gaps.sort((a, b) => b.priority - a.priority || b.count - a.count || a.skill.localeCompare(b.skill));

  const top = gaps[0];
  const avgScore =
    matchedCount > 0 ? matches.reduce((sum, item) => sum + item.score, 0) / matchedCount : 0;

  return {
    summary: {
      jobCount: options.jobCount,
      matchedCount,
      avgScore: round(avgScore, 1),
      costUsd: options.costUsd,
      headline: top
        ? `最值得补的是 ${top.skill}：${formatPercent(top.rate)} 的岗位在要（${top.count} 个），平均薪资上限 ${top.avgSalaryMax ?? '—'}K`
        : '样本里没有发现缺口技能（要么全匹配上了，要么匹配结果为空）',
    },
    gaps,
    suggestions: buildSuggestions(gaps.slice(0, 3), avgScore),
  };
}

/** 优先级公式（导出便于单测）。 */
export function computePriority(
  rate: number,
  salaryLift: number | null,
  learnCost: LearnCost,
  count = FULL_CONFIDENCE_COUNT,
): number {
  const base =
    GAP_WEIGHTS.rate * normalizeRate(rate) +
    GAP_WEIGHTS.salaryLift * normalizeSalaryLift(salaryLift) +
    GAP_WEIGHTS.costSaving * learnCostSaving(learnCost);

  const confidence = Math.min(count / FULL_CONFIDENCE_COUNT, 1);
  return Math.max(0, Math.min(100, base * confidence * 100));
}

/** 分档。 */
export function tierOf(priority: number): SkillGap['tier'] {
  if (priority >= TIER_THRESHOLDS.p0) return 'P0';
  if (priority >= TIER_THRESHOLDS.p1) return 'P1';
  return 'P2';
}

/** 把因子拼成人话，报告里能看到为什么排这个名次。 */
function buildReason(
  rate: number,
  avgSalaryMax: number | null,
  overallAvg: number | null,
  learnCost: LearnCost,
  count: number,
  known: boolean,
  transferFrom?: string,
): string {
  const rateText = `出现率 ${formatPercent(rate)}（${count} 个岗位）`;
  const salaryText =
    avgSalaryMax === null || overallAvg === null
      ? '薪资数据不足'
      : `覆盖岗位平均上限 ${avgSalaryMax.toFixed(1)}K（全体 ${overallAvg.toFixed(1)}K）`;
  const costText = `学习成本${learnCost === 1 ? '低（一周内）' : learnCost === 2 ? '中（一个月）' : '高（几个月）'}`;
  const transferText = transferFrom ? `；已有同类技能 ${transferFrom}，成本已打折` : '';
  const confidenceText = count < FULL_CONFIDENCE_COUNT ? '；样本偏少，已按置信度降权' : '';
  const unknownText = known ? '' : '；非内置技能词表，按原文统计';
  return `${rateText}；${salaryText}；${costText}${transferText}${confidenceText}${unknownText}`;
}

/** Top3 的可执行建议（模板化，不额外烧 token）。 */
function buildSuggestions(topGaps: SkillGap[], avgScore: number): GapPayload['suggestions'] {
  const scoreText = round(avgScore, 1);

  return topGaps.map((gap) => {
    const coverage = `覆盖 ${gap.count} 个岗位（约占样本 ${formatPercent(gap.rate)}）`;
    const why =
      gap.tier === 'P0'
        ? `${coverage}，是当前最划算的补强点。`
        : `${coverage}，优先级次之，可作为第二阶段目标。`;

    const how =
      gap.learnCost === 1
        ? `花的是一周：挑一个现有项目加上「${gap.skill}」，写清做了什么、解决了什么问题。`
        : gap.learnCost === 2
          ? `花的是一个月：用「${gap.skill}」独立做一个小项目（能跑、有 README、有取舍说明），放进简历项目列表。`
          : `花的是几个月：先不做深投入，读两篇入门材料、能在面试里讲清适用场景即可。`;

    const expectedGain = `当前样本平均分 ${scoreText}，补上后这些岗位的分数有明显提升空间。`;

    return { skill: gap.skill, why, how, expectedGain };
  });
}

function formatPercent(rate: number): string {
  return `${(rate * 100).toFixed(1)}%`;
}

function round(value: number, digits: number): number {
  const factor = 10 ** digits;
  return Math.round(value * factor) / factor;
}
