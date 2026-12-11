/**
 * 概览统计：一屏看清「有多少岗位、匹配了多少、最该补什么、采集在干嘛」。
 */

import type { OverviewData } from '@gap/shared';
import type { Db } from '../db/client';
import { buildGapPayload } from './gap/aggregate';
import { collectGlobalGapInput } from './gap/global';
import { resolveLearnCostsSync } from './gap/learn-cost';
import { canonicalizeSkill } from './gap/skill-canonical';
import { canonicalKeySet } from './gap/skill-canonical';
import { buildSkillTransfers } from './gap/transfer';
import { getActiveResume } from './resume/store';
import { parseResumeProficiency } from './resume/proficiency';

export function buildOverview(db: Db): OverviewData {
  const jobs = db
    .prepare(
      `select
         sum(case when archived_at = '' then 1 else 0 end) as total,
         sum(case when archived_at = '' and source = 'manual' then 1 else 0 end) as manual,
         sum(case when archived_at <> '' then 1 else 0 end) as archived
       from jobs`,
    )
    .get() as { total: number | null; manual: number | null; archived: number | null } | undefined;

  const matching = db
    .prepare(
      `select
         (select count(*) from analysis where status = 'done') as analyses,
         (select count(distinct job_id) from matches) as matched_jobs,
         (select avg(score) from matches) as avg_score,
         (select coalesce(sum(cost_usd), 0) from analysis) as cost_usd`,
    )
    .get() as
    | { analyses: number; matched_jobs: number; avg_score: number | null; cost_usd: number }
    | undefined;

  // 与「缺口报告 → 全部批次」共用同一份口径：按当前启用简历取每个岗位的最高分匹配，
  // 既不看「最近一份报告属于哪个批次」，也不混入其他简历版本的分数。
  // 学习成本只查内置表（不调 LLM），未知技能按默认中等成本，首页不值得为此花钱。
  let gaps: OverviewData['gaps'] = [];
  try {
    const activeResume = getActiveResume(db);
    // 「仅了解」不算已具备：缺口聚合要把这些技能移回缺口，迁移折扣也不能用它
    const proficiency = activeResume
      ? parseResumeProficiency(activeResume)
      : { proficient: [] as string[], basic: [] as string[], basicKeys: [] as string[] };
    const input = collectGlobalGapInput(db, '', [], activeResume?.id ?? null, proficiency.basicKeys);
    const skills = [
      ...new Set(
        input.matches
          .flatMap((match) => match.missingSkills)
          .map((raw) => canonicalizeSkill(raw)?.display)
          .filter((value): value is string => typeof value === 'string'),
      ),
    ];
    const learnCosts = resolveLearnCostsSync(db, skills);

    const transfers = buildSkillTransfers({
      resumeSkillNames: proficiency.proficient,
      gapSkills: skills,
      learnCosts,
    });

    const payload = buildGapPayload(input.matches, input.jobs, {
      jobCount: input.jobCount,
      costUsd: 0,
      learnCosts,
      transfers,
      ignoreSalaryLift: true,
      // 简历已经会的技能不算缺口（Vue3 归一化后也算 Vue）
      ownedSkills: canonicalKeySet(proficiency.proficient),
    });
    gaps = payload.gaps.slice(0, 5).map((gap) => ({
      skill: gap.skill,
      rate: gap.rate,
      priority: gap.priority,
      tier: gap.tier,
    }));
  } catch {
    // 还没跑过匹配：首页保持空
    gaps = [];
  }

  const crawl = db
    .prepare(
      `select count(*) as tasks,
              sum(case when status = 'running' then 1 else 0 end) as running
       from crawl_tasks`,
    )
    .get() as { tasks: number; running: number | null } | undefined;

  const lastCrawl = db
    .prepare('select status from crawl_tasks order by created_at desc limit 1')
    .get() as { status: string } | undefined;

  return {
    jobs: {
      total: jobs?.total ?? 0,
      manual: jobs?.manual ?? 0,
      archived: jobs?.archived ?? 0,
    },
    matching: {
      analyses: matching?.analyses ?? 0,
      matchedJobs: matching?.matched_jobs ?? 0,
      avgScore: matching?.avg_score === null || matching?.avg_score === undefined
        ? null
        : Math.round(matching.avg_score * 10) / 10,
      costUsd: Math.round((matching?.cost_usd ?? 0) * 10000) / 10000,
    },
    gaps,
    crawl: {
      tasks: crawl?.tasks ?? 0,
      running: crawl?.running ?? 0,
      lastStatus: lastCrawl?.status ?? null,
    },
  };
}
