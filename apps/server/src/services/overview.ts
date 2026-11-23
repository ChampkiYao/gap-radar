/**
 * 概览统计：一屏看清「有多少岗位、匹配了多少、最该补什么、采集在干嘛」。
 */

import type { OverviewData } from '@gap/shared';
import { gapReportPayloadSchema } from '@gap/shared';
import type { Db } from '../db/client';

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

  const gapRow = db
    .prepare('select payload_json from gap_reports order by created_at desc limit 1')
    .get() as { payload_json: string } | undefined;

  let gaps: OverviewData['gaps'] = [];
  if (gapRow) {
    try {
      const parsed = gapReportPayloadSchema.parse(JSON.parse(gapRow.payload_json));
      gaps = parsed.gaps.slice(0, 5).map((gap) => ({
        skill: gap.skill,
        rate: gap.rate,
        priority: gap.priority,
        tier: gap.tier,
      }));
    } catch {
      gaps = [];
    }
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
