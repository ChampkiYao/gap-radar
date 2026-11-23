/**
 * 岗位接口：列表 / 详情 / 筛选项 / 导入。
 *
 * 注意路由顺序：`/jobs/filters` 必须写在 `/jobs/:id` 前面，
 * 否则 `filters` 会被当成 id 参数，返回 400。
 */

import { Router } from 'express';
import { importJobsSchema, jobQuerySchema } from '@gap/shared';
import { getDb } from '../db/client';
import { badRequest, notFound } from '../lib/errors';
import { importJobpilotRows } from '../services/jobs/import';
import { getJob, getJobFilters, listJobs } from '../services/jobs/query';

export const jobsRouter: Router = Router();

/** GET /api/jobs?q=&city=&salaryMin=&salaryMax=&exp=&onlyUnmatched=&page=&pageSize=&sort= */
jobsRouter.get('/jobs', (req, res) => {
  const parsed = jobQuerySchema.safeParse(req.query);
  if (!parsed.success) {
    throw badRequest('查询参数不合法', parsed.error.issues);
  }
  res.json({ ok: true, data: listJobs(getDb(), parsed.data) });
});

/** GET /api/jobs/filters —— 下拉框与滑条的取值范围。 */
jobsRouter.get('/jobs/filters', (_req, res) => {
  res.json({ ok: true, data: getJobFilters(getDb()) });
});

/** GET /api/jobs/:id —— 含 JD 全文，供详情抽屉使用。 */
jobsRouter.get('/jobs/:id', (req, res) => {
  const id = Number(req.params.id);
  if (!Number.isInteger(id) || id <= 0) {
    throw badRequest('岗位 id 必须是正整数');
  }

  const job = getJob(getDb(), id);
  if (!job) {
    throw notFound(`岗位 ${id} 不存在`);
  }
  res.json({ ok: true, data: job });
});

/** POST /api/jobs/import —— jobpilot JSON 导入（幂等）。 */
jobsRouter.post('/jobs/import', (req, res) => {
  const parsed = importJobsSchema.safeParse(req.body);
  if (!parsed.success) {
    throw badRequest('导入内容不合法，需要 {source, items[]}', parsed.error.issues);
  }

  const summary = importJobpilotRows(getDb(), parsed.data.items);
  res.json({ ok: true, data: summary });
});
