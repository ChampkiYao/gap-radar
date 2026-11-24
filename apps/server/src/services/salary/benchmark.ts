/**
 * 薪资基准：按关键词/城市统计岗位薪资分位，并看匹配分档对应的薪资。
 *
 * 只用「薪资上下限都齐全」的岗位，避免未标薪资把分布拉低。
 */

import type { SalaryBenchmark } from '@gap/shared';
import type { Db } from '../../db/client';

function percentile(sorted: number[], p: number): number | null {
  if (sorted.length === 0) return null;
  const index = (sorted.length - 1) * p;
  const low = Math.floor(index);
  const high = Math.ceil(index);
  const value = sorted[low] ?? 0;
  const next = sorted[high] ?? value;
  return Math.round((value + (next - value) * (index - low)) * 10) / 10;
}

const BUCKETS = [
  { label: '<10K', test: (v: number) => v < 10 },
  { label: '10-15K', test: (v: number) => v >= 10 && v < 15 },
  { label: '15-20K', test: (v: number) => v >= 15 && v < 20 },
  { label: '20-30K', test: (v: number) => v >= 20 && v < 30 },
  { label: '30K+', test: (v: number) => v >= 30 },
];

export function salaryBenchmark(
  db: Db,
  input: { keyword: string; city: string },
): SalaryBenchmark {
  const keyword = input.keyword.trim();
  const city = input.city.trim();

  const params: unknown[] = [`%${keyword}%`];
  let where = "archived_at = '' and salary_min is not null and salary_max is not null and title like ?";
  if (city) {
    where += ' and city = ?';
    params.push(city);
  }

  const rows = db
    .prepare(`select id, salary_min, salary_max from jobs where ${where}`)
    .all(...params) as unknown as Array<{ id: number; salary_min: number; salary_max: number }>;

  const mids = rows
    .map((row) => (row.salary_min + row.salary_max) / 2)
    .sort((a, b) => a - b);

  const buckets = BUCKETS.map((bucket) => ({
    label: bucket.label,
    count: mids.filter((value) => bucket.test(value)).length,
  }));

  // 匹配分档 → 平均薪资（用每个岗位历史最高分）
  const scoreRows = db
    .prepare(
      `select (select max(m.score) from matches m where m.job_id = j.id) as best,
              j.salary_min, j.salary_max
       from jobs j
       where j.archived_at = '' and j.salary_min is not null and j.salary_max is not null
         and j.title like ? ${city ? 'and j.city = ?' : ''}`,
    )
    .all(...params) as unknown as Array<{
    best: number | null;
    salary_min: number;
    salary_max: number;
  }>;

  const bands = [
    { band: '80 分以上', test: (score: number) => score >= 80 },
    { band: '60~79 分', test: (score: number) => score >= 60 && score < 80 },
    { band: '45~59 分', test: (score: number) => score >= 45 && score < 60 },
    { band: '45 分以下', test: (score: number) => score < 45 },
  ];

  const scoreBands = bands.map((band) => {
    const hits = scoreRows.filter((row) => row.best !== null && band.test(row.best));
    const avg =
      hits.length > 0
        ? hits.reduce((sum, row) => sum + (row.salary_min + row.salary_max) / 2, 0) / hits.length
        : null;

    return {
      band: band.band,
      avgSalary: avg === null ? null : Math.round(avg * 10) / 10,
      count: hits.length,
    };
  });

  return {
    keyword,
    city,
    count: rows.length,
    p25: percentile(mids, 0.25),
    p50: percentile(mids, 0.5),
    p75: percentile(mids, 0.75),
    buckets,
    scoreBands,
  };
}
