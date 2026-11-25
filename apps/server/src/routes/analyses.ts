/**
 * 匹配批次接口：创建 / 进度 / 取消 / 结果列表 / 单岗匹配。
 *
 * 创建接口立即返回 202 + analysisId，真正的匹配在后台跑；
 * 前端轮询 GET /analyses/:id 拿进度，避免一个请求挂十几分钟。
 */

import { Router } from 'express';
import { createAnalysisSchema } from '@gap/shared';
import type { AnalysisDetail, AnalysisStatus, MatchListItem, SubScores } from '@gap/shared';
import { z } from 'zod';
import { getDb } from '../db/client';
import { badRequest, notFound } from '../lib/errors';
import {
  cancelAnalysis,
  createAnalysis,
  resumeAnalysis,
  runAnalysis,
} from '../services/analysis/runner';
import { generateGreeting } from '../services/analysis/greeting';
import { simulateCounterfactual } from '../services/analysis/counterfactual';
import { getLlmSettings } from '../services/settings/store';

export const analysesRouter: Router = Router();

interface AnalysisRow {
  id: string;
  resume_id: string;
  created_at: string;
  model: string;
  prompt_version: string;
  status: string;
  job_count: number;
  done_count: number;
  failed_count: number;
  top_score: number | null;
  cost_tokens: number;
  cost_usd: number;
  error: string | null;
  resume_name: string | null;
}

const VALID_STATUS: readonly AnalysisStatus[] = [
  'pending',
  'running',
  'paused',
  'done',
  'failed',
  'cancelled',
];

function toStatus(value: string): AnalysisStatus {
  return VALID_STATUS.find((status) => status === value) ?? 'pending';
}

/** 行 → API 模型（含 ETA）。 */
function mapAnalysis(row: AnalysisRow): AnalysisDetail {
  let etaSeconds: number | null = null;

  if (row.status === 'running' && row.done_count > 0) {
    const elapsedMs = Date.now() - new Date(row.created_at).getTime();
    const perJob = elapsedMs / row.done_count;
    const remaining = Math.max(row.job_count - row.done_count - row.failed_count, 0);
    etaSeconds = Math.round((perJob * remaining) / 1000);
  }

  return {
    id: row.id,
    resumeId: row.resume_id,
    createdAt: row.created_at,
    model: row.model,
    promptVersion: row.prompt_version,
    status: toStatus(row.status),
    jobCount: row.job_count,
    doneCount: row.done_count,
    failedCount: row.failed_count,
    topScore: row.top_score,
    costTokens: row.cost_tokens,
    costUsd: row.cost_usd,
    error: row.error,
    resumeName: row.resume_name ?? '(已删除)',
    etaSeconds,
  };
}

const SELECT_WITH_RESUME = `
  select a.*, r.name as resume_name
  from analysis a
  left join resume r on r.id = a.resume_id
`;

/** POST /api/analyses —— 创建并后台执行。 */
analysesRouter.post('/analyses', (req, res) => {
  const parsed = createAnalysisSchema.safeParse(req.body);
  if (!parsed.success) throw badRequest('参数不合法', parsed.error.issues);

  const db = getDb();
  const created = createAnalysis(db, parsed.data);

  // 不 await：请求立刻返回，进度靠轮询；异常记日志，状态会体现为 failed
  void runAnalysis(db, created.analysisId, parsed.data.concurrency).catch((error: unknown) => {
    console.error('[analysis] 执行失败', error);
  });

  res.status(202).json({ ok: true, data: created });
});

/** GET /api/analyses —— 最近 30 个批次。 */
analysesRouter.get('/analyses', (_req, res) => {
  const rows = getDb()
    .prepare(`${SELECT_WITH_RESUME} order by a.created_at desc limit 30`)
    .all() as unknown as AnalysisRow[];

  res.json({ ok: true, data: rows.map(mapAnalysis) });
});

/** GET /api/analyses/:id —— 进度详情（前端 1.5s 轮询）。 */
analysesRouter.get('/analyses/:id', (req, res) => {
  const row = getDb()
    .prepare(`${SELECT_WITH_RESUME} where a.id = ?`)
    .get(req.params.id) as unknown as AnalysisRow | undefined;

  if (!row) throw notFound(`批次 ${req.params.id} 不存在`);
  res.json({ ok: true, data: mapAnalysis(row) });
});

/** POST /api/analyses/:id/resume —— 继续一个已暂停的批次。 */
analysesRouter.post('/analyses/:id/resume', (req, res) => {
  const db = getDb();
  const parsed = z
    .object({ concurrency: z.coerce.number().int().min(1).max(3).default(3) })
    .safeParse(req.body ?? {});
  if (!parsed.success) throw badRequest('参数不合法', parsed.error.issues);

  // 先同步校验状态，错误能立刻返回；执行放后台
  const row = db.prepare('select status from analysis where id = ?').get(req.params.id) as
    | { status: string }
    | undefined;
  if (!row) throw notFound('批次不存在');
  if (row.status !== 'paused') throw badRequest('只有「已暂停」的批次可以继续');

  void resumeAnalysis(db, req.params.id, parsed.data.concurrency).catch((error: unknown) => {
    console.error('[analysis] 继续失败', error);
  });

  res.status(202).json({ ok: true, data: { id: req.params.id } });
});

/** POST /api/analyses/:id/cancel */
analysesRouter.post('/analyses/:id/cancel', (req, res) => {
  cancelAnalysis(getDb(), req.params.id);
  res.json({ ok: true, data: { id: req.params.id, status: 'cancelled' } });
});

/** DELETE /api/analyses/:id —— 删除批次（matches 级联删除）。 */
analysesRouter.delete('/analyses/:id', (req, res) => {
  const db = getDb();
  const row = db.prepare('select id from analysis where id = ?').get(req.params.id) as
    | { id: string }
    | undefined;
  if (!row) throw notFound(`批次 ${req.params.id} 不存在`);

  db.prepare('delete from analysis where id = ?').run(req.params.id);
  res.json({ ok: true, data: { id: req.params.id, deleted: true } });
});

interface MatchRow {
  job_id: number;
  score: number;
  sub_scores_json: string;
  matched_skills_json: string;
  missing_skills_json: string;
  verdict: string;
  pros_json: string;
  cons_json: string;
  advice: string;
  greeting: string;
  tokens: number;
  cached: number;
  created_at: string;
  title: string;
  company: string;
  city: string;
  salary_text: string;
  salary_max: number | null;
  experience: string;
  degree: string;
  source: string;
}

/** 解析 JSON 列，坏了给默认值。 */
function parseJson<T>(raw: string, fallback: T): T {
  try {
    return JSON.parse(raw) as T;
  } catch {
    return fallback;
  }
}

const EMPTY_SCORES: SubScores = { skill: 0, experience: 0, business: 0, hard: 0 };

/** 行 → 前端结果项。 */
function mapMatch(row: MatchRow, analysisId: string): MatchListItem {
  return {
    analysisId,
    jobId: row.job_id,
    score: row.score,
    subScores: parseJson<SubScores>(row.sub_scores_json, EMPTY_SCORES),
    matchedSkills: parseJson<string[]>(row.matched_skills_json, []),
    missingSkills: parseJson<string[]>(row.missing_skills_json, []),
    verdict: row.verdict,
    pros: parseJson<string[]>(row.pros_json, []),
    cons: parseJson<string[]>(row.cons_json, []),
    advice: row.advice,
    greeting: row.greeting,
    tokens: row.tokens,
    cached: row.cached === 1,
    createdAt: row.created_at,
    job: {
      id: row.job_id,
      title: row.title,
      company: row.company,
      city: row.city,
      salaryText: row.salary_text,
      salaryMax: row.salary_max,
      experience: row.experience,
      degree: row.degree,
      source: row.source === 'manual' ? 'manual' : 'boss',
    },
  };
}

const MATCH_SELECT = `
  select m.*, j.title, j.company, j.city, j.salary_text, j.salary_max, j.experience, j.degree, j.source
  from matches m join jobs j on j.id = m.job_id
`;

/** GET /api/analyses/:id/matches?limit=&offset= */
analysesRouter.get('/analyses/:id/matches', (req, res) => {
  const limit = Math.min(Number(req.query['limit'] ?? 100), 500);
  const offset = Math.max(Number(req.query['offset'] ?? 0), 0);

  if (!Number.isInteger(limit) || !Number.isInteger(offset)) {
    throw badRequest('limit/offset 必须是整数');
  }

  const rows = getDb()
    .prepare(`${MATCH_SELECT} where m.analysis_id = ? order by m.score desc, m.job_id limit ? offset ?`)
    .all(req.params.id, limit, offset) as unknown as MatchRow[];

  res.json({ ok: true, data: { items: rows.map((row) => mapMatch(row, req.params.id)) } });
});

/** GET /api/analyses/:id/matches/:jobId/counterfactual —— 补技能后的分数推演。 */
analysesRouter.get('/analyses/:id/matches/:jobId/counterfactual', (req, res) => {
  const jobId = Number(req.params['jobId']);
  if (!Number.isInteger(jobId) || jobId <= 0) throw badRequest('jobId 不合法');

  res.json({
    ok: true,
    data: simulateCounterfactual(getDb(), String(req.params['id']), jobId),
  });
});

/** POST /api/analyses/:id/matches/:jobId/greeting —— 用招呼语专用温度生成/重新生成。 */
analysesRouter.post('/analyses/:id/matches/:jobId/greeting', async (req, res) => {
  const jobId = Number(req.params['jobId']);
  if (!Number.isInteger(jobId) || jobId <= 0) throw badRequest('jobId 不合法');

  const db = getDb();
  const data = await generateGreeting({
    db,
    settings: getLlmSettings(db),
    analysisId: String(req.params['id']),
    jobId,
  });

  res.json({ ok: true, data });
});

/** POST /api/matches/:jobId —— 单岗匹配（同步等待结果，约 3-15 秒）。 */
analysesRouter.post('/matches/:jobId', async (req, res) => {
  const jobId = Number(req.params.jobId);
  if (!Number.isInteger(jobId) || jobId <= 0) throw badRequest('岗位 id 必须是正整数');

  const bodySchema = z.object({ resumeId: z.string().min(1) });
  const parsed = bodySchema.safeParse(req.body);
  if (!parsed.success) throw badRequest('需要 {resumeId}', parsed.error.issues);

  const db = getDb();
  const created = createAnalysis(db, {
    resumeId: parsed.data.resumeId,
    jobIds: [jobId],
    filter: {},
    onlyUnmatched: false,
    concurrency: 1,
  });

  await runAnalysis(db, created.analysisId, 1);

  const row = db
    .prepare(`${MATCH_SELECT} where m.analysis_id = ? and m.job_id = ?`)
    .get(created.analysisId, jobId) as unknown as MatchRow | undefined;

  if (!row) throw badRequest('匹配失败，请到「匹配工作台」查看该批次的错误信息');

  res.json({ ok: true, data: { analysisId: created.analysisId, match: mapMatch(row, created.analysisId) } });
});
