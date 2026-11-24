/** 薪资基准接口。 */

import { Router } from 'express';
import { z } from 'zod';
import { getDb } from '../db/client';
import { badRequest } from '../lib/errors';
import { salaryBenchmark } from '../services/salary/benchmark';

export const salaryRouter: Router = Router();

/** GET /api/salary/benchmark?keyword=&city= */
salaryRouter.get('/salary/benchmark', (req, res) => {
  const parsed = z
    .object({
      keyword: z.string().trim().max(50).default(''),
      city: z.string().trim().max(50).default(''),
    })
    .safeParse(req.query);

  if (!parsed.success) throw badRequest('参数不合法', parsed.error.issues);

  res.json({ ok: true, data: salaryBenchmark(getDb(), parsed.data) });
});
