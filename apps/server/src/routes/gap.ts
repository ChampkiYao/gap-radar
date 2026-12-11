/**
 * 缺口报告接口：生成 / 取最新 / 导出 Markdown。
 *
 * 生成是「幂等但会留版本」：同一批次可以反复生成，每次落一条快照，
 * 方便以后对比「这次补上之后缺口有没有变少」。
 */

import { Router } from 'express';
import { z } from 'zod';
import { gapReportPayloadSchema } from '@gap/shared';
import { JOB_BUSINESS_TAGS } from '@gap/shared';
import type { GapReport, JobBusinessTag } from '@gap/shared';
import { getDb } from '../db/client';
import { badRequest, notFound } from '../lib/errors';
import { buildGapPayload } from '../services/gap/aggregate';
import { generateGapForAnalysis } from '../services/gap/generate';
import { collectGlobalGapInput } from '../services/gap/global';
import type { GlobalGapInput } from '../services/gap/global';
import { resolveLearnCosts } from '../services/gap/learn-cost';
import { buildGapMarkdown } from '../services/gap/markdown';
import { buildMarketRanking } from '../services/gap/market';
import { canonicalizeSkill } from '../services/gap/skill-canonical';
import { canonicalKeySet } from '../services/gap/skill-canonical';
import { buildSkillTransfers } from '../services/gap/transfer';
import { getActiveResume } from '../services/resume/store';
import { parseResumeProficiency } from '../services/resume/proficiency';

export const gapRouter: Router = Router();

/** 查询串里的业务方向：逗号分隔，只保留合法标签。 */
function parseTagQuery(raw: string | undefined): JobBusinessTag[] {
  if (!raw) return [];
  const allowed = new Set<string>(JOB_BUSINESS_TAGS);
  return [...new Set(raw.split(',').map((item) => item.trim()).filter((item) => allowed.has(item)))] as JobBusinessTag[];
}

interface ReportRow {
  id: number;
  analysis_id: string;
  created_at: string;
  payload_json: string;
  algo_version: string;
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

/** GET /api/gap/market —— 时代技能性价比榜（人工评级参考，不依赖用户数据）。 */
gapRouter.get('/gap/market', (_req, res) => {
  res.json({ ok: true, data: buildMarketRanking() });
});

/** GET /api/gap/global —— 全库合并缺口（当前启用简历下，每个岗位取最高分的那次匹配）。 */
gapRouter.get('/gap/global', async (req, res) => {
  const db = getDb();

  const parsed = z
    .object({
      keyword: z.string().trim().max(50).default(''),
      tags: z.string().trim().max(200).optional(),
    })
    .safeParse(req.query);
  if (!parsed.success) throw badRequest('查询参数不合法', parsed.error.issues);

  // 合并报告按「当前启用简历」过滤：多份简历混算会把缺口和平均分带歪
  const resume = getActiveResume(db);
  const proficiency = resume
    ? parseResumeProficiency(resume)
    : { proficient: [] as string[], basic: [] as string[], basicKeys: [] as string[] };

  let input: GlobalGapInput;
  try {
    input = collectGlobalGapInput(
      db,
      parsed.data.keyword,
      parseTagQuery(parsed.data.tags),
      resume?.id ?? null,
      proficiency.basicKeys,
    );
  } catch (error) {
    throw badRequest(
      error instanceof Error ? error.message : '还没有任何匹配结果，先去「匹配工作台」跑一轮',
    );
  }

  const { matches, jobs, jobCount } = input;

  const skills = [
    ...new Set(
      matches
        .flatMap((match) => match.missingSkills)
        .map((raw) => canonicalizeSkill(raw)?.display)
        .filter((value): value is string => typeof value === 'string'),
    ),
  ];
  const learnCosts = await resolveLearnCosts(db, skills);

  const transfers = buildSkillTransfers({
    // 只用「熟练」技能打迁移折扣；「仅了解」不构成会
    resumeSkillNames: proficiency.proficient,
    gapSkills: skills,
    learnCosts,
  });

  const payload = buildGapPayload(matches, jobs, {
    jobCount,
    costUsd: 0,
    learnCosts,
    transfers,
    ignoreSalaryLift: true,
    // 简历已经会的技能不算缺口（Vue3 归一化后也算 Vue）
    ownedSkills: canonicalKeySet(proficiency.proficient),
  });

  const report: GapReport = {
    id: 0,
    analysisId: 'all',
    createdAt: new Date().toISOString(),
    algoVersion: 'v1',
    resumeId: resume?.id,
    resumeName: resume?.name,
    ...payload,
  };

  res.json({ ok: true, data: report });
});

/** POST /api/analyses/:id/gap —— 生成并落库（可带岗位关键词与业务方向）。 */
gapRouter.post('/analyses/:id/gap', async (req, res) => {
  const parsed = z
    .object({
      keyword: z.string().trim().max(50).optional(),
      tags: z.array(z.enum(JOB_BUSINESS_TAGS)).max(6).optional(),
    })
    .safeParse(req.body ?? {});

  if (!parsed.success) throw badRequest('参数不合法', parsed.error.issues);

  const report = await generateGapForAnalysis(
    getDb(),
    String(req.params.id),
    parsed.data.keyword ?? '',
    parsed.data.tags ?? [],
  );

  res.status(201).json({ ok: true, data: report });
});

/** POST /api/gap/regenerate —— 批量重算多个批次（归档岗位自动排除）。 */
gapRouter.post('/gap/regenerate', async (req, res) => {
  const parsed = z
    .object({
      analysisIds: z.array(z.string().min(1)).min(1).max(100),
      keyword: z.string().trim().max(50).optional(),
      tags: z.array(z.enum(JOB_BUSINESS_TAGS)).max(6).optional(),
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
      const report = await generateGapForAnalysis(
        db,
        analysisId,
        parsed.data.keyword ?? '',
        parsed.data.tags ?? [],
      );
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
