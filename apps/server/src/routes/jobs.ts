/**
 * 岗位接口：列表 / 详情 / 筛选项 / 导入。
 *
 * 注意路由顺序：`/jobs/filters` 必须写在 `/jobs/:id` 前面，
 * 否则 `filters` 会被当成 id 参数，返回 400。
 */

import { Router } from 'express';
import { importJobsSchema, jobQuerySchema, manualJobSchema } from '@gap/shared';
import { z } from 'zod';
import { getDb } from '../db/client';
import { badRequest, notFound } from '../lib/errors';
import { archiveJobs, archiveStale, restoreJobs, stalePreview } from '../services/jobs/archive';
import { fetchBossJobDraft } from '../services/crawl/job-detail';
import { importJobpilotRows } from '../services/jobs/import';
import { createManualJob, parseManualJd } from '../services/jobs/manual';
import { generateReview, latestReview } from '../services/resume/review';
import { getJobGreeting, regenerateJobGreeting } from '../services/analysis/greeting';
import { atsReportFor } from '../services/resume/ats';
import {
  generateResumeKit,
  latestResumeKit,
  renderKitHtml,
} from '../services/resume/kit';
import { getResume } from '../services/resume/store';
import { generateInterviewGuide, latestInterviewGuide } from '../services/interview/guide';
import { getJob, getJobFilters, listJobs } from '../services/jobs/query';
import { refreshStaleTags } from '../services/jobs/tags';
import { classifyIndustries, getIndustryProgress } from '../services/analysis/industry';
import { setJobOutsourcing } from '../services/jobs/outsourcing';
import { buildTriage, buildTriageAll } from '../services/jobs/triage';
import { getProfileSettings } from '../services/settings/store';

export const jobsRouter: Router = Router();

/** GET /api/jobs?q=&city=&salaryMin=&salaryMax=&exp=&onlyUnmatched=&page=&pageSize=&sort= */
jobsRouter.get('/jobs', (req, res) => {
  const parsed = jobQuerySchema.safeParse(req.query);
  if (!parsed.success) {
    throw badRequest('查询参数不合法', parsed.error.issues);
  }
  const db = getDb();
  // 新采集/导入的岗位还没算过业务标签，这里顺手补齐（只写派生列，不动原始数据）
  refreshStaleTags(db);
  res.json({ ok: true, data: listJobs(db, parsed.data) });
});

/** GET /api/jobs/filters —— 下拉框与滑条的取值范围。 */
jobsRouter.get('/jobs/filters', (_req, res) => {
  res.json({ ok: true, data: getJobFilters(getDb()) });
});

/** GET /api/jobs/industry/progress —— 行业补齐进度（还剩多少、已判多少）。 */
jobsRouter.get('/jobs/industry/progress', (_req, res) => {
  res.json({ ok: true, data: getIndustryProgress(getDb()) });
});

const industryClassifySchema = z.object({
  /** 一次处理多少个；前端循环调用，边跑边看进度。 */
  limit: z.coerce.number().int().min(1).max(200).default(20),
});

/**
 * POST /api/jobs/industry/classify —— 用模型给「规则判不出标签」的岗位补行业。
 *
 * 只处理 business_tags 为空且没判过的岗位；同一段 JD 走缓存，不会重复花钱。
 */
jobsRouter.post('/jobs/industry/classify', async (req, res) => {
  const parsed = industryClassifySchema.safeParse(req.body ?? {});
  if (!parsed.success) throw badRequest('参数不合法', parsed.error.issues);
  res.json({ ok: true, data: await classifyIndustries(getDb(), { limit: parsed.data.limit }) });
});

const triageQuerySchema = z.object({
  analysisId: z.string().min(1),
  minScore: z.coerce.number().int().min(0).max(100).default(55),
  minSalary: z.coerce.number().int().min(0).max(200).default(11),
  keyword: z.string().trim().max(50).optional(),
});

/** GET /api/jobs/triage —— 按匹配结果把岗位分成四档。 */
jobsRouter.get('/jobs/triage', (req, res) => {
  const parsed = triageQuerySchema.safeParse(req.query);
  if (!parsed.success) throw badRequest('参数不合法：需要 analysisId', parsed.error.issues);

  const keyword = parsed.data.keyword ?? getProfileSettings(getDb()).targetDirections;
  const result =
    parsed.data.analysisId === 'all'
      ? buildTriageAll(
          getDb(),
          { minScore: parsed.data.minScore, minSalary: parsed.data.minSalary },
          keyword,
        )
      : buildTriage(
          getDb(),
          parsed.data.analysisId,
          { minScore: parsed.data.minScore, minSalary: parsed.data.minSalary },
          keyword,
        );

  if (!result) throw notFound(`批次 ${parsed.data.analysisId} 不存在`);
  res.json({ ok: true, data: result });
});

const archiveSchema = z.object({ jobIds: z.array(z.number().int().positive()).min(1).max(2000) });

/** POST /api/jobs/archive —— 归档指定岗位（软删除）。 */
jobsRouter.post('/jobs/archive', (req, res) => {
  const parsed = archiveSchema.safeParse(req.body);
  if (!parsed.success) throw badRequest('需要 { jobIds: number[] }', parsed.error.issues);

  const archived = archiveJobs(getDb(), parsed.data.jobIds);
  res.json({ ok: true, data: { archived } });
});

/** GET /api/jobs/stale?days=30 —— 预览过期岗位。 */
jobsRouter.get('/jobs/stale', (req, res) => {
  const days = Number(req.query['days'] ?? 30);
  if (!Number.isInteger(days) || days < 1 || days > 365) {
    throw badRequest('days 必须是 1-365 的整数');
  }
  res.json({ ok: true, data: stalePreview(getDb(), days) });
});

/** POST /api/jobs/restore —— 从回收站恢复岗位。 */
jobsRouter.post('/jobs/restore', (req, res) => {
  const parsed = archiveSchema.safeParse(req.body);
  if (!parsed.success) throw badRequest('jobIds 不合法', parsed.error.issues);

  const restored = restoreJobs(getDb(), parsed.data.jobIds);
  res.json({ ok: true, data: { restored } });
});

/** POST /api/jobs/stale/archive —— 归档过期岗位。 */
jobsRouter.post('/jobs/stale/archive', (req, res) => {
  const schema = z.object({ days: z.coerce.number().int().min(1).max(365).default(30) });
  const parsed = schema.safeParse(req.body);
  if (!parsed.success) throw badRequest('days 必须是 1-365 的整数', parsed.error.issues);

  const archived = archiveStale(getDb(), parsed.data.days);
  res.json({ ok: true, data: { archived, days: parsed.data.days } });
});

/** POST /api/jobs/manual/parse —— 粘贴文本，返回规则预填字段（不落库）。 */
jobsRouter.post('/jobs/manual/parse', (req, res) => {
  const schema = z.object({ text: z.string().min(10).max(20000) });
  const parsed = schema.safeParse(req.body);
  if (!parsed.success) throw badRequest('需要 { text }（至少 10 个字）', parsed.error.issues);

  res.json({ ok: true, data: parseManualJd(parsed.data.text) });
});

/** POST /api/jobs/manual —— 保存手动岗位，来源标记为 manual。 */
jobsRouter.post('/jobs/manual', (req, res) => {
  const parsed = manualJobSchema.safeParse(req.body);
  if (!parsed.success) throw badRequest('手动岗位字段不合法', parsed.error.issues);

  res.status(201).json({ ok: true, data: createManualJob(getDb(), parsed.data) });
});

/**
 * POST /api/jobs/fetch-boss —— 用采集浏览器打开 BOSS 岗位链接并抓取字段（不落库）。
 *
 * 会复用「项目打开岗位」的标签页；没登录或页面改版会直接报错，
 * 前端把结果填进表单，由用户核对后再走 /jobs/manual 保存。
 */
jobsRouter.post('/jobs/fetch-boss', async (req, res) => {
  const parsed = z.object({ url: z.string().trim().min(5).max(500) }).safeParse(req.body ?? {});
  if (!parsed.success) throw badRequest('链接不合法', parsed.error.issues);

  res.json({ ok: true, data: await fetchBossJobDraft(parsed.data.url) });
});

/** GET /api/jobs/:id/greeting —— 该岗位已有招呼语（取最高分匹配）。 */
jobsRouter.get('/jobs/:id/greeting', (req, res) => {
  res.json({ ok: true, data: { greeting: getJobGreeting(getDb(), Number(req.params.id)) } });
});

/** POST /api/jobs/:id/greeting —— 重新生成招呼语。 */
jobsRouter.post('/jobs/:id/greeting', async (req, res) => {
  const data = await regenerateJobGreeting(getDb(), Number(req.params.id));
  res.json({ ok: true, data });
});

/** GET /api/jobs/:id/review?resumeId= —— 最近一次审稿。 */
jobsRouter.get('/jobs/:id/review', (req, res) => {
  const resumeId = typeof req.query['resumeId'] === 'string' ? req.query['resumeId'] : '';
  if (resumeId.length === 0) throw badRequest('需要 resumeId');
  res.json({ ok: true, data: latestReview(getDb(), Number(req.params.id), resumeId) });
});

/** POST /api/jobs/:id/review —— 另起 AI 审稿并给改写稿。 */
jobsRouter.post('/jobs/:id/review', async (req, res) => {
  const parsed = z.object({ resumeId: z.string().min(1) }).safeParse(req.body);
  if (!parsed.success) throw badRequest('需要 { resumeId }', parsed.error.issues);
  res.status(201).json({ ok: true, data: await generateReview(getDb(), Number(req.params.id), parsed.data.resumeId) });
});

/** GET /api/jobs/:id/ats?resumeId= —— ATS 模拟检测（纯规则，不花钱）。 */
jobsRouter.get('/jobs/:id/ats', (req, res) => {
  const resumeId = typeof req.query['resumeId'] === 'string' ? req.query['resumeId'] : '';
  if (resumeId.length === 0) throw badRequest('需要 resumeId');

  res.json({ ok: true, data: atsReportFor(getDb(), Number(req.params.id), resumeId) });
});

/** POST /api/jobs/:id/resume-kit —— 生成岗位定制材料（摘要/要点/求职信）。 */
jobsRouter.post('/jobs/:id/resume-kit', async (req, res) => {
  const parsed = z.object({ resumeId: z.string().min(1) }).safeParse(req.body);
  if (!parsed.success) throw badRequest('需要 { resumeId }', parsed.error.issues);

  const data = await generateResumeKit(getDb(), Number(req.params.id), parsed.data.resumeId);
  res.status(201).json({ ok: true, data });
});

/** GET /api/jobs/:id/resume-kit?resumeId= —— 最近一份（没有返回 null）。 */
jobsRouter.get('/jobs/:id/resume-kit', (req, res) => {
  const resumeId = typeof req.query['resumeId'] === 'string' ? req.query['resumeId'] : '';
  if (resumeId.length === 0) throw badRequest('需要 resumeId');

  res.json({ ok: true, data: latestResumeKit(getDb(), Number(req.params.id), resumeId) });
});

/** GET /api/jobs/:id/resume-kit/print?resumeId= —— 可打印 HTML（另存为 PDF）。 */
jobsRouter.get('/jobs/:id/resume-kit/print', (req, res) => {
  const resumeId = typeof req.query['resumeId'] === 'string' ? req.query['resumeId'] : '';
  if (resumeId.length === 0) throw badRequest('需要 resumeId');

  const db = getDb();
  const jobId = Number(req.params.id);
  const job = getJob(db, jobId);
  if (!job) throw notFound('岗位不存在');
  const resume = getResume(db, resumeId);
  if (!resume) throw notFound('简历不存在');
  const variant = latestResumeKit(db, jobId, resumeId);
  if (!variant) throw notFound('还没有定制材料，先生成一份');

  res.type('html').send(renderKitHtml(job, resume, variant));
});

/** GET /api/jobs/:id/interview?resumeId= —— 最近一份面试宝典。 */
jobsRouter.get('/jobs/:id/interview', (req, res) => {
  const resumeId = typeof req.query['resumeId'] === 'string' ? req.query['resumeId'] : '';
  if (resumeId.length === 0) throw badRequest('需要 resumeId');

  const id = Number(req.params.id);
  const guide = latestInterviewGuide(getDb(), id, resumeId);
  if (!guide) throw notFound('这个岗位还没生成过面试宝典');
  res.json({ ok: true, data: guide });
});

/** POST /api/jobs/:id/interview —— 生成单岗面试宝典。 */
jobsRouter.post('/jobs/:id/interview', async (req, res) => {
  const id = Number(req.params.id);
  if (!Number.isInteger(id) || id <= 0) throw badRequest('岗位 id 必须是正整数');

  const schema = z.object({ resumeId: z.string().min(1) });
  const parsed = schema.safeParse(req.body);
  if (!parsed.success) throw badRequest('需要 { resumeId }', parsed.error.issues);

  const guide = await generateInterviewGuide(getDb(), id, parsed.data.resumeId);
  res.status(201).json({ ok: true, data: guide });
});

/** PATCH /api/jobs/:id/outsourcing —— 岗位级外包标记（人工优先于关键词）。 */
jobsRouter.patch('/jobs/:id/outsourcing', (req, res) => {
  const id = Number(req.params.id);
  if (!Number.isInteger(id) || id <= 0) throw badRequest('jobId 不合法');

  const parsed = z.object({ outsourcing: z.boolean().nullable() }).safeParse(req.body ?? {});
  if (!parsed.success) throw badRequest('需要 { outsourcing: true|false|null }', parsed.error.issues);

  const job = setJobOutsourcing(getDb(), id, parsed.data.outsourcing);
  if (!job) throw notFound('岗位不存在');
  res.json({ ok: true, data: job });
});

/** PATCH /api/jobs/:id/url —— 给岗位补/改 BOSS 链接（手动岗位常用）。 */
jobsRouter.patch('/jobs/:id/url', (req, res) => {
  const id = Number(req.params.id);
  if (!Number.isInteger(id) || id <= 0) throw badRequest('jobId 不合法');

  const parsed = z.object({ url: z.string().trim().max(500) }).safeParse(req.body);
  if (!parsed.success) throw badRequest('链接不合法', parsed.error.issues);

  const url = parsed.data.url;
  if (url.length > 0 && !/^https?:\/\//i.test(url)) {
    throw badRequest('链接需要以 http:// 或 https:// 开头');
  }

  const result = getDb().prepare('update jobs set url = ? where id = ?').run(url, id);
  if (result.changes === 0) throw notFound('岗位不存在');

  const job = getJob(getDb(), id);
  if (!job) throw notFound('岗位不存在');
  res.json({ ok: true, data: job });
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
