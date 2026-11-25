/**
 * 匹配批次：创建、执行、进度落库、取消。
 *
 * 并发用 p-limit 限制在 3 以内——不是性能考虑，是别把上游打限流。
 * 进度每完成一个岗位就写库：刷新页面、换台机器都能看到真实进度。
 */

import { randomUUID } from 'node:crypto';
import pLimit from 'p-limit';
import type { CreateAnalysisInput } from '@gap/shared';
import { PROMPT_VERSION } from '@gap/shared';
import type { Db } from '../../db/client';
import { badRequest, conflict, notFound } from '../../lib/errors';
import { mapJobRow } from '../jobs/mapper';
import type { JobRow } from '../jobs/mapper';
import { selectJobIds } from '../jobs/query';
import { getResume } from '../resume/store';
import { getLlmSettings } from '../settings/store';
import { matchJob } from './match';

/** 创建结果。 */
export interface CreatedAnalysis {
  analysisId: string;
  jobCount: number;
}

interface AnalysisRow {
  id: string;
  resume_id: string;
  status: string;
  job_count: number;
}

/** 创建批次：把岗位清单固化进 analysis_jobs，然后返回 id。 */
export function createAnalysis(db: Db, input: CreateAnalysisInput): CreatedAnalysis {
  const resume = getResume(db, input.resumeId);
  if (!resume) {
    throw notFound(`简历 ${input.resumeId} 不存在`);
  }

  // 空简历跑匹配 = 白花钱：连技能/简介/项目/工作经历都没有，LLM 只能全判缺失
  if (
    resume.skills.length === 0 &&
    resume.summaryMd.trim().length === 0 &&
    resume.projects.length === 0 &&
    resume.works.length === 0
  ) {
    throw badRequest('这份简历是空的：先去「简历」页填技能 / 简介 / 项目，再跑匹配');
  }

  const running = db
    .prepare("select id from analysis where status in ('pending','running') limit 1")
    .get() as { id: string } | undefined;
  if (running) {
    throw conflict(`已有批次在跑（${running.id}），等它结束或先取消`);
  }

  const jobIds =
    input.jobIds && input.jobIds.length > 0
      ? input.jobIds
      : selectJobIds(db, input.filter, input.onlyUnmatched);

  if (jobIds.length === 0) {
    throw badRequest('没有可匹配的岗位：先导入岗位，或放宽筛选条件');
  }

  const id = `an_${randomUUID().replace(/-/g, '').slice(0, 10)}`;
  const settings = getLlmSettings(db);
  const now = new Date().toISOString();

  const transaction = db.transaction(() => {
    db.prepare(
      `insert into analysis (id, resume_id, created_at, model, prompt_version, status, job_count)
       values (?, ?, ?, ?, ?, 'pending', ?)`,
    ).run(id, resume.id, now, settings.model, PROMPT_VERSION, jobIds.length);

    const insertJob = db.prepare('insert or ignore into analysis_jobs (analysis_id, job_id) values (?, ?)');
    for (const jobId of jobIds) {
      insertJob.run(id, jobId);
    }
  });
  transaction();

  return { analysisId: id, jobCount: jobIds.length };
}

/** 当前是否被取消（每个岗位开始前查一次）。 */
function isCancelled(db: Db, analysisId: string): boolean {
  const row = db.prepare('select status from analysis where id = ?').get(analysisId) as
    | { status: string }
    | undefined;
  return row?.status === 'cancelled';
}

/**
 * 执行批次。调用方通常不 await（Web 请求先返回 id，由前端轮询进度）。
 */
export async function runAnalysis(db: Db, analysisId: string, concurrency = 3): Promise<void> {
  const analysis = db.prepare('select * from analysis where id = ?').get(analysisId) as unknown as
    | AnalysisRow
    | undefined;
  if (!analysis) return;

  const resume = getResume(db, analysis.resume_id);
  if (!resume) {
    db.prepare("update analysis set status = 'failed', error = ? where id = ?").run(
      '简历已被删除',
      analysisId,
    );
    return;
  }

  const settings = getLlmSettings(db);
  const rows = db
    .prepare(
      `select j.* from analysis_jobs aj join jobs j on j.id = aj.job_id
       where aj.analysis_id = ? order by j.id`,
    )
    .all(analysisId) as unknown as JobRow[];

  let done = 0;
  let failed = 0;
  let tokens = 0;
  let cost = 0;
  let top = 0;

  db.prepare("update analysis set status = 'running', error = null where id = ?").run(analysisId);

  const progress = db.prepare(
    `update analysis set done_count = ?, failed_count = ?, cost_tokens = ?, cost_usd = ?, top_score = ?
     where id = ?`,
  );

  const insertMatch = db.prepare(
    `insert into matches (
       analysis_id, job_id, score, sub_scores_json, matched_skills_json, missing_skills_json,
       verdict, pros_json, cons_json, advice, greeting, tokens, cached, created_at
     ) values (
       @analysisId, @jobId, @score, @subScores, @matched, @missing,
       @verdict, @pros, @cons, @advice, @greeting, @tokens, @cached, @createdAt
     )
     on conflict (analysis_id, job_id) do update set
       score = excluded.score,
       sub_scores_json = excluded.sub_scores_json,
       matched_skills_json = excluded.matched_skills_json,
       missing_skills_json = excluded.missing_skills_json,
       verdict = excluded.verdict,
       pros_json = excluded.pros_json,
       cons_json = excluded.cons_json,
       advice = excluded.advice,
       greeting = excluded.greeting,
       tokens = excluded.tokens,
       cached = excluded.cached,
       created_at = excluded.created_at`,
  );

  const limit = pLimit(Math.min(Math.max(concurrency, 1), 3));

  await Promise.all(
    rows.map((row) =>
      limit(async () => {
        if (isCancelled(db, analysisId)) return;

        try {
          const job = mapJobRow(row);
          const outcome = await matchJob({ db, settings, resume, job });

          insertMatch.run({
            analysisId,
            jobId: job.id,
            score: outcome.score,
            subScores: JSON.stringify(outcome.match.scores),
            matched: JSON.stringify(outcome.match.matchedSkills),
            missing: JSON.stringify(outcome.match.missingSkills),
            verdict: outcome.match.verdict,
            pros: JSON.stringify(outcome.match.pros),
            cons: JSON.stringify(outcome.match.cons),
            advice: outcome.match.advice,
            greeting: outcome.match.greeting,
            tokens: outcome.tokens,
            cached: outcome.cached ? 1 : 0,
            createdAt: new Date().toISOString(),
          });

          done += 1;
          tokens += outcome.tokens;
          cost += outcome.costUsd;
          top = Math.max(top, outcome.score);
          progress.run(done, failed, tokens, Number(cost.toFixed(6)), top, analysisId);
        } catch (error) {
          failed += 1;
          progress.run(done, failed, tokens, Number(cost.toFixed(6)), top, analysisId);

          const message = error instanceof Error ? error.message : String(error);
          db.prepare('update analysis set error = ? where id = ?').run(
            `岗位 ${row.id} 失败：${message.slice(0, 200)}`,
            analysisId,
          );
        }
      }),
    ),
  );

  const finalRow = db.prepare('select status, done_count, failed_count from analysis where id = ?').get(
    analysisId,
  ) as { status: string; done_count: number; failed_count: number } | undefined;

  if (finalRow?.status === 'running') {
    // 一个都没成功、全失败：标 failed，方便前端提示（例如 key 无效）
    if (finalRow.done_count === 0 && finalRow.failed_count > 0) {
      db.prepare("update analysis set status = 'failed' where id = ?").run(analysisId);
    } else {
      db.prepare("update analysis set status = 'done' where id = ?").run(analysisId);
    }
  }
}

/** 取消：只改状态，正在跑的那个岗位允许完成。 */
/** 继续一个已暂停的批次：已跑过的会命中缓存，基本只补剩下的。 */
export async function resumeAnalysis(
  db: Db,
  analysisId: string,
  concurrency = 3,
): Promise<void> {
  const row = db.prepare('select status from analysis where id = ?').get(analysisId) as
    | { status: string }
    | undefined;
  if (!row) throw notFound(`批次 ${analysisId} 不存在`);
  if (row.status !== 'paused') throw badRequest('只有「已暂停」的批次可以继续');

  db.prepare("update analysis set status = 'pending', error = null where id = ?").run(analysisId);
  await runAnalysis(db, analysisId, concurrency);
}

export function cancelAnalysis(db: Db, analysisId: string): void {
  const row = db.prepare('select status from analysis where id = ?').get(analysisId) as
    | { status: string }
    | undefined;
  if (!row) throw notFound(`批次 ${analysisId} 不存在`);
  if (row.status !== 'running' && row.status !== 'pending') {
    throw conflict(`批次当前状态是 ${row.status}，不能取消`);
  }
  db.prepare("update analysis set status = 'cancelled' where id = ?").run(analysisId);
}

/** 服务重启后，把上次没跑完的批次标成 paused，避免前端一直转圈。 */
export function markInterruptedAnalyses(db: Db): void {
  db.prepare("update analysis set status = 'paused' where status in ('pending','running')").run();
}
