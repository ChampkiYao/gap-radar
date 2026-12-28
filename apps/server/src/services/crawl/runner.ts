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
import type { CrawlFilters, CrawlLog, CrawlMode, CrawlStatus, CrawlTask } from '@gap/shared';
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
import { getBrowserClient } from './cdp-client';
import { CrawlBlockedError } from './boss';
import { fetchJobDetailApi, fetchRecommendPageApi, fetchSearchPageApi, loadBossSession } from './api';
import { getLoginStatus } from './session';
import { saveBossJob } from './saver';

interface CrawlTaskRow {
  id: string;
  keyword: string;
  mode: string;
  expect_id: string;
  expect_name: string;
  city: string;
  max_pages: number;
  pages_done: number;
  current_page: number;
  current_index: number;
  current_total: number;
  status: string;
  fetched: number;
  inserted: number;
  updated: number;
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
    mode: row.mode === 'recommend' ? 'recommend' : 'search',
    expectId: row.expect_id ?? '',
    expectName: row.expect_name ?? '',
    city: row.city,
    maxPages: row.max_pages,
    pagesDone: row.pages_done,
    currentPage: row.current_page,
    currentIndex: row.current_index,
    currentTotal: row.current_total,
    status: toStatus(row.status),
    fetched: row.fetched,
    inserted: row.inserted,
    updated: row.updated,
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
  input: {
    keyword: string;
    city: string;
    maxPages: number;
    filters?: CrawlFilters;
    mode?: CrawlMode;
    expectId?: string;
    expectName?: string;
  },
): CrawlTask {
  const mode: CrawlMode = input.mode === 'recommend' ? 'recommend' : 'search';
  // 推荐页按求职期望推荐，没有关键词；搜索必须有词
  const keyword = mode === 'recommend' ? '' : input.keyword.trim();
  if (mode === 'search' && keyword.length === 0) throw badRequest('关键词不能为空');
  // 只有推荐模式才用得到期望 id
  const expectId = mode === 'recommend' ? (input.expectId ?? '').trim() : '';
  const expectName = mode === 'recommend' ? (input.expectName ?? '').trim().slice(0, 80) : '';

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
       id, keyword, mode, expect_id, expect_name, city, max_pages, pages_done, status,
       fetched, inserted, updated, failed, cursor_json, last_error, filters_json, created_at, updated_at
     ) values (?, ?, ?, ?, ?, ?, ?, 0, 'idle', 0, 0, 0, 0, '{}', '', ?, ?, ?)`,
  ).run(id, keyword, mode, expectId, expectName, input.city, maxPages, JSON.stringify(filters), now, now);

  const target =
    mode === 'recommend'
      ? `推荐页${expectName ? `（期望：${expectName}）` : '（默认推荐）'}`
      : `关键词「${keyword}」`;
  addLog(
    db,
    id,
    'info',
    `任务已创建：${target} / ${input.city} / 最多 ${maxPages} 页 / 条件：${describeFilters(filters)}`,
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
  if (
    task.status !== 'paused' &&
    task.status !== 'blocked' &&
    task.status !== 'waiting_login' &&
    task.status !== 'idle'
  ) {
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

  // 登录是独立动作：没登录就直接停，不要开浏览器去撞验证
  let login: Awaited<ReturnType<typeof getLoginStatus>>;
  try {
    login = await getLoginStatus();
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error);
    setStatus(db, taskId, 'failed', message);
    addLog(db, taskId, 'error', `检查登录状态失败：${message}`);
    return;
  }

  if (!login.loggedIn) {
    setStatus(db, taskId, 'blocked', '未登录：请先完成扫码登录');
    addLog(db, taskId, 'error', '未登录：请先在「采集」页打开登录窗口完成扫码，再点「我已完成登录」');
    return;
  }

  addLog(db, taskId, 'info', '连接采集浏览器（裸 CDP）…');
  setStatus(db, taskId, 'running');

  let bossSession: Awaited<ReturnType<typeof loadBossSession>> | null = null;
  try {
    const client = await getBrowserClient();
    bossSession = await loadBossSession(client);
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error);
    setStatus(db, taskId, 'failed', message);
    addLog(db, taskId, 'error', `启动采集失败：${message}`);
    return;
  }

  let fetched = task.fetched;
  let inserted = task.inserted;
  let updated = task.updated;
  let failed = task.failed;
  let pagesDone = task.pagesDone;
  const progress = db.prepare(
    `update crawl_tasks set
       fetched = ?, inserted = ?, updated = ?, failed = ?, pages_done = ?,
       current_page = ?, current_index = ?, current_total = ?,
       cursor_json = ?, updated_at = ?
     where id = ?`,
  );

  /** 落一次进度：页号 + 页内第几条 / 本页总数。 */
  const saveProgress = (page: number, index: number, total: number): void => {
    progress.run(
      fetched,
      inserted,
      updated,
      failed,
      pagesDone,
      page,
      index,
      total,
      JSON.stringify({ page }),
      new Date().toISOString(),
      taskId,
    );
  };

  try {
    for (let pageNo = pagesDone + 1; pageNo <= task.maxPages; pageNo += 1) {
      if (!isRunning(db, taskId)) {
        addLog(db, taskId, 'warn', '已停止（状态不是 running）');
        return;
      }

      // 每页开始前复核登录：中途被顶掉时立刻停，不假装抓到「0 个岗位 = 完成」
      const live = await getLoginStatus();
      if (!live.loggedIn) {
        setStatus(db, taskId, 'blocked', '登录状态已失效：抓取过程中被顶掉，请重新扫码登录后「续爬」');
        addLog(db, taskId, 'error', '登录状态已失效：BOSS 同账号单会话，可能在别处登录把这里顶掉了');
        return;
      }

      addLog(db, taskId, 'info', `第 ${pageNo} 页：调${task.mode === 'recommend' ? '推荐' : '搜索'}接口拿职位列表…`);
      const jobs =
        task.mode === 'recommend'
          ? await fetchRecommendPageApi(bossSession, {
              city: task.city,
              page: pageNo,
              filters: task.filters,
              expectId: task.expectId,
            })
          : await fetchSearchPageApi(bossSession, {
              keyword: task.keyword,
              city: task.city,
              page: pageNo,
              filters: task.filters,
            });

      saveProgress(pageNo, 0, jobs.length);

      if (jobs.length === 0) {
        if (fetched === 0) {
          setStatus(
            db,
            taskId,
            'blocked',
            '没有抓到任何岗位：登录可能已失效（cookie 还在但会话被顶掉），或筛选条件过窄。请重新扫码后「续爬」',
          );
          addLog(db, taskId, 'error', `第 ${pageNo} 页返回 0 条；本次累计 0 条，已按登录失效处理`);
          return;
        }

        addLog(db, taskId, 'warn', `第 ${pageNo} 页没有职位，可能已到末页`);
        pagesDone = pageNo;
        saveProgress(pageNo, 0, 0);
        break;
      }

      addLog(db, taskId, 'info', `第 ${pageNo} 页拿到 ${jobs.length} 个岗位，开始补 JD…`);

      for (let index = 0; index < jobs.length; index += 1) {
        const job = jobs[index];
        if (!job) continue;

        if (!isRunning(db, taskId)) {
          addLog(db, taskId, 'warn', '已停止（状态不是 running）');
          return;
        }

        await sleep(randomBetween(env.CRAWL_DETAIL_DELAY_MIN_MS, env.CRAWL_DETAIL_DELAY_MAX_MS));

        try {
          let jd = '';
          try {
            jd = await fetchJobDetailApi(bossSession, job);
          } catch {
            // 详情偶发失败，隔一秒重试一次
            await sleep(1000);
            jd = await fetchJobDetailApi(bossSession, job);
          }

          const result = saveBossJob(db, job, jd);
          fetched += 1;
          if (result === 'inserted') inserted += 1;
          else updated += 1;
        } catch (error) {
          failed += 1;
          const message = error instanceof Error ? error.message : String(error);
          addLog(db, taskId, 'error', `「${job.title}」抓取失败：${message}`);

          // 一条都没抓到时，连续失败大概率是登录失效：不要跑完再报「完成」
          if (fetched === 0 && failed >= 5) {
            throw new CrawlBlockedError('连续 5 个岗位抓取失败：登录可能已失效，请重新扫码后「续爬」');
          }
        }

        saveProgress(pageNo, index + 1, jobs.length);
      }

      pagesDone = pageNo;
      saveProgress(pageNo, jobs.length, jobs.length);
      addLog(db, taskId, 'info', `第 ${pageNo} 页完成（累计 ${inserted} 新增 / ${updated} 更新 / ${fetched} 抓取）`);

      if (pageNo < task.maxPages) {
        await sleep(randomBetween(env.CRAWL_PAGE_DELAY_MIN_MS, env.CRAWL_PAGE_DELAY_MAX_MS));
      }
    }

    if (fetched === 0) {
      setStatus(
        db,
        taskId,
        'blocked',
        '任务结束但没有抓到任何岗位：登录可能已失效，请重新扫码后「续爬」',
      );
      addLog(db, taskId, 'error', '任务结束但抓取数为 0，已按登录失效/风控处理，不标记完成');
      return;
    }

    setStatus(db, taskId, 'done');
    addLog(
      db,
      taskId,
      'info',
      `任务完成：${fetched} 条抓取，${inserted} 条新增，${updated} 条已存在（更新），${failed} 条失败`,
    );
    if (inserted === 0 && updated > 0) {
      addLog(
        db,
        taskId,
        'info',
        '没有新岗位：抓到的都已在库里（同一关键词/城市反复采到同一批）。可以换关键词、放宽页数或换城市再试',
      );
    }
  } catch (error) {
    if (error instanceof CrawlBlockedError) {
      setStatus(db, taskId, 'blocked', error.message);
      addLog(db, taskId, 'error', `已停止：${error.message}`);
    } else {
      const message = error instanceof Error ? error.message : String(error);
      // 登录/风控类错误都按「需人工」处理，允许重新扫码后续爬
      const needHuman = /登录|401|403|安全校验|code 37|风控/.test(message);
      setStatus(db, taskId, needHuman ? 'blocked' : 'failed', message);
      addLog(db, taskId, 'error', `任务失败：${message}`);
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
