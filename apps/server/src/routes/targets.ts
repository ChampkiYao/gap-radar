/** 目标公司接口。 */

import { Router } from 'express';
import { z } from 'zod';
import { getDb } from '../db/client';
import { badRequest, notFound } from '../lib/errors';
import {
  addTargetCompany,
  listTargetCompanies,
  removeTargetCompany,
} from '../services/targets/store';

export const targetsRouter: Router = Router();

targetsRouter.get('/target-companies', (_req, res) => {
  res.json({ ok: true, data: listTargetCompanies(getDb()) });
});

targetsRouter.post('/target-companies', (req, res) => {
  const parsed = z
    .object({ name: z.string().trim().min(1).max(100), note: z.string().max(500).optional() })
    .safeParse(req.body);
  if (!parsed.success) throw badRequest('公司名不合法', parsed.error.issues);

  res.status(201).json({ ok: true, data: addTargetCompany(getDb(), parsed.data.name, parsed.data.note ?? '') });
});

targetsRouter.delete('/target-companies/:name', (req, res) => {
  const name = decodeURIComponent(req.params.name);
  if (!removeTargetCompany(getDb(), name)) throw notFound('没有这家目标公司');
  res.json({ ok: true, data: { deleted: true } });
});
