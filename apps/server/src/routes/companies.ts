/** 公司聚合与岗位真实性接口。 */

import { Router } from 'express';
import { z } from 'zod';
import { getDb } from '../db/client';
import { badRequest, notFound } from '../lib/errors';
import {
  getCompanyDetail,
  getJobAuthenticity,
  listCompanies,
} from '../services/companies/aggregate';

export const companiesRouter: Router = Router();

/** GET /api/companies?q= */
companiesRouter.get('/companies', (req, res) => {
  const parsed = z.object({ q: z.string().trim().max(50).optional() }).safeParse(req.query);
  if (!parsed.success) throw badRequest('q 不合法', parsed.error.issues);

  res.json({ ok: true, data: listCompanies(getDb(), parsed.data.q ?? '') });
});

/** GET /api/companies/:name */
companiesRouter.get('/companies/:name', (req, res) => {
  const detail = getCompanyDetail(getDb(), decodeURIComponent(req.params.name));
  if (!detail) throw notFound('这个公司下没有在库岗位');
  res.json({ ok: true, data: detail });
});

/** GET /api/jobs/:id/authenticity —— 单岗位真实性。 */
companiesRouter.get('/jobs/:id/authenticity', (req, res) => {
  const jobId = Number(req.params.id);
  if (!Number.isInteger(jobId) || jobId <= 0) throw badRequest('岗位 id 不合法');

  const result = getJobAuthenticity(getDb(), jobId);
  if (!result) throw notFound(`岗位 ${jobId} 不存在`);
  res.json({ ok: true, data: result });
});
