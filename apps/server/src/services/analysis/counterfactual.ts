/**
 * 反事实模拟：如果补上某个缺口技能，这个岗位的匹配分会变成多少。
 *
 * 不是再调一次模型（太贵、也不稳定），而是用已存的子分做线性推演：
 * - 总分里技能占 40%，补技能主要抬「skill」子分；
 * - 每补一个缺口，按缺口数量均摊技能提升空间（保守系数 0.75）；
 * - 经验/业务/硬性条件不变——补技能不会改变工作年限。
 *
 * 结论用于「学什么最值」的相对排序，不是精确预测。
 */

import { SCORE_WEIGHTS, lookupLearnCost } from '@gap/shared';
import type { SubScores } from '@gap/shared';
import type { Db } from '../../db/client';
import { notFound } from '../../lib/errors';

/** 单个技能补齐后的推演。 */
export interface CounterfactualOption {
  skill: string;
  /** 1=一周，2=一个月，4=一个季度（未知按 2）。 */
  learnCost: number;
  newScore: number;
  delta: number;
}

export interface CounterfactualResult {
  currentScore: number;
  subScores: SubScores;
  options: CounterfactualOption[];
  /** 所有缺口都补齐的乐观上限。 */
  allDone: { newScore: number; delta: number };
}

const SKILL_GAIN = 0.75;

function parseMissing(raw: string): string[] {
  try {
    const parsed: unknown = JSON.parse(raw);
    return Array.isArray(parsed) ? parsed.filter((item): item is string => typeof item === 'string') : [];
  } catch {
    return [];
  }
}

function parseSubScores(raw: string): SubScores {
  const fallback: SubScores = { skill: 60, experience: 60, business: 60, hard: 60 };

  try {
    const parsed: unknown = JSON.parse(raw);
    if (typeof parsed !== 'object' || parsed === null) return fallback;
    const source = parsed as Record<string, unknown>;
    const pick = (key: string): number => {
      const value = source[key];
      return typeof value === 'number' && Number.isFinite(value) ? value : fallback.skill;
    };
    return { skill: pick('skill'), experience: pick('experience'), business: pick('business'), hard: pick('hard') };
  } catch {
    return fallback;
  }
}

function weighted(subScores: SubScores): number {
  const total =
    subScores.skill * SCORE_WEIGHTS.skill +
    subScores.experience * SCORE_WEIGHTS.experience +
    subScores.business * SCORE_WEIGHTS.business +
    subScores.hard * SCORE_WEIGHTS.hard;

  return Math.round(total * 10) / 10;
}

/** 推演：补掉 removed 个缺口后的总分。 */
function scoreAfter(subScores: SubScores, removed: number, total: number): number {
  if (total <= 0) return weighted(subScores);

  const room = 100 - subScores.skill;
  const newSkill = Math.min(100, subScores.skill + room * SKILL_GAIN * (removed / total));

  return weighted({ ...subScores, skill: newSkill });
}

/** 计算某个岗位的反事实结果。 */
export function simulateCounterfactual(
  db: Db,
  analysisId: string,
  jobId: number,
): CounterfactualResult {
  const row = db
    .prepare(
      'select score, sub_scores_json, missing_skills_json from matches where analysis_id = ? and job_id = ?',
    )
    .get(analysisId, jobId) as
    | { score: number; sub_scores_json: string; missing_skills_json: string }
    | undefined;

  if (!row) throw notFound('这个岗位还没有匹配结果');

  const subScores = parseSubScores(row.sub_scores_json);
  const missing = [...new Set(parseMissing(row.missing_skills_json))];
  const currentScore = Math.round(row.score * 10) / 10;

  const options = missing
    .map<CounterfactualOption>((skill) => {
      const newScore = scoreAfter(subScores, 1, missing.length);
      return {
        skill,
        learnCost: lookupLearnCost(skill) ?? 2,
        newScore,
        delta: Math.round((newScore - currentScore) * 10) / 10,
      };
    })
    .sort((a, b) => b.delta - a.delta);

  const allScore = scoreAfter(subScores, missing.length, missing.length);

  return {
    currentScore,
    subScores,
    options,
    allDone: {
      newScore: allScore,
      delta: Math.round((allScore - currentScore) * 10) / 10,
    },
  };
}
