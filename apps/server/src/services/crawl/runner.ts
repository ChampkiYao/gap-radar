/**
 * 采集任务：创建、执行、暂停、续爬、日志。
 *
 * 合规约束（写死在代码里，不靠自觉）：
 * - 每页之间 2-4 秒随机、每条详情 0.8-1.5 秒随机；
 * - 单任务页数上限取 `CRAWL_MAX_PAGES`（默认 10）与用户输入的最小值；
 * - 串行执行，不并发开多个页面；
 * - 遇到验证码 / 403 / code 37 立即置 `blocked` 并停止，不重试硬刚。
 */

import { randomUUID } from 'node:crypto';
import type { CrawlFilters, CrawlLog, CrawlStatus, CrawlTask } from '@gap/shared';
import {
  BOSS_DEGREES,
  BOSS_EXPERIENCES,
  BOSS_INDUSTRIES,
  BOSS_JOB_TYPES,
  BOSS_SALARIES,
  BOSS_SCALES,
} from '@gap/shared';
import type { Db } from '../../db/client';
import { env } from '../../env';
import { badRequest, conflict, notFound } from '../../lib/errors';
import { getBrowserContext } from './browser';
import { collectSearchPage, CrawlBlockedError, fetchJobDetail, hasAuthCookie, LOGIN_URL } from './boss';
import { saveBossJob } from './saver';

interface CrawlTaskRow {
  id: string;
  keyword: string;
  city: string;
  max_pages: number;
  pages_done: number;
  status: string;
  fetched: number;
  inserted: number;
  failed: number;
  cursor_json: string;
  last_error: string;
  filters_json: string;
  created_at: string;
  updated_at: string;
}

const VALID_STATUS: readonly CrawlStatus[] = [
  'idle',
  'waiting_login',
  'running',
  'paused',
  'done',
  'failed',
  'blocked',
];

function toStatus(value: string): CrawlStatus {
  return VALID_STATUS.find((status) => status === value) ?? 'idle';
}

function mapTask(row: CrawlTaskRow): CrawlTask {
  return {
    id: row.id,
    keyword: row.keyword,
    city: row.city,
    maxPages: row.max_pages,
    pagesDone: row.pages_done,
    status: toStatus(row.status),
    fetched: row.fetched,
    inserted: row.inserted,
    failed: row.failed,
    lastError: row.last_error,
    createdAt: row.created_at,
    updatedAt: row.updated_at,
    filters: parseFilters(row.filters_json),
  };
}

/** filters 列解析：坏数据按「不限」处理。 */
function parseFilters(raw: string): CrawlFilters {
  try {
    const parsed: unknown = JSON.parse(raw);
    if (typeof parsed !== 'object' || parsed === null) return {};
    const source = parsed as Record<string, unknown>;
    const filters: CrawlFilters = {};
    const keys: Array<keyof CrawlFilters> = [
      'jobType',
      'salary',
      'experience',
      'degree',
      'industry',
      'scale',
    ];
    for (const key of keys) {
      const value = source[key];
      if (typeof value === 'string' && value.length > 0) filters[key] = value;
    }
    return filters;
  } catch {
    return {};
  }
}

/** 创建任务（不自动开跑，由调用方决定）。 */
export function createCrawlTask(
  db: Db,
  input: { keyword: string; city: string; maxPages: number; filters?: CrawlFilters },
): CrawlTask {
  const keyword = input.keyword.trim();
  if (keyword.length === 0) throw badRequest('关键词不能为空');

  const running = db
    .prepare("select id from crawl_tasks where status = 'running' limit 1")
    .get() as { id: string } | undefined;
  if (running) throw conflict(`已有采集任务在跑（${running.id}），先暂停或等它结束`);

  const maxPages = Math.max(1, Math.min(input.maxPages, env.CRAWL_MAX_PAGES));
  const id = `cw_${randomUUID().replace(/-/g, '').slice(0, 10)}`;
  const now = new Date().toISOString();
  const filters = input.filters ?? {};

  db.prepare(
    `insert into crawl_tasks (
       id, keyword, city, max_pages, pages_done, status, fetched, inserted, failed,
       cursor_json, last_error, filters_json, created_at, updated_at
     ) values (?, ?, ?, ?, 0, 'idle', 0, 0, 0, '{}', '', ?, ?, ?)`,
  ).run(id, keyword, input.city, maxPages, JSON.stringify(filters), now, now);

  addLog(
    db,
    id,
    'info',
    `任务已创建：关键词「${keyword}」/ ${input.city} / 最多 ${maxPages} 页 / 条件：${describeFilters(filters)}`,
  );

  const created = getCrawlTask(db, id);
  if (!created) throw badRequest('任务创建失败');
  return created;
}

/** 取单个任务。 */
export function getCrawlTask(db: Db, id: string): CrawlTask | null {
  const row = db.prepare('select * from crawl_tasks where id = ?').get(id) as unknown as
    | CrawlTaskRow
    | undefined;
  return row ? mapTask(row) : null;
}

/** 最近 20 个任务。 */
export function listCrawlTasks(db: Db): CrawlTask[] {
  const rows = db
    .prepare('select * from crawl_tasks order by created_at desc limit 20')
    .all() as unknown as CrawlTaskRow[];
  return rows.map(mapTask);
}

/** 暂停：只改状态，当前请求允许跑完。 */
export function pauseCrawlTask(db: Db, id: string): CrawlTask {
  const task = getCrawlTask(db, id);
  if (!task) throw notFound(`任务 ${id} 不存在`);
  if (task.status !== 'running') throw conflict(`任务当前状态是 ${task.status}，不能暂停`);

  setStatus(db, id, 'paused');
  addLog(db, id, 'warn', '已暂停：进行中的请求会跑完，点「续爬」从下一页继续');
  const updated = getCrawlTask(db, id);
  if (!updated) throw notFound(`任务 ${id} 不存在`);
  return updated;
}

/** 续爬：从 pages_done 的下一页继续。 */
export function resumeCrawlTask(db: Db, id: string): CrawlTask {
  const task = getCrawlTask(db, id);
  if (!task) throw notFound(`任务 ${id} 不存在`);
  if (task.status !== 'paused' && task.status !== 'blocked' && task.status !== 'waiting_login') {
    throw conflict(`任务当前状态是 ${task.status}，不能续爬`);
  }

  setStatus(db, id, 'running');
  addLog(db, id, 'info', `续爬：从第 ${task.pagesDone + 1} 页开始`);
  void runCrawlTask(db, id).catch((error: unknown) => {
    console.error('[crawl] 续爬失败', error);
  });

  const updated = getCrawlTask(db, id);
  if (!updated) throw notFound(`任务 ${id} 不存在`);
  return updated;
}

/** 日志（可按 id 增量拉取）。 */
export function listCrawlLogs(db: Db, taskId: string, afterId: number): CrawlLog[] {
  const rows = db
    .prepare('select id, level, message, at from crawl_logs where task_id = ? and id > ? order by id limit 200')
    .all(taskId, afterId) as unknown as Array<{ id: number; level: string; message: string; at: string }>;

  return rows.map((row) => ({
    id: row.id,
    level: row.level === 'error' ? 'error' : row.level === 'warn' ? 'warn' : 'info',
    message: row.message,
    at: row.at,
  }));
}

/** 跑任务主循环。 */
export async function runCrawlTask(db: Db, taskId: string): Promise<void> {
  const task = getCrawlTask(db, taskId);
  if (!task) return;

  addLog(db, taskId, 'info', '启动浏览器（首次会弹出登录窗口）…');

  const context = await getBrowserContext();
  // 复用已有页面：每跑一次多开一个窗口，用户会以为在「闪烁」
  const page = context.pages()[0] ?? (await context.newPage());

  // 登录优先：没登录就停在登录页等人扫码，绝不在登录页上打搜索接口
  const cookies = await context.cookies('https://www.zhipin.com');
  if (!hasAuthCookie(cookies)) {
    setStatus(db, taskId, 'waiting_login');
    addLog(db, taskId, 'info', '等待登录：请在弹出的窗口扫码或短信登录（最长 5 分钟）');

    await page
      .goto(LOGIN_URL, { waitUntil: 'domcontentloaded', timeout: 45_000 })
      .catch(() => undefined);

    const loggedIn = await waitForLogin(db, taskId, context);
    if (!loggedIn) {
      throw new CrawlBlockedError('等待登录超时或任务已暂停；点「续爬」会再次等待登录');
    }
    addLog(db, taskId, 'info', '检测到登录态，开始采集');
  }

  setStatus(db, taskId, 'running');

  let fetched = task.fetched;
  let inserted = task.inserted;
  let failed = task.failed;
  let pagesDone = task.pagesDone;
  // 被风控/未登录时保留窗口，让用户在里面完成登录/验证后再点「续爬」
  let keepPageOpen = false;

  const progress = db.prepare(
    `update crawl_tasks set fetched = ?, inserted = ?, failed = ?, pages_done = ?, cursor_json = ?, updated_at = ?
     where id = ?`,
  );

  try {
    for (let pageNo = pagesDone + 1; pageNo <= task.maxPages; pageNo += 1) {
      if (!isRunning(db, taskId)) {
        addLog(db, taskId, 'warn', '已停止（状态不是 running）');
        return;
      }

      addLog(db, taskId, 'info', `第 ${pageNo} 页：打开搜索页并等待接口…`);
      const jobs = await collectSearchPage(page, task.keyword, task.city, pageNo, task.filters);

      if (jobs.length === 0) {
        addLog(db, taskId, 'warn', `第 ${pageNo} 页没有职位，可能已到末页或需要登录`);
        pagesDone = pageNo;
        progress.run(fetched, inserted, failed, pagesDone, JSON.stringify({ page: pageNo }), new Date().toISOString(), taskId);
        break;
      }

      addLog(db, taskId, 'info', `第 ${pageNo} 页拿到 ${jobs.length} 个岗位，开始补 JD…`);

      for (const job of jobs) {
        if (!isRunning(db, taskId)) {
          addLog(db, taskId, 'warn', '已停止（状态不是 running）');
          return;
        }

        await sleep(randomBetween(env.CRAWL_DETAIL_DELAY_MIN_MS, env.CRAWL_DETAIL_DELAY_MAX_MS));

        try {
          const jd = await fetchJobDetail(page, job);
          const result = saveBossJob(db, job, jd);
          fetched += 1;
          if (result === 'inserted') inserted += 1;
        } catch (error) {
          failed += 1;
          addLog(
            db,
            taskId,
            'error',
            `「${job.title}」抓取失败：${error instanceof Error ? error.message : String(error)}`,
          );
        }

        progress.run(fetched, inserted, failed, pagesDone, JSON.stringify({ page: pageNo }), new Date().toISOString(), taskId);
      }

      pagesDone = pageNo;
      progress.run(fetched, inserted, failed, pagesDone, JSON.stringify({ page: pageNo }), new Date().toISOString(), taskId);
      addLog(db, taskId, 'info', `第 ${pageNo} 页完成（累计 ${inserted} 新增 / ${fetched} 抓取）`);

      if (pageNo < task.maxPages) {
        await sleep(randomBetween(env.CRAWL_PAGE_DELAY_MIN_MS, env.CRAWL_PAGE_DELAY_MAX_MS));
      }
    }

    setStatus(db, taskId, 'done');
    addLog(db, taskId, 'info', `任务完成：${fetched} 条抓取，${inserted} 条新增，${failed} 条失败`);
  } catch (error) {
    if (error instanceof CrawlBlockedError) {
      keepPageOpen = true;
      setStatus(db, taskId, 'blocked', error.message);
      addLog(db, taskId, 'error', `已停止：${error.message}`);
    } else {
      const message = error instanceof Error ? error.message : String(error);
      setStatus(db, taskId, 'failed', message);
      addLog(db, taskId, 'error', `任务失败：${message}`);
    }
  } finally {
    if (!keepPageOpen) {
      await page.close().catch(() => undefined);
    }
  }
}

/** 服务重启后，把上次没跑完的采集任务标成 paused（浏览器已随进程退出）。 */
export function markInterruptedCrawlTasks(db: Db): void {
  db.prepare(
    "update crawl_tasks set status = 'paused', last_error = '服务重启，任务已暂停，点「续爬」继续' where status in ('running','waiting_login')",
  ).run();
}

/** 状态查询 + 更新的小工具。 */
function isRunning(db: Db, taskId: string): boolean {
  const row = db.prepare('select status from crawl_tasks where id = ?').get(taskId) as
    | { status: string }
    | undefined;
  return row?.status === 'running';
}

/**
 * 等用户登录：每 2 秒查一次 cookie，30 秒打一条剩余时间日志。
 *
 * 用 cookie 判断而不是「找页面上某个元素」：登录页结构会变，cookie 名更稳定。
 */
async function waitForLogin(
  db: Db,
  taskId: string,
  context: Awaited<ReturnType<typeof getBrowserContext>>,
  timeoutMs: number = env.CRAWL_LOGIN_TIMEOUT_MS,
): Promise<boolean> {
  const startedAt = Date.now();
  let lastNotice = startedAt;

  while (Date.now() - startedAt < timeoutMs) {
    const row = db.prepare('select status from crawl_tasks where id = ?').get(taskId) as
      | { status: string }
      | undefined;

    // 等待期间允许被暂停，暂停后不再轮询
    if (row?.status !== 'waiting_login') return false;

    const cookies = await context.cookies('https://www.zhipin.com').catch(() => []);
    if (hasAuthCookie(cookies)) return true;

    if (Date.now() - lastNotice >= 30_000) {
      const left = Math.max(0, Math.round((timeoutMs - (Date.now() - startedAt)) / 1000));
      addLog(db, taskId, 'info', `仍在等待登录…剩余 ${left} 秒（窗口里扫码即可）`);
      lastNotice = Date.now();
    }

    await sleep(2000);
  }

  return false;
}

function setStatus(db: Db, taskId: string, status: CrawlStatus, error?: string): void {
  db.prepare('update crawl_tasks set status = ?, last_error = coalesce(?, last_error), updated_at = ? where id = ?').run(
    status,
    error ?? null,
    new Date().toISOString(),
    taskId,
  );
}

function addLog(db: Db, taskId: string, level: 'info' | 'warn' | 'error', message: string): void {
  db.prepare('insert into crawl_logs (task_id, level, message, at) values (?, ?, ?, ?)').run(
    taskId,
    level,
    message,
    new Date().toISOString(),
  );
}

function randomBetween(min: number, max: number): number {
  const low = Math.max(min, 100);
  const high = Math.max(max, low);
  return Math.round(low + Math.random() * (high - low));
}

/** 把条件编码翻译成人话，写进日志与界面。 */
function describeFilters(filters: CrawlFilters): string {
  const parts: string[] = [];
  const add = (label: string, value: string | undefined, table: ReadonlyArray<{ value: string; label: string }>) => {
    if (!value) return;
    const hit = table.find((item) => item.value === value);
    parts.push(`${label} ${hit?.label ?? value}`);
  };

  add('求职', filters.jobType, BOSS_JOB_TYPES);
  add('薪资', filters.salary, BOSS_SALARIES);
  add('经验', filters.experience, BOSS_EXPERIENCES);
  add('学历', filters.degree, BOSS_DEGREES);
  add('行业', filters.industry, BOSS_INDUSTRIES);
  add('规模', filters.scale, BOSS_SCALES);

  return parts.length > 0 ? parts.join(' / ') : '不限';
}

function sleep(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}
