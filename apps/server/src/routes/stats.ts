/**
 * 统计接口：前端图表用。
 *
 * 只做聚合，不返回明细——图表要的是分布，明细接口已经有了。
 */

import { Router } from 'express';
import type { SalaryBucket } from '@gap/shared';
import { getDb } from '../db/client';

export const statsRouter: Router = Router();

/** 薪资区间：5K 一档，最后 30K+。 */
const BOUNDS = [0, 5, 10, 15, 20, 25, 30];

statsRouter.get('/stats/salary', (_req, res) => {
  const rows = getDb()
    .prepare(
      "select salary_min from jobs where archived_at = '' and salary_min is not null order by salary_min",
    )
    .all() as unknown as Array<{ salary_min: number }>;

  const buckets: SalaryBucket[] = [];

  for (let index = 0; index < BOUNDS.length; index += 1) {
    const low = BOUNDS[index] ?? 0;
    const high = BOUNDS[index + 1];
    const label = high === undefined ? `${low}K+` : `${low}-${high}K`;
    const count = rows.filter((row) =>
      high === undefined ? row.salary_min >= low : row.salary_min >= low && row.salary_min < high,
    ).length;
    buckets.push({ label, count });
  }

  res.json({ ok: true, data: { buckets } });
});
