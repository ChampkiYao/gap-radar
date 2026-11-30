/**
 * 简历审稿：另起一个 AI 角色专门挑毛病，并给出改写稿。
 *
 * 和「定制材料」区别：材料是生产，这里是质检；审稿人只看已有内容，
 * 不允许编造新经历，改写只能基于原文重组措辞。
 */

import type { Resume, ResumeReview } from '@gap/shared';
import { z } from 'zod';
import type { Db } from '../../db/client';
import { badRequest, notFound } from '../../lib/errors';
import { chatJson } from '../llm/client';
import { getJob } from '../jobs/query';
import { getResume } from '../resume/store';
import { getLlmSettings } from '../settings/store';

const issueSchema = z.object({
  severity: z.enum(['high', 'medium', 'low']).catch('medium'),
  where: z.string().default(''),
  problem: z.string().default(''),
  fix: z.string().default(''),
});

const reviewSchema = z.object({
  issues: z
    .array(
      z.union([
        issueSchema,
        z.string().transform((problem) => ({
          severity: 'medium' as const,
          where: '',
          problem,
          fix: '',
        })),
      ]),
    )
    .min(1)
    .max(20),
  revisedSummary: z.string().default(''),
  revisedBullets: z.array(z.string()).max(12).default([]),
  verdict: z.string().default(''),
});

const SYSTEM_PROMPT = `你是严格的简历审稿人，专门给候选人的简历挑毛病。目标岗位 JD 已给出。

只输出 JSON：
{
  "issues": [
    { "severity": "high|medium|low", "where": "问题所在（如：项目要点第 2 条）", "problem": "问题是什么", "fix": "具体怎么改" }
  ],
  "revisedSummary": "改写后的个人摘要（只能基于原文重组，不新增事实）",
  "revisedBullets": ["改写后的 3~5 条简历要点"],
  "verdict": "一句话总体评价"
}

审稿重点：
- 空泛表述（负责开发、参与项目）→ 要求动作 + 对象 + 结果；
- 与 JD 无关的内容占篇幅；
- 夸大/无法验证/像编造的数字；
- ATS 关键词缺失（JD 要求但简历没出现）；
- 结构问题（没有工作经历、时间线不清）。

硬性规则：
- 改写只能基于简历已有事实；原文没有的数字/项目绝不能新增；
- 不要输出代码块，只输出 JSON。`;

function stripFence(raw: string): string {
  const trimmed = raw.trim();
  const fenced = /^```(?:json)?\s*([\s\S]*?)\s*```$/i.exec(trimmed);
  return fenced?.[1]?.trim() ?? trimmed;
}

function resumeText(resume: Resume): string {
  return [
    `姓名：${resume.name} | 年限：${resume.years ?? '未知'} | 学历：${resume.degree || '未填'}`,
    `技能：${resume.skills.join('、') || '未填'}`,
    `摘要：${resume.summaryMd || '未填'}`,
    ...resume.works.map(
      (work) => `工作：${work.company} | ${work.role} | ${work.period}\n${work.highlights.join('\n')}`,
    ),
    ...resume.projects.map(
      (project) => `项目：${project.name} | ${project.role} | ${project.period}\n${project.highlights.join('\n')}`,
    ),
  ].join('\n');
}

export async function generateReview(
  db: Db,
  jobId: number,
  resumeId: string,
): Promise<ResumeReview> {
  const job = getJob(db, jobId);
  if (!job) throw notFound(`岗位 ${jobId} 不存在`);
  const resume = getResume(db, resumeId);
  if (!resume) throw notFound(`简历 ${resumeId} 不存在`);

  const result = await chatJson(getLlmSettings(db), [
    { role: 'system', content: SYSTEM_PROMPT },
    {
      role: 'user',
      content: [
        `===== 目标岗位 =====\n${job.title} · ${job.company}`,
        `===== JD =====\n${job.jdText.slice(0, 2500)}`,
        `===== 简历 =====\n${resumeText(resume).slice(0, 4000)}`,
      ].join('\n\n'),
    },
  ]);

  let json: unknown;
  try {
    json = JSON.parse(stripFence(result.content));
  } catch {
    throw badRequest('模型输出不是合法 JSON，重试一次');
  }

  const parsed = reviewSchema.safeParse(json);
  if (!parsed.success) {
    console.error('[review] 输出不符合 schema', JSON.stringify(json).slice(0, 500));
    throw badRequest('模型输出字段不符合要求，重试一次');
  }

  db.prepare(
    'insert into resume_reviews (job_id, resume_id, payload_json, created_at) values (?, ?, ?, ?)',
  ).run(jobId, resumeId, JSON.stringify(parsed.data), new Date().toISOString());

  return latestReview(db, jobId, resumeId) as ResumeReview;
}

export function latestReview(db: Db, jobId: number, resumeId: string): ResumeReview | null {
  const row = db
    .prepare(
      'select id, payload_json, created_at from resume_reviews where job_id = ? and resume_id = ? order by created_at desc, id desc limit 1',
    )
    .get(jobId, resumeId) as { id: number; payload_json: string; created_at: string } | undefined;
  if (!row) return null;

  try {
    const payload = JSON.parse(row.payload_json) as Omit<ResumeReview, 'id' | 'createdAt'>;
    return { ...payload, id: row.id, createdAt: row.created_at };
  } catch {
    return null;
  }
}
