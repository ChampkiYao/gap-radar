/**
 * 夜间省钱任务：把贵的 LLM 操作挪到 DeepSeek 低谷时段批量跑。
 *
 * 三件事，各自可关：
 * 1. 匹配还没匹配过的岗位；
 * 2. 给还没有缺口报告的批次补报告（按求职方向过滤）；
 * 3. 给已投递、但还没有面试宝典的岗位生成宝典（有数量上限）。
 *
 * 默认关闭；开启后每天到点最多跑一次，结果写回配置供页面展示。
 */

import type { NightlySettings } from '@gap/shared';
import type { Db } from '../../db/client';
import { createAnalysis, runAnalysis } from '../analysis/runner';
import { generateInterviewGuide } from '../interview/guide';
import { generateGapForAnalysis } from '../gap/generate';
import { getActiveResume } from '../resume/store';
import { getProfileSettings } from '../settings/store';

const KEY = 'nightly';

const DEFAULTS: NightlySettings = {
  enabled: false,
  time: '00:40',
  catchUpUntil: '08:30',
  matchUnmatched: true,
  gapReports: true,
  interviewGuides: true,
  maxGuides: 5,
  lastRunAt: '',
  lastResult: '',
};

function readRaw(db: Db): Partial<NightlySettings> {
  const row = db.prepare('select value from app_settings where key = ?').get(KEY) as
    | { value: string }
    | undefined;
  if (!row) return {};

  try {
    const parsed: unknown = JSON.parse(row.value);
    return typeof parsed === 'object' && parsed !== null ? (parsed as Partial<NightlySettings>) : {};
  } catch {
    return {};
  }
}

export function getNightlySettings(db: Db): NightlySettings {
  const raw = readRaw(db);

  return {
    enabled: raw.enabled === true,
    time: /^\d{2}:\d{2}$/.test(raw.time ?? '') ? String(raw.time) : DEFAULTS.time,
    catchUpUntil: /^\d{2}:\d{2}$/.test(raw.catchUpUntil ?? '')
      ? String(raw.catchUpUntil)
      : DEFAULTS.catchUpUntil,
    matchUnmatched: raw.matchUnmatched !== false,
    gapReports: raw.gapReports !== false,
    interviewGuides: raw.interviewGuides !== false,
    maxGuides: Math.max(1, Math.min(Number(raw.maxGuides ?? DEFAULTS.maxGuides), 20)),
    lastRunAt: typeof raw.lastRunAt === 'string' ? raw.lastRunAt : '',
    lastResult: typeof raw.lastResult === 'string' ? raw.lastResult : '',
  };
}

export function saveNightlySettings(db: Db, patch: Partial<NightlySettings>): NightlySettings {
  const next = { ...getNightlySettings(db), ...patch };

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

/** 是否有匹配批次在跑（避免和手动匹配撞车）。 */
function analysisRunning(db: Db): boolean {
  const row = db
    .prepare("select 1 from analysis where status in ('pending','running') limit 1")
    .get();
  return row !== undefined;
}

/** 跑一轮夜间任务。返回一句话结果。 */
export async function runNightly(db: Db): Promise<string> {
  if (running) return '已有夜间任务在跑，跳过';

  running = true;
  const settings = getNightlySettings(db);
  const parts: string[] = [];

  try {
    // 1) 匹配还没匹配过的岗位
    if (settings.matchUnmatched) {
      const unmatched = db
        .prepare(
          `select count(*) as total from jobs j
           where j.archived_at = ''
             and not exists (select 1 from matches m where m.job_id = j.id)`,
        )
        .get() as { total: number };

      if (unmatched.total > 0 && !analysisRunning(db)) {
        const resume = getActiveResume(db);
        if (!resume) {
          parts.push('匹配跳过：没有启用的简历');
        } else {
          const created = createAnalysis(db, {
            resumeId: resume.id,
            jobIds: null,
            filter: {},
            onlyUnmatched: true,
            concurrency: 3,
          });
          await runAnalysis(db, created.analysisId, 3);
          parts.push(`匹配 ${created.jobCount} 个未匹配岗位`);
        }
      } else if (unmatched.total === 0) {
        parts.push('匹配：没有未匹配岗位');
      } else {
        parts.push('匹配跳过：已有批次在跑');
      }
    }

    // 2) 补缺口报告（只补完全没有报告的批次）
    if (settings.gapReports) {
      const batches = db
        .prepare(
          `select a.id from analysis a
           where a.status = 'done'
             and exists (select 1 from matches m where m.analysis_id = a.id)
             and not exists (select 1 from gap_reports g where g.analysis_id = a.id)
           limit 20`,
        )
        .all() as unknown as Array<{ id: string }>;

      const keyword = getProfileSettings(db).targetDirections;
      let done = 0;
      for (const batch of batches) {
        await generateGapForAnalysis(db, batch.id, keyword);
        done += 1;
      }
      parts.push(done > 0 ? `补缺口报告 ${done} 份` : '缺口报告：没有缺失');
    }

    // 3) 给已投递岗位补面试宝典
    if (settings.interviewGuides) {
      const resume = getActiveResume(db);
      if (!resume) {
        parts.push('面试宝典跳过：没有启用的简历');
      } else {
        const rows = db
          .prepare(
            `select a.job_id from applications a
             where a.status in ('applied','read','interview','offer')
               and not exists (
                 select 1 from interview_guides g
                 where g.job_id = a.job_id and g.resume_id = ?
               )
             order by a.updated_at desc
             limit ?`,
          )
          .all(resume.id, settings.maxGuides) as unknown as Array<{ job_id: number }>;

        let done = 0;
        for (const row of rows) {
          try {
            await generateInterviewGuide(db, row.job_id, resume.id);
            done += 1;
          } catch {
            // 单个失败不影响整轮
          }
        }
        parts.push(done > 0 ? `生成面试宝典 ${done} 份` : '面试宝典：没有待生成的');
      }
    }

    const summary = parts.join('；') || '没有需要执行的任务';
    saveNightlySettings(db, { lastRunAt: new Date().toISOString(), lastResult: summary });
    return summary;
  } catch (error) {
    const message = `失败：${error instanceof Error ? error.message : String(error)}`;
    saveNightlySettings(db, { lastRunAt: new Date().toISOString(), lastResult: message });
    return message;
  } finally {
    running = false;
  }
}

/** 每天到点跑一次（按本地日期去重）；休眠错过时只在窗口内补跑。 */
async function tick(db: Db): Promise<void> {
  const settings = getNightlySettings(db);
  if (!settings.enabled || running) return;

  if (settings.lastRunAt && localDay(new Date(settings.lastRunAt)) === localDay()) return;
  if (localTime() < settings.time) return;

  // 电脑休眠/关机导致错过：超过补跑截止时间就不跑了，避免按高峰价烧钱
  if (localTime() > settings.catchUpUntil) {
    saveNightlySettings(db, {
      lastRunAt: new Date().toISOString(),
      lastResult: `错过低谷窗口（电脑休眠/关机），今天不补跑（截止 ${settings.catchUpUntil}）`,
    });
    return;
  }

  await runNightly(db);
}

export function startNightlyScheduler(db: Db): void {
  const timer = setInterval(() => {
    void tick(db).catch((error: unknown) => {
      console.error('[nightly] 调度失败', error);
    });
  }, 60_000);

  timer.unref();
}
