/**
 * 缺口报告接口：生成 / 取最新 / 导出 Markdown。
 *
 * 生成是「幂等但会留版本」：同一批次可以反复生成，每次落一条快照，
 * 方便以后对比「这次补上之后缺口有没有变少」。
 */

import { Router } from 'express';
import { gapReportPayloadSchema } from '@gap/shared';
import type { GapReport } from '@gap/shared';
import { getDb } from '../db/client';
import { badRequest, notFound } from '../lib/errors';
import { buildGapPayload } from '../services/gap/aggregate';
import { resolveLearnCosts } from '../services/gap/learn-cost';
import { buildGapMarkdown } from '../services/gap/markdown';
import { canonicalizeSkill } from '../services/gap/skill-canonical';

export const gapRouter: Router = Router();

interface AnalysisRow {
  id: string;
  job_count: number;
  cost_usd: number;
}

interface MatchRow {
  job_id: number;
  score: number;
  missing_skills_json: string;
  salary_max: number | null;
  title: string;
  company: string;
}

interface ReportRow {
  id: number;
  analysis_id: string;
  created_at: string;
  payload_json: string;
  algo_version: string;
}

function parseMissing(raw: string): string[] {
  try {
    const parsed: unknown = JSON.parse(raw);
    return Array.isArray(parsed) ? parsed.filter((v): v is string => typeof v === 'string') : [];
  } catch {
    return [];
  }
}

/** 行 → GapReport。 */
function mapReportRow(row: ReportRow): GapReport {
  const payload = gapReportPayloadSchema.parse(JSON.parse(row.payload_json));
  return {
    id: row.id,
    analysisId: row.analysis_id,
    createdAt: row.created_at,
    algoVersion: row.algo_version,
    ...payload,
  };
}

/** GET /api/gap/global —— 全库合并缺口（每个岗位取历史最高分的那次匹配）。 */
gapRouter.get('/gap/global', async (_req, res) => {
  const db = getDb();

  const rows = db
    .prepare(
      `select m.job_id, m.score, m.missing_skills_json, j.salary_max, j.title, j.company
       from matches m join jobs j on j.id = m.job_id
       where j.archived_at = ''
         and m.score = (select max(m2.score) from matches m2 where m2.job_id = m.job_id)`,
    )
    .all() as unknown as MatchRow[];

  const seen = new Set<number>();
  const unique = rows.filter((row) => {
    if (seen.has(row.job_id)) return false;
    seen.add(row.job_id);
    return true;
  });

  if (unique.length === 0) {
    throw badRequest('还没有任何匹配结果，先去「匹配工作台」跑一轮');
  }

  // 全局池子里混着不同方向（前端/AI/销售），只留出现 ≥3 次的需求，
  // 避免长尾冷门词把排名搅乱；按批次看时不做这个过滤。
  const freq = new Map<string, number>();
  for (const row of unique) {
    for (const skill of parseMissing(row.missing_skills_json)) {
      freq.set(skill, (freq.get(skill) ?? 0) + 1);
    }
  }

  const matches = unique.map((row) => ({
    jobId: row.job_id,
    score: row.score,
    missingSkills: parseMissing(row.missing_skills_json).filter(
      (skill) => (freq.get(skill) ?? 0) >= 3,
    ),
  }));

  const jobs = new Map(
    unique.map((row) => [
      row.job_id,
      { id: row.job_id, title: row.title, company: row.company, salaryMax: row.salary_max },
    ]),
  );

  const skills = [
    ...new Set(
      matches
        .flatMap((match) => match.missingSkills)
        .map((raw) => canonicalizeSkill(raw)?.display)
        .filter((value): value is string => typeof value === 'string'),
    ),
  ];
  const learnCosts = await resolveLearnCosts(db, skills);

  const payload = buildGapPayload(matches, jobs, {
    jobCount: jobs.size,
    costUsd: 0,
    learnCosts,
    ignoreSalaryLift: true,
  });

  const report: GapReport = {
    id: 0,
    analysisId: 'all',
    createdAt: new Date().toISOString(),
    algoVersion: 'v1',
    ...payload,
  };

  res.json({ ok: true, data: report });
});

/** POST /api/analyses/:id/gap —— 生成并落库。 */
gapRouter.post('/analyses/:id/gap', async (req, res) => {
  const db = getDb();
  const analysis = db
    .prepare('select id, job_count, cost_usd from analysis where id = ?')
    .get(req.params.id) as AnalysisRow | undefined;

  if (!analysis) throw notFound(`批次 ${req.params.id} 不存在`);

  const rows = db
    .prepare(
      `select m.job_id, m.score, m.missing_skills_json, j.salary_max, j.title, j.company
       from matches m join jobs j on j.id = m.job_id
       where m.analysis_id = ?`,
    )
    .all(analysis.id) as unknown as MatchRow[];

  if (rows.length === 0) {
    throw badRequest('这个批次还没有匹配结果，先跑一轮匹配再生成报告');
  }

  const matches = rows.map((row) => ({
    jobId: row.job_id,
    score: row.score,
    missingSkills: parseMissing(row.missing_skills_json),
  }));

  const jobs = new Map(
    rows.map((row) => [
      row.job_id,
      { id: row.job_id, title: row.title, company: row.company, salaryMax: row.salary_max },
    ]),
  );

  // 先归一化再查学习成本：让「React Hooks」也能命中 React 的成本档位
  const skills = [
    ...new Set(
      matches
        .flatMap((match) => match.missingSkills)
        .map((raw) => canonicalizeSkill(raw)?.display)
        .filter((value): value is string => typeof value === 'string'),
    ),
  ];
  const learnCosts = await resolveLearnCosts(db, skills);

  const payload = buildGapPayload(matches, jobs, {
    jobCount: analysis.job_count,
    costUsd: analysis.cost_usd,
    learnCosts,
  });

  const validated = gapReportPayloadSchema.safeParse(payload);
  if (!validated.success) {
    throw badRequest('报告数据校验失败（聚合结果不符合 schema）', validated.error.issues);
  }

  const createdAt = new Date().toISOString();
  const info = db
    .prepare(
      `insert into gap_reports (analysis_id, created_at, payload_json, algo_version)
       values (?, ?, ?, 'v1')`,
    )
    .run(analysis.id, createdAt, JSON.stringify(payload));

  const report: GapReport = {
    id: Number(info.lastInsertRowid),
    analysisId: analysis.id,
    createdAt,
    algoVersion: 'v1',
    ...payload,
  };

  res.status(201).json({ ok: true, data: report });
});

/** GET /api/analyses/:id/gap —— 取最近一次生成的报告。 */
gapRouter.get('/analyses/:id/gap', (req, res) => {
  const row = getDb()
    .prepare(
      `select * from gap_reports where analysis_id = ? order by created_at desc, id desc limit 1`,
    )
    .get(req.params.id) as ReportRow | undefined;

  if (!row) throw notFound('这个批次还没生成过缺口报告');
  res.json({ ok: true, data: mapReportRow(row) });
});

/** GET /api/gap-reports/:id.md —— 下载 Markdown。 */
gapRouter.get('/gap-reports/:id.md', (req, res) => {
  const row = getDb().prepare('select * from gap_reports where id = ?').get(req.params.id) as
    | ReportRow
    | undefined;

  if (!row) throw notFound(`报告 ${req.params.id} 不存在`);

  const markdown = buildGapMarkdown(mapReportRow(row));

  res.setHeader('Content-Type', 'text/markdown; charset=utf-8');
  res.setHeader('Content-Disposition', `attachment; filename="gap-report-${row.id}.md"`);
  res.send(markdown);
});
