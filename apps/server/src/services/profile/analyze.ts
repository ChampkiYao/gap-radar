/**
 * AI 结构化档案：把简历 + 求职方向整理成一页可执行的定位。
 * 输出优势、能力差距、推荐方向、简历改写原则；不编造经历。
 */

import type { ProfileSnapshot } from '@gap/shared';
import { z } from 'zod';
import type { Db } from '../../db/client';
import { badRequest, notFound } from '../../lib/errors';
import { chatJson } from '../llm/client';
import { getActiveResume } from '../resume/store';
import { getLlmSettings, getProfileSettings } from '../settings/store';

const schema = z.object({
  headline: z.string().max(120),
  basicInfo: z
    .object({
      name: z.string().default(''),
      years: z.string().default(''),
      city: z.string().default(''),
      degree: z.string().default(''),
      expectedSalary: z.string().default(''),
    })
    .default({ name: '', years: '', city: '', degree: '', expectedSalary: '' }),
  strengths: z.array(z.string()).min(1).max(8),
  gaps: z
    .array(z.object({ skill: z.string(), why: z.string(), how: z.string() }))
    .max(10)
    .default([]),
  directions: z.array(z.string()).min(1).max(5),
  rewritePrinciples: z.array(z.string()).min(1).max(8),
});

const SYSTEM_PROMPT = `你是求职教练。基于候选人的真实简历与求职方向，整理一份结构化档案。

只输出 JSON：
{
  "headline": "一句话定位（例：3 年游戏发行前端，主攻海外官网与投放后台）",
  "basicInfo": { "name": "", "years": "", "city": "", "degree": "", "expectedSalary": "" },
  "strengths": ["3~5 条真实优势，必须来自简历"],
  "gaps": [{ "skill": "能力差距", "why": "为什么重要", "how": "怎么补（具体到项目/学习方式）" }],
  "directions": ["2~3 个推荐投递方向，按优先级"],
  "rewritePrinciples": ["3~5 条简历改写原则（怎么写、避免什么）"]
}

规则：
- 只用简历里的事实，不编造经历或数字；
- gaps 基于简历与目标方向的差距，最多 5 条，要可执行；
- directions 要具体（行业 + 岗位形态），不要写「前端工程师」这种泛方向；
- 只输出 JSON，不要代码块。`;

function stripFence(raw: string): string {
  const trimmed = raw.trim();
  const fenced = /^```(?:json)?\s*([\s\S]*?)\s*```$/i.exec(trimmed);
  return fenced?.[1]?.trim() ?? trimmed;
}

/** 宽容解析：模型偶尔会在 JSON 前后带解释文字。 */
function parseJson(raw: string): unknown {
  const text = stripFence(raw);
  try {
    return JSON.parse(text);
  } catch {
    const start = text.indexOf('{');
    const end = text.lastIndexOf('}');
    if (start >= 0 && end > start) {
      return JSON.parse(text.slice(start, end + 1));
    }
    throw new Error('no json');
  }
}

function resumeText(resume: NonNullable<ReturnType<typeof getActiveResume>>): string {
  return [
    `姓名：${resume.name} | 年限：${resume.years ?? '未知'} | 学历：${resume.degree || '未填'} | 城市：${resume.city || '未填'}`,
    `期望：${resume.expectedSalary || '未填'}`,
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

export async function generateProfile(db: Db): Promise<ProfileSnapshot> {
  const resume = getActiveResume(db);
  if (!resume) throw notFound('还没有启用简历，先去「简历」页填一份');
  if (resume.skills.length === 0 && resume.summaryMd.trim().length === 0) {
    throw badRequest('简历太空，先填技能和简介');
  }

  const direction = getProfileSettings(db).targetDirections;
  const result = await chatJson(getLlmSettings(db), [
    { role: 'system', content: SYSTEM_PROMPT },
    {
      role: 'user',
      content: [
        direction ? `求职方向：${direction}` : '求职方向：未填写',
        `===== 简历 =====\n${resumeText(resume).slice(0, 5000)}`,
      ].join('\n\n'),
    },
  ]);

  let json: unknown;
  try {
    json = parseJson(result.content);
  } catch {
    console.error('[profile] 输出不是合法 JSON', result.content.slice(0, 300));
    throw badRequest('模型输出不是合法 JSON，重试一次');
  }

  const parsed = schema.safeParse(json);
  if (!parsed.success) {
    console.error('[profile] 输出不符合 schema', JSON.stringify(json).slice(0, 400));
    throw badRequest('模型输出字段不符合要求，重试一次');
  }

  const createdAt = new Date().toISOString();
  db.prepare('insert into profile_snapshots (payload_json, created_at) values (?, ?)').run(
    JSON.stringify(parsed.data),
    createdAt,
  );

  return { ...parsed.data, createdAt };
}

/** 把档案定位写进当前简历摘要（保留原摘要，前面加定位与方向）。 */
export function applyProfileSummary(db: Db): { summaryMd: string } {
  const profile = latestProfile(db);
  if (!profile) throw badRequest('还没有档案，先生成');
  const resume = getActiveResume(db);
  if (!resume) throw notFound('没有启用简历');

  const block = [
    profile.headline,
    profile.directions.length > 0 ? `推荐方向：${profile.directions.join('；')}` : '',
  ]
    .filter(Boolean)
    .join('\n');

  const next = resume.summaryMd.includes(profile.headline)
    ? resume.summaryMd
    : `${block}\n\n${resume.summaryMd}`.trim();

  db.prepare('update resume set summary_md = ?, updated_at = ? where id = ?').run(
    next,
    new Date().toISOString(),
    resume.id,
  );

  return { summaryMd: next };
}

export function latestProfile(db: Db): ProfileSnapshot | null {
  const row = db
    .prepare('select payload_json, created_at from profile_snapshots order by created_at desc, id desc limit 1')
    .get() as { payload_json: string; created_at: string } | undefined;
  if (!row) return null;

  try {
    const payload = JSON.parse(row.payload_json) as Omit<ProfileSnapshot, 'createdAt'>;
    return { ...payload, createdAt: row.created_at };
  } catch {
    return null;
  }
}
