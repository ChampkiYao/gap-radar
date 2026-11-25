/**
 * @gap/server 启动入口。
 *
 * 顺序很重要：先校验 .env（env.ts 导入即校验）→ 建库 → 挂路由 → 起服务。
 * 生产模式下同一个进程还托管 `apps/web/dist`，所以本地只要开 8788 一个端口。
 */

import express from 'express';
import type { NextFunction, Request, Response } from 'express';
import { existsSync } from 'node:fs';
import { join } from 'node:path';
import { ApiError } from './lib/errors';
import { closeDb, getDb } from './db/client';
import { markInterruptedAnalyses } from './services/analysis/runner';
import { markInterruptedCrawlTasks } from './services/crawl/runner';
import { startDailyScheduler } from './services/daily/scheduler';
import { startNightlyScheduler } from './services/nightly/scheduler';
import { env, hasLlmKey, REPO_ROOT } from './env';
import { apiRouter } from './routes';

const app = express();
app.disable('x-powered-by');

// 导入接口一次可能塞几千条岗位，10MB 足够，再大就是用法有问题。
app.use(express.json({ limit: '10mb' }));

app.use('/api', apiRouter);

/**
 * 托管前端构建产物（`pnpm build` 之后才有）。
 * 没 build 时接口照常可用，页面走 Vite dev server（5174）。
 */
const webDist = join(REPO_ROOT, 'apps/web/dist');
if (existsSync(webDist)) {
  app.use(express.static(webDist));
  // SPA 兜底：非 /api 的 GET 全回 index.html，交给 vue-router。
  app.use((req: Request, res: Response, next: NextFunction) => {
    if (req.method !== 'GET' || req.path.startsWith('/api')) {
      next();
      return;
    }
    res.sendFile(join(webDist, 'index.html'));
  });
}

// 未命中的接口：统一 JSON，不回 HTML（前端 fetch 解析才不会炸）。
app.use((req: Request, res: Response) => {
  res.status(404).json({
    ok: false,
    error: { code: 'not_found', message: `接口不存在：${req.method} ${req.path}` },
  });
});

/** 兜底错误处理：ApiError 按状态码回，其余一律 500 且不泄漏堆栈。 */
app.use((err: unknown, _req: Request, res: Response, _next: NextFunction) => {
  if (err instanceof ApiError) {
    res.status(err.status).json({
      ok: false,
      error: { code: err.code, message: err.message, details: err.details },
    });
    return;
  }

  console.error('[unhandled]', err);
  res.status(500).json({
    ok: false,
    error: { code: 'internal', message: '服务内部错误，详情见终端日志' },
  });
});

// 启动前先把库建好：表结构坏了要在这里炸，而不是等第一个请求。
const db = getDb();
// 上次退出时还在跑的批次，重启后标为 paused，避免前端一直转圈。
markInterruptedAnalyses(db);
// 采集任务的浏览器已随进程退出，同样标成 paused，等用户点「续爬」。
markInterruptedCrawlTasks(db);
// 每日自动采集：默认关闭，只有设置页打开后才生效
startDailyScheduler(db);
// 夜间省钱任务：低谷时段批量匹配 / 补报告 / 生成面试宝典，默认关闭
startNightlyScheduler(db);

const server = app.listen(env.PORT, '127.0.0.1', () => {
  console.log(`[gap-radar] API   http://127.0.0.1:${env.PORT}/api/health`);
  console.log(`[gap-radar] 数据  ${env.DB_PATH}`);
  console.log(
    `[gap-radar] LLM   ${env.LLM_MODEL} @ ${env.LLM_BASE_URL} ${hasLlmKey ? '(key 已配置)' : '(未配置 key，匹配接口会提示)'}`,
  );
  if (existsSync(webDist)) {
    console.log(`[gap-radar] 页面  http://127.0.0.1:${env.PORT}/`);
  } else {
    console.log('[gap-radar] 页面  未找到 apps/web/dist，开发时请另开 pnpm dev:web（5174）');
  }
});

/** 关窗口/杀进程时把 WAL 落盘，避免留下 -wal 文件。 */
function shutdown(signal: string): void {
  console.log(`\n[gap-radar] 收到 ${signal}，正在关闭…`);
  server.close(() => {
    closeDb();
    process.exit(0);
  });
}

process.on('SIGINT', () => shutdown('SIGINT'));
process.on('SIGTERM', () => shutdown('SIGTERM'));
