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
import { listOutsourcingFlags, setOutsourcingFlag } from '../services/companies/outsourcing';

export const companiesRouter: Router = Router();

/** GET /api/companies?q= */
companiesRouter.get('/companies', (req, res) => {
  const parsed = z.object({ q: z.string().trim().max(50).optional() }).safeParse(req.query);
  if (!parsed.success) throw badRequest('q 不合法', parsed.error.issues);

  res.json({ ok: true, data: listCompanies(getDb(), parsed.data.q ?? '') });
});

/** GET /api/companies/outsourcing-flags —— 全部人工外包标记。 */
companiesRouter.get('/companies/outsourcing-flags', (_req, res) => {
  res.json({ ok: true, data: listOutsourcingFlags(getDb()) });
});

/**
 * PUT /api/companies/outsourcing-flags —— 设置/清除公司外包标记。
 *
 * 必须定义在 `/companies/:name` 之前，否则会被当成公司名。
 */
companiesRouter.put('/companies/outsourcing-flags', (req, res) => {
  const parsed = z
    .object({
      company: z.string().trim().min(1).max(120),
      outsourcing: z.boolean().nullable(),
    })
    .safeParse(req.body ?? {});
  if (!parsed.success) throw badRequest('需要 { company, outsourcing: true|false|null }', parsed.error.issues);

  const saved = setOutsourcingFlag(getDb(), parsed.data.company, parsed.data.outsourcing);
  res.json({ ok: true, data: saved });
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
