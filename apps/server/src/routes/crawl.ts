/**
 * 采集任务接口。
 *
 * 创建后立即开跑（202），前端轮询任务与日志；
 * 暂停/续爬只改状态，真正的停点在 runner 的循环里检查。
 */

import { Router } from 'express';
import { z } from 'zod';
import { getDb } from '../db/client';
import { badRequest, notFound } from '../lib/errors';
import { getBrowserClient, killProfileChrome, resetClient } from '../services/crawl/cdp-client';
import { fetchExpectListApi, loadBossSession } from '../services/crawl/api';
import { getLoginStatus, logoutCrawlSession, openLoginPage, openUrlInCrawlBrowser, verifyLogin } from '../services/crawl/session';
import { pollQrLogin, startQrLogin } from '../services/crawl/qr-login';
import {
  createCrawlTask,
  getCrawlTask,
  listCrawlLogs,
  listCrawlTasks,
  pauseCrawlTask,
  resumeCrawlTask,
  runCrawlTask,
} from '../services/crawl/runner';

export const crawlRouter: Router = Router();

const filtersSchema = z.object({
  jobType: z.string().max(10).optional(),
  salary: z.string().max(10).optional(),
  experience: z.string().max(10).optional(),
  degree: z.string().max(10).optional(),
  industry: z.string().max(10).optional(),
  scale: z.string().max(10).optional(),
});

const createSchema = z.object({
  // 推荐模式不需要关键词，所以这里放宽为可空，由 createCrawlTask 按 mode 校验
  keyword: z.string().trim().max(50).default(''),
  mode: z.enum(['search', 'recommend']).default('search'),
  // 推荐模式可选：按某条求职期望推荐
  expectId: z.string().max(200).default(''),
  expectName: z.string().max(80).default(''),
  city: z.string().trim().min(1).max(20).default('深圳'),
  maxPages: z.coerce.number().int().min(1).max(10).default(5),
  filters: filtersSchema.default({}),
});

/** GET /api/crawl/expects —— 当前 BOSS 账号的求职期望列表（推荐页按它推荐）。 */
crawlRouter.get('/crawl/expects', async (_req, res) => {
  const client = await getBrowserClient();
  const session = await loadBossSession(client);
  res.json({ ok: true, data: await fetchExpectListApi(session) });
});

/** POST /api/crawl/open-url —— 用采集浏览器打开 BOSS 链接（带登录态）。 */
crawlRouter.post('/crawl/open-url', async (req, res) => {
  const parsed = z.object({ url: z.string().trim().min(5).max(500) }).safeParse(req.body ?? {});
  if (!parsed.success) throw badRequest('链接不合法', parsed.error.issues);

  const result = await openUrlInCrawlBrowser(parsed.data.url);
  res.json({ ok: true, data: result });
});

/** POST /api/crawl/tasks */
crawlRouter.post('/crawl/tasks', (req, res) => {  const parsed = createSchema.safeParse(req.body);
  if (!parsed.success) throw badRequest('参数不合法', parsed.error.issues);

  const db = getDb();
  const task = createCrawlTask(db, parsed.data);

  // 后台跑：浏览器启动 + 逐页抓取，可能要几分钟
  void runCrawlTask(db, task.id).catch((error: unknown) => {
    console.error('[crawl] 任务异常', error);
  });

  res.status(202).json({ ok: true, data: task });
});

/** GET /api/crawl/tasks */
crawlRouter.get('/crawl/tasks', (_req, res) => {
  res.json({ ok: true, data: listCrawlTasks(getDb()) });
});

/** POST /api/crawl/browser/close —— 兜底：关掉采集窗口（任务与日志保留）。 */
crawlRouter.post('/crawl/browser/close', async (_req, res) => {
  const db = getDb();
  // 先把在跑的任务停下来，避免浏览器没了任务还在后台假装跑
  db.prepare(
    "update crawl_tasks set status = 'paused', last_error = '手动关闭采集窗口，任务已暂停' where status = 'running'",
  ).run();

  killProfileChrome();
  resetClient();

  res.json({ ok: true, data: { closed: true } });
});

/** GET /api/crawl/session —— 登录状态（不启动浏览器）。 */
crawlRouter.get('/crawl/session', async (_req, res) => {
  res.json({ ok: true, data: await getLoginStatus() });
});

/** POST /api/crawl/session/open —— 打开登录窗口并导航到登录页。 */
crawlRouter.post('/crawl/session/open', async (_req, res) => {
  const status = await openLoginPage();
  res.json({ ok: true, data: status });
});

/** POST /api/crawl/session/verify —— 确认登录（读实时 cookie）。 */
crawlRouter.post('/crawl/session/verify', async (_req, res) => {
  res.json({ ok: true, data: await verifyLogin() });
});

/** POST /api/crawl/qr/start —— 页面内扫码登录：生成二维码。 */
crawlRouter.post('/crawl/qr/start', async (_req, res) => {
  res.json({ ok: true, data: await startQrLogin() });
});

/** GET /api/crawl/qr/poll —— 轮询扫码状态。 */
crawlRouter.get('/crawl/qr/poll', async (_req, res) => {
  res.json({ ok: true, data: await pollQrLogin() });
});

/** POST /api/crawl/session/logout —— 关浏览器并清空本地 profile。 */
crawlRouter.post('/crawl/session/logout', async (_req, res) => {
  res.json({ ok: true, data: await logoutCrawlSession() });
});

/** GET /api/crawl/tasks/:id */
crawlRouter.get('/crawl/tasks/:id', (req, res) => {
  const task = getCrawlTask(getDb(), req.params.id);
  if (!task) throw notFound(`任务 ${req.params.id} 不存在`);
  res.json({ ok: true, data: task });
});

/** POST /api/crawl/tasks/:id/pause */
crawlRouter.post('/crawl/tasks/:id/pause', (req, res) => {
  res.json({ ok: true, data: pauseCrawlTask(getDb(), req.params.id) });
});

/** POST /api/crawl/tasks/:id/resume */
crawlRouter.post('/crawl/tasks/:id/resume', (req, res) => {
  res.json({ ok: true, data: resumeCrawlTask(getDb(), req.params.id) });
});

/** GET /api/crawl/tasks/:id/logs?after=0 */
crawlRouter.get('/crawl/tasks/:id/logs', (req, res) => {
  const after = Number(req.query['after'] ?? 0);
  if (!Number.isFinite(after) || after < 0) throw badRequest('after 必须是非负数字');

  const task = getCrawlTask(getDb(), req.params.id);
  if (!task) throw notFound(`任务 ${req.params.id} 不存在`);

  res.json({ ok: true, data: { items: listCrawlLogs(getDb(), task.id, after) } });
});
