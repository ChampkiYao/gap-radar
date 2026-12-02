/** 投递跟踪接口：列表 / 保存 / 更新 / 删除 / 漏斗统计。 */

import { Router } from 'express';
import { z } from 'zod';
import { PREP_CHECKLIST_KEYS } from '@gap/shared';
import { getDb } from '../db/client';
import { badRequest, notFound } from '../lib/errors';
import {
  applicationStats,
  deleteApplication,
  listApplications,
  upsertApplication,
} from '../services/jobs/applications';

export const applicationsRouter: Router = Router();

const statusSchema = z.enum([
  'todo',
  'applied',
  'read',
  'interview',
  'offer',
  'rejected',
  'withdrawn',
]);

const dateSchema = z.string().trim().max(20).optional();

const bodySchema = z.object({
  jobId: z.number().int().positive(),
  status: statusSchema.optional(),
  tier: z.enum(['recon', 'trial', 'formal']).optional(),
  appliedAt: dateSchema,
  followUpAt: dateSchema,
  note: z.string().max(2000).optional(),
  referralContact: z.string().max(100).optional(),
  referralStatus: z.enum(['', 'requested', 'submitted', 'interview']).optional(),
  referralNote: z.string().max(1000).optional(),
  prepChecklist: z.array(z.enum(PREP_CHECKLIST_KEYS)).max(PREP_CHECKLIST_KEYS.length).optional(),
});

/** GET /api/applications?status= */
applicationsRouter.get('/applications', (req, res) => {
  const parsed = z.object({ status: statusSchema.optional() }).safeParse(req.query);
  if (!parsed.success) throw badRequest('status 不合法', parsed.error.issues);

  res.json({ ok: true, data: listApplications(getDb(), parsed.data.status) });
});

/** GET /api/applications/stats */
applicationsRouter.get('/applications/stats', (_req, res) => {
  res.json({ ok: true, data: applicationStats(getDb()) });
});

/** POST /api/applications —— 新增或更新（幂等）。 */
applicationsRouter.post('/applications', (req, res) => {
  const parsed = bodySchema.safeParse(req.body);
  if (!parsed.success) throw badRequest('投递内容不合法', parsed.error.issues);

  const { jobId, ...patch } = parsed.data;
  res.json({ ok: true, data: upsertApplication(getDb(), jobId, patch) });
});

/** PATCH /api/applications/:jobId */
applicationsRouter.patch('/applications/:jobId', (req, res) => {
  const jobId = Number(req.params.jobId);
  if (!Number.isInteger(jobId) || jobId <= 0) throw badRequest('jobId 不合法');

  const parsed = bodySchema.omit({ jobId: true }).safeParse(req.body);
  if (!parsed.success) throw badRequest('投递内容不合法', parsed.error.issues);

  res.json({ ok: true, data: upsertApplication(getDb(), jobId, parsed.data) });
});

/** DELETE /api/applications/:jobId */
applicationsRouter.delete('/applications/:jobId', (req, res) => {
  const jobId = Number(req.params.jobId);
  if (!Number.isInteger(jobId) || jobId <= 0) throw badRequest('jobId 不合法');

  if (!deleteApplication(getDb(), jobId)) throw notFound('没有这条投递记录');
  res.json({ ok: true, data: { deleted: true } });
});
