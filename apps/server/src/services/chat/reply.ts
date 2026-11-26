/**
 * HR 聊天回复建议：粘贴 HR 消息，生成 3 条可直接发送的中文回复。
 *
 * 不做自动发送、不接 BOSS 私信接口——只做「粘贴 → 建议 → 复制」，
 * 既避开平台风控，也保证发出去的话由人来确认。
 */

import type { ChatReplyResult } from '@gap/shared';
import { z } from 'zod';
import type { Db } from '../../db/client';
import { badRequest } from '../../lib/errors';
import { chatJson } from '../llm/client';
import { getJob } from '../jobs/query';
import { getActiveResume } from '../resume/store';
import { getLlmSettings } from '../settings/store';

const SYSTEM_PROMPT = `你是求职者的聊天助手。HR 在招聘软件上发来消息，请给 3 条可以直接发送的中文回复。

只输出 JSON：
{
  "replies": [
    { "tone": "稳妥", "text": "回复内容" },
    { "tone": "积极", "text": "回复内容" },
    { "tone": "简洁", "text": "回复内容" }
  ],
  "tips": ["回复时要注意的 2~3 条提醒"]
}

规则：
- 三条回复语义可以不同，但都不能承诺具体薪资、到岗时间、面试时间（除非 HR 已明确）。
- 不编造候选人经历；提到的项目/技能必须来自简历。
- 中文、口语化，每条 40~120 字，别写成邮件。
- 如果 HR 在问期望薪资，先用「想先了解岗位的薪资区间和级别」反问，不直接报数字。
- 如果 HR 在约面试，给出可选的 1~2 个时间段，不要只回「好的」。
- 只输出 JSON，不要代码块。`;

const replySchema = z.object({
  replies: z
    .array(
      z.object({
        tone: z.string().max(20),
        text: z.string().min(1).max(300),
      }),
    )
    .min(1)
    .max(3),
  tips: z.array(z.string()).max(5).default([]),
});

function stripFence(raw: string): string {
  const trimmed = raw.trim();
  const fenced = /^```(?:json)?\s*([\s\S]*?)\s*```$/i.exec(trimmed);
  return fenced?.[1]?.trim() ?? trimmed;
}

/** 生成回复建议。`jobId` 可选：带上岗位信息会更贴 JD。 */
export async function generateChatReply(
  db: Db,
  input: {
    message: string;
    jobId?: number | null;
    history?: Array<{ role: 'hr' | 'me'; content: string }>;
  },
): Promise<ChatReplyResult> {
  const message = input.message.trim();
  if (message.length === 0) throw badRequest('先把 HR 的消息粘进来');

  const settings = getLlmSettings(db);
  const resume = getActiveResume(db);

  const job = input.jobId ? getJob(db, input.jobId) : null;
  const jobText = job
    ? [`岗位：${job.title}`, `公司：${job.company}`, `薪资：${job.salaryText || '未标'}`, `JD：${job.jdText.slice(0, 1200)}`].join(
        '\n',
      )
    : '（没有关联岗位）';

  const resumeText = resume
    ? [
        `年限：${resume.years ?? '未知'} 年`,
        `技能：${resume.skills.join('、') || '未填'}`,
        `简介：${resume.summaryMd.slice(0, 600) || '未填'}`,
      ].join('\n')
    : '（没有启用简历）';

  const result = await chatJson(settings, [
    { role: 'system', content: SYSTEM_PROMPT },
    {
      role: 'user',
      content: [
        `===== HR 的消息 =====\n${message}`,
        input.history && input.history.length > 0
          ? `===== 之前的聊天 =====\n${input.history
              .slice(-20)
              .map((item) => `${item.role === 'hr' ? 'HR' : '我'}：${item.content}`)
              .join('\n')}`
          : '',
        `===== 岗位 =====\n${jobText}`,
        `===== 我的简历 =====\n${resumeText}`,
      ]
        .filter(Boolean)
        .join('\n\n'),
    },
  ]);

  let json: unknown;
  try {
    json = JSON.parse(stripFence(result.content));
  } catch {
    throw badRequest('模型输出不是合法 JSON，重试一次');
  }

  const parsed = replySchema.safeParse(json);
  if (!parsed.success) throw badRequest('模型输出字段不符合要求，重试一次');

  return parsed.data;
}
