/**
 * 招呼语单独生成：和匹配打分分开调模型。
 *
 * 为什么单独：
 * - 打分要稳定（temperature 0.2），否则同一岗位两次分数会飘；
 * - 招呼语是文案，温度高一点更自然（默认 0.6）。
 *
 * 按需生成：只在用户点「生成/重新生成」时花钱，不增加批量匹配的成本。
 */

import { z } from 'zod';
import type { Db } from '../../db/client';
import { badRequest, upstreamError } from '../../lib/errors';
import { chatJson } from '../llm/client';
import type { ChatMessage } from '../llm/client';
import { costOf } from '../llm/cost';
import { getResume } from '../resume/store';
import { getGreetingPrompt, getLlmSettings } from '../settings/store';
import type { LlmSettings } from '../settings/store';

const greetingSchema = z.object({ greeting: z.string().trim().min(1).max(200) });

export interface GreetingResult {
  greeting: string;
  tokens: number;
  costUsd: number;
}

/** 岗位的最佳匹配记录（用于取招呼语）。 */
function bestMatchOf(db: Db, jobId: number): { analysis_id: string; greeting: string } | null {
  const row = db
    .prepare(
      `select analysis_id, greeting from matches
       where job_id = ? order by score desc, created_at desc limit 1`,
    )
    .get(jobId) as { analysis_id: string; greeting: string } | undefined;
  return row ?? null;
}

/** 读当前岗位已有的招呼语（没有返回空串）。 */
export function getJobGreeting(db: Db, jobId: number): string {
  return bestMatchOf(db, jobId)?.greeting ?? '';
}

/** 重新生成岗位招呼语（基于该岗位最高分那次匹配）。 */
export async function regenerateJobGreeting(db: Db, jobId: number): Promise<GreetingResult> {
  const match = bestMatchOf(db, jobId);
  if (!match) throw badRequest('这个岗位还没有匹配记录，先去「匹配工作台」跑一次');

  return generateGreeting({
    db,
    settings: getLlmSettings(db),
    analysisId: match.analysis_id,
    jobId,
  });
}

/** 给某个岗位生成一句招呼语，并写回 matches.greeting。 */
export async function generateGreeting(options: {
  db: Db;
  settings: LlmSettings;
  analysisId: string;
  jobId: number;
}): Promise<GreetingResult> {
  const { db, settings, analysisId, jobId } = options;

  const analysis = db.prepare('select resume_id from analysis where id = ?').get(analysisId) as
    | { resume_id: string }
    | undefined;
  if (!analysis) throw upstreamError(`批次 ${analysisId} 不存在`);

  const resume = getResume(db, analysis.resume_id);
  if (!resume) throw upstreamError('这个批次关联的简历已经删了，无法生成招呼语');

  const job = db
    .prepare('select title, company, salary_text, jd_text from jobs where id = ?')
    .get(jobId) as
    | { title: string; company: string; salary_text: string; jd_text: string }
    | undefined;
  if (!job) throw upstreamError(`岗位 ${jobId} 不存在`);

  const preference = getGreetingPrompt(db);

  const messages: ChatMessage[] = [
    {
      role: 'system',
      content: [
        '你在帮求职者写发给 HR 的第一句招呼语。',
        '要求：不超过 80 字；一句问候 + 一个和该岗位最相关的经历或技能 + 表达意向；语气自然、不卑不亢，不用「贵司」以外的套话。',
        preference ? `额外偏好：${preference}` : '',
        '只输出 JSON：{"greeting":"..."}',
      ]
        .filter(Boolean)
        .join('\n'),
    },
    {
      role: 'user',
      content: [
        `岗位：${job.title} @ ${job.company}（${job.salary_text || '薪资未标'}）`,
        `JD 摘要：${job.jd_text.slice(0, 1500) || '（无）'}`,
        `我的技能：${resume.skills.slice(0, 20).join('、') || '（未填）'}`,
        `我的简介：${resume.summaryMd.slice(0, 800) || '（未填）'}`,
      ].join('\n'),
    },
  ];

  // 关键：用招呼语专用温度
  const result = await chatJson({ ...settings, temperature: settings.greetingTemperature }, messages);

  let greeting: string;
  try {
    greeting = greetingSchema.parse(JSON.parse(result.content)).greeting;
  } catch {
    // 模型偶尔只回一句话：直接当招呼语用（截断兜底）
    const raw = result.content.replace(/^["'\s]+|["'\s]+$/g, '');
    if (raw.length < 4) throw upstreamError('模型的招呼语返回格式不对，请重试');
    greeting = raw.slice(0, 200);
  }

  db.prepare(
    'update matches set greeting = ? where analysis_id = ? and job_id = ?',
  ).run(greeting, analysisId, jobId);

  const tokens = result.usage.promptTokens + result.usage.completionTokens;

  return { greeting, tokens, costUsd: costOf(result.usage) };
}
