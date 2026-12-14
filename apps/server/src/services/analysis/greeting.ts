/**
 * 招呼语单独生成：和匹配打分分开调模型。
 *
 * 为什么单独：
 * - 打分要稳定（temperature 0.2），否则同一岗位两次分数会飘；
 * - 招呼语是文案，温度高一点更自然（默认 0.6）。
 *
 * 按需生成：只在用户点「生成/重新生成」时花钱，不增加批量匹配的成本。
 *
 * 文案口径（2026-12）：BOSS 直聘的 HR 在消息列表里只看得到开头一小段，
 * 套话会直接吃掉这段黄金位置。所以要求开头 13 个字内是硬信息（年限/技术栈/对口项目），
 * 禁止「很感兴趣」「期待进一步沟通」这类句式；生成后再用词表兜底检查一次。
 */

import { z } from 'zod';
import type { Db } from '../../db/client';
import { badRequest, upstreamError } from '../../lib/errors';
import { chatJson } from '../llm/client';
import type { ChatMessage, ChatUsage } from '../llm/client';
import { costOf } from '../llm/cost';
import { decodeTagList } from '../jobs/row-utils';
import { getResume } from '../resume/store';
import { getGreetingPrompt, getLlmSettings } from '../settings/store';
import type { LlmSettings } from '../settings/store';

const greetingSchema = z.object({ greeting: z.string().trim().min(1).max(200) });

export interface GreetingResult {
  greeting: string;
  tokens: number;
  costUsd: number;
}

/** 招呼语里不允许出现的套话句式；命中就用模型重写一次。 */
const GREETING_CLICHES = [
  '很感兴趣',
  '感兴趣',
  '期待进一步',
  '期待与您',
  '期待您的',
  '期待回复',
  '非常荣幸',
  '很荣幸',
  '希望能有机会',
  '希望有机会',
  '感谢您抽出时间',
  '感谢您的时间',
];

/** 命中哪句套话；全干净返回 null。 */
export function findGreetingCliche(text: string): string | null {
  return GREETING_CLICHES.find((item) => text.includes(item)) ?? null;
}

/** 招呼语 prompt 的核心口径；改这里就改所有生成。 */
const SYSTEM_PROMPT = [
  '你在帮求职者写发给 HR 的第一句招呼语（BOSS 直聘）。',
  '硬性要求：',
  '1. 开头前 13 个字内必须是硬信息（年限、核心技术栈、或与该岗位直接相关的项目/成果），不要用「您好」「我是」开头。',
  '2. 禁止套话与空话：「我对这个岗位很感兴趣」「很感兴趣」「期待进一步沟通」「期待您的回复」「非常荣幸」等一律不要。',
  '3. 全文不超过 80 字，一句话说完；点出一个 JD 里的具体业务/技术关键词，证明你看过这个岗位。',
  '4. 语气自然、不卑不亢，可以称呼「贵司」，但不要堆客套话。',
  '5. 不要编造简历里没有的经历、数字或技能。',
  '',
  '好例子：「3年前端，Vue3+Vite，做过跨境电商多语言官网，和贵司独立站方向一致，想聊聊。」',
  '差例子：「您好，我对这个岗位很感兴趣，期待与您进一步沟通。」',
  '只输出 JSON：{"greeting":"..."}',
].join('\n');

/** 构造发给模型的 messages（拆出来便于单测，不真正调用）。 */
export function buildGreetingMessages(input: {
  title: string;
  company: string;
  salaryText: string;
  jdText: string;
  tags: string[];
  skills: string[];
  summaryMd: string;
  preference: string;
}): ChatMessage[] {
  return [
    {
      role: 'system',
      content: [SYSTEM_PROMPT, input.preference ? `额外偏好：${input.preference}` : '']
        .filter(Boolean)
        .join('\n'),
    },
    {
      role: 'user',
      content: [
        `岗位：${input.title} @ ${input.company}（${input.salaryText || '薪资未标'}）`,
        `岗位标签：${input.tags.join('、') || '（无）'}`,
        `JD 摘要：${input.jdText.slice(0, 1500) || '（无）'}`,
        `我的技能：${input.skills.slice(0, 20).join('、') || '（未填）'}`,
        `我的简介：${input.summaryMd.slice(0, 800) || '（未填）'}`,
      ].join('\n'),
    },
  ];
}

/** 解析模型返回；模型偶尔只回一句话，直接当招呼语用（截断兜底）。 */
function parseGreetingContent(content: string): string {
  try {
    return greetingSchema.parse(JSON.parse(content)).greeting;
  } catch {
    const raw = content.replace(/^["'\s]+|["'\s]+$/g, '');
    if (raw.length < 4) throw upstreamError('模型的招呼语返回格式不对，请重试');
    return raw.slice(0, 200);
  }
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
    .prepare('select title, company, salary_text, jd_text, business_tags from jobs where id = ?')
    .get(jobId) as
    | {
        title: string;
        company: string;
        salary_text: string;
        jd_text: string;
        business_tags: string;
      }
    | undefined;
  if (!job) throw upstreamError(`岗位 ${jobId} 不存在`);

  const preference = getGreetingPrompt(db);

  const messages = buildGreetingMessages({
    title: job.title,
    company: job.company,
    salaryText: job.salary_text,
    jdText: job.jd_text,
    tags: decodeTagList(job.business_tags ?? ''),
    skills: resume.skills,
    summaryMd: resume.summaryMd,
    preference,
  });

  // 关键：用招呼语专用温度
  const temperature = settings.greetingTemperature;
  const first = await chatJson({ ...settings, temperature }, messages);
  let content = first.content;
  let usage: ChatUsage = first.usage;

  // 兜底：prompt 不保证模型不写套话，命中就让它重写一次（只重写一次，不无限循环）
  const cliche = findGreetingCliche(parseGreetingContent(content));
  if (cliche) {
    const second = await chatJson({ ...settings, temperature }, [
      ...messages,
      { role: 'assistant', content },
      {
        role: 'user',
        content: `上一句里有套话「${cliche}」，不符合要求。按同样的要求重写：开头 13 个字内就是硬信息，不要任何套话，只输出 JSON。`,
      },
    ]);
    content = second.content;
    usage = {
      promptTokens: usage.promptTokens + second.usage.promptTokens,
      completionTokens: usage.completionTokens + second.usage.completionTokens,
    };
  }

  const greeting = parseGreetingContent(content);

  db.prepare(
    'update matches set greeting = ? where analysis_id = ? and job_id = ?',
  ).run(greeting, analysisId, jobId);

  const tokens = usage.promptTokens + usage.completionTokens;

  return { greeting, tokens, costUsd: costOf(usage) };
}
