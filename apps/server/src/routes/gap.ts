/**
 * 缺口报告接口：生成 / 取最新 / 导出 Markdown。
 *
 * 生成是「幂等但会留版本」：同一批次可以反复生成，每次落一条快照，
 * 方便以后对比「这次补上之后缺口有没有变少」。
 */

import { Router } from 'express';
import { z } from 'zod';
import { gapReportPayloadSchema } from '@gap/shared';
import type { GapReport } from '@gap/shared';
import { getDb } from '../db/client';
import { badRequest, notFound } from '../lib/errors';
import { buildGapPayload } from '../services/gap/aggregate';
import { generateGapForAnalysis, gapKeywordClause } from '../services/gap/generate';
import { resolveLearnCosts } from '../services/gap/learn-cost';
import { buildGapMarkdown } from '../services/gap/markdown';
import { canonicalizeSkill } from '../services/gap/skill-canonical';
import { buildSkillTransfers } from '../services/gap/transfer';
import { getActiveResume } from '../services/resume/store';

export const gapRouter: Router = Router();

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
gapRouter.get('/gap/global', async (req, res) => {
  const db = getDb();

  const parsed = z
    .object({ keyword: z.string().trim().max(50).default('') })
    .safeParse(req.query);
  if (!parsed.success) throw badRequest('keyword 不合法', parsed.error.issues);

  const filter = gapKeywordClause(parsed.data.keyword);

  const rows = db
    .prepare(
      `select m.job_id, m.score, m.missing_skills_json, j.salary_max, j.title, j.company
       from matches m join jobs j on j.id = m.job_id
       where j.archived_at = ''${filter.sql}
         and m.score = (select max(m2.score) from matches m2 where m2.job_id = m.job_id)`,
    )
    .all(...filter.params) as unknown as MatchRow[];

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

  const resume = getActiveResume(db);
  const transfers = buildSkillTransfers({
    resumeSkillNames: resume?.skills ?? [],
    gapSkills: skills,
    learnCosts,
  });

  const payload = buildGapPayload(matches, jobs, {
    jobCount: jobs.size,
    costUsd: 0,
    learnCosts,
    transfers,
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

/** POST /api/analyses/:id/gap —— 生成并落库（可带岗位方向关键词）。 */
gapRouter.post('/analyses/:id/gap', async (req, res) => {
  const parsed = z
    .object({ keyword: z.string().trim().max(50).optional() })
    .safeParse(req.body ?? {});

  if (!parsed.success) throw badRequest('keyword 不合法', parsed.error.issues);

  const report = await generateGapForAnalysis(
    getDb(),
    String(req.params.id),
    parsed.data.keyword ?? '',
  );

  res.status(201).json({ ok: true, data: report });
});

/** POST /api/gap/regenerate —— 批量重算多个批次（归档岗位自动排除）。 */
gapRouter.post('/gap/regenerate', async (req, res) => {
  const parsed = z
    .object({
      analysisIds: z.array(z.string().min(1)).min(1).max(100),
      keyword: z.string().trim().max(50).optional(),
    })
    .safeParse(req.body);

  if (!parsed.success) throw badRequest('analysisIds 不合法', parsed.error.issues);

  const db = getDb();
  const results: Array<{
    analysisId: string;
    ok: boolean;
    gaps?: number;
    error?: string;
  }> = [];

  for (const analysisId of parsed.data.analysisIds) {
    try {
      const report = await generateGapForAnalysis(db, analysisId, parsed.data.keyword ?? '');
      results.push({ analysisId, ok: true, gaps: report.gaps.length });
    } catch (error) {
      results.push({
        analysisId,
        ok: false,
        error: error instanceof Error ? error.message : String(error),
      });
    }
  }

  res.json({ ok: true, data: { results } });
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
