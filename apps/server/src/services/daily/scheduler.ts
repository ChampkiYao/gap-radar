/**
 * 每日自动采集 + 匹配 + 简报。
 *
 * 安全默认：**关闭**。用户在设置页手动打开、并配置关键词/城市/时间后才生效。
 * 到点只跑一次（按日期去重），服务重启也会保留最近一次运行结果。
 */

import type { DailyBrief, DailySettings } from '@gap/shared';
import type { Db } from '../../db/client';
import { env } from '../../env';
import { createAnalysis, runAnalysis } from '../analysis/runner';
import { getLoginStatus } from '../crawl/session';
import { createCrawlTask, getCrawlTask, runCrawlTask } from '../crawl/runner';
import { getActiveResume } from '../resume/store';

const KEY = 'daily';

const DEFAULTS: DailySettings = {
  enabled: false,
  time: '09:00',
  keyword: '前端',
  city: '深圳',
  maxPages: 2,
  match: true,
  lastRunAt: '',
  lastResult: '',
};

function readRaw(db: Db): Partial<DailySettings> {
  const row = db.prepare('select value from app_settings where key = ?').get(KEY) as
    | { value: string }
    | undefined;
  if (!row) return {};

  try {
    const parsed: unknown = JSON.parse(row.value);
    return typeof parsed === 'object' && parsed !== null ? (parsed as Partial<DailySettings>) : {};
  } catch {
    return {};
  }
}

/** 读取配置（缺失字段用默认值补）。 */
export function getDailySettings(db: Db): DailySettings {
  const raw = readRaw(db);

  return {
    enabled: raw.enabled === true,
    time: /^\d{2}:\d{2}$/.test(raw.time ?? '') ? String(raw.time) : DEFAULTS.time,
    keyword: typeof raw.keyword === 'string' && raw.keyword.trim() ? raw.keyword.trim() : DEFAULTS.keyword,
    city: typeof raw.city === 'string' && raw.city.trim() ? raw.city.trim() : DEFAULTS.city,
    maxPages: Math.max(1, Math.min(Number(raw.maxPages ?? DEFAULTS.maxPages), env.CRAWL_MAX_PAGES)),
    match: raw.match !== false,
    lastRunAt: typeof raw.lastRunAt === 'string' ? raw.lastRunAt : '',
    lastResult: typeof raw.lastResult === 'string' ? raw.lastResult : '',
  };
}

/** 保存配置（只覆盖传入字段）。 */
export function saveDailySettings(db: Db, patch: Partial<DailySettings>): DailySettings {
  const next = { ...getDailySettings(db), ...patch };

  db.prepare(
    `insert into app_settings (key, value, updated_at) values (?, ?, ?)
     on conflict (key) do update set value = excluded.value, updated_at = excluded.updated_at`,
  ).run(KEY, JSON.stringify(next), new Date().toISOString());

  return next;
}

function localDay(now = new Date()): string {
  const offset = now.getTimezoneOffset() * 60_000;
  return new Date(now.getTime() - offset).toISOString().slice(0, 10);
}

function localTime(now = new Date()): string {
  const offset = now.getTimezoneOffset() * 60_000;
  return new Date(now.getTime() - offset).toISOString().slice(11, 16);
}

let running = false;

/** 跑一次「采集 → 匹配」，并把结果写回配置。 */
export async function runDailyNow(db: Db): Promise<string> {
  if (running) return '已有每日任务在跑，跳过';

  running = true;
  const settings = getDailySettings(db);

  try {
    const login = await getLoginStatus();
    if (!login.loggedIn) {
      throw new Error('未登录 BOSS，跳过今日自动采集');
    }

    // 支持多关键词：前端 / AI Agent / 大模型——采集面宽一点，匹配再按方向收窄
    const keywords = settings.keyword
      .split(/[/、,，]/)
      .map((item) => item.trim())
      .filter((item) => item.length > 0);

    let fetched = 0;
    let inserted = 0;
    const failedKeywords: string[] = [];

    for (const keyword of keywords) {
      try {
        const task = createCrawlTask(db, {
          keyword,
          city: settings.city,
          maxPages: settings.maxPages,
        });

        await runCrawlTask(db, task.id);

        const finished = getCrawlTask(db, task.id);
        fetched += finished?.fetched ?? 0;
        inserted += finished?.inserted ?? 0;
      } catch (error) {
        failedKeywords.push(`${keyword}（${error instanceof Error ? error.message : '失败'}）`);
      }
    }

    let summary = `采集 ${fetched} 条（${keywords.length} 个关键词），新增 ${inserted} 条`;
    if (failedKeywords.length > 0) summary += `；失败：${failedKeywords.join('、')}`;

    if (settings.match) {
      const resume = getActiveResume(db);
      if (resume) {
        const created = createAnalysis(db, {
          resumeId: resume.id,
          jobIds: null,
          filter: {},
          onlyUnmatched: true,
          concurrency: 2,
        });
        await runAnalysis(db, created.analysisId, 2);
        summary += `；匹配 ${created.jobCount} 个岗位`;
      }
    }

    saveDailySettings(db, {
      lastRunAt: new Date().toISOString(),
      lastResult: summary,
    });

    return summary;
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error);
    saveDailySettings(db, {
      lastRunAt: new Date().toISOString(),
      lastResult: `失败：${message}`,
    });
    return message;
  } finally {
    running = false;
  }
}

/** 到点触发：只按日期去重，一天最多一次。 */
async function tick(db: Db): Promise<void> {
  const settings = getDailySettings(db);
  if (!settings.enabled || running) return;

  // 一天最多跑一次：按本地日期判断
  if (settings.lastRunAt && localDay(new Date(settings.lastRunAt)) === localDay()) return;
  if (localTime() < settings.time) return;

  await runDailyNow(db);
}

/** 启动调度器：每分钟检查一次。 */
export function startDailyScheduler(db: Db): void {
  const timer = setInterval(() => {
    void tick(db).catch((error: unknown) => {
      console.error('[daily] 调度失败', error);
    });
  }, 60_000);

  timer.unref();
}

/** 今日简报。 */
export function getDailyBrief(db: Db): DailyBrief {
  const settings = getDailySettings(db);
  // 本地今天 00:00 对应的 UTC 时间，用来和 fetched_at（UTC ISO）比较
  const todayStart = new Date(`${localDay()}T00:00:00`).toISOString();

  const rows = db
    .prepare(
      `select j.id, j.title, j.company, j.salary_text,
              (select max(m.score) from matches m where m.job_id = j.id) as score
       from jobs j
       where j.archived_at = '' and j.fetched_at >= ?
       order by (score is null) asc, score desc, j.fetched_at desc
       limit 20`,
    )
    .all(todayStart) as unknown as Array<{
    id: number;
    title: string;
    company: string;
    salary_text: string;
    score: number | null;
  }>;

  const jobs = rows.map((row) => ({
    id: row.id,
    title: row.title,
    company: row.company,
    salaryText: row.salary_text,
    score: row.score,
  }));

  const due = db
    .prepare(
      `select a.job_id, a.follow_up_at, j.title, j.company
       from applications a join jobs j on j.id = a.job_id
       where a.follow_up_at <> '' and a.follow_up_at <= ?
         and a.status in ('applied','read','interview')
       limit 10`,
    )
    .all(localDay()) as unknown as Array<{
    job_id: number;
    follow_up_at: string;
    title: string;
    company: string;
  }>;

  return {
    newCount: rows.length,
    highScoreCount: jobs.filter((job) => (job.score ?? 0) >= 80).length,
    jobs,
    dueFollowUps: due.map((row) => ({
      jobId: row.job_id,
      title: row.title,
      company: row.company,
      followUpAt: row.follow_up_at,
    })),
    lastRunAt: settings.lastRunAt,
    lastResult: settings.lastResult,
  };
}
