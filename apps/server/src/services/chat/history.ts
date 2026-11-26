/**
 * HR 聊天记录：按岗位保存「HR 说的」和「我回的」，与 AI 建议分开。
 *  - 聊天是事实，建议是草稿；
 *  - AI 分析基于整段记录，而不是单条消息。
 */

import type { ChatAnalysis, ChatMessage } from '@gap/shared';
import { z } from 'zod';
import type { Db } from '../../db/client';
import { badRequest, notFound } from '../../lib/errors';
import { getJob } from '../jobs/query';
import { chatJson } from '../llm/client';
import { getActiveResume } from '../resume/store';
import { getLlmSettings } from '../settings/store';

interface ChatRow {
  id: number;
  job_id: number;
  role: string;
  content: string;
  created_at: string;
}

function mapRow(row: ChatRow): ChatMessage {
  return {
    id: row.id,
    jobId: row.job_id,
    role: row.role === 'me' ? 'me' : 'hr',
    content: row.content,
    createdAt: row.created_at,
  };
}

export function listChatMessages(db: Db, jobId: number): ChatMessage[] {
  const rows = db
    .prepare('select * from chat_messages where job_id = ? order by created_at asc, id asc')
    .all(jobId) as unknown as ChatRow[];
  return rows.map(mapRow);
}

export function addChatMessage(
  db: Db,
  jobId: number,
  role: 'hr' | 'me',
  content: string,
): ChatMessage {
  const job = db.prepare('select id from jobs where id = ?').get(jobId);
  if (!job) throw notFound(`岗位 ${jobId} 不存在`);

  const now = new Date().toISOString();
  const result = db
    .prepare('insert into chat_messages (job_id, role, content, created_at) values (?, ?, ?, ?)')
    .run(jobId, role, content.trim(), now);

  const row = db
    .prepare('select * from chat_messages where id = ?')
    .get(result.lastInsertRowid) as ChatRow;
  return mapRow(row);
}

export function deleteChatMessage(db: Db, id: number): boolean {
  return db.prepare('delete from chat_messages where id = ?').run(id).changes > 0;
}

const analysisSchema = z.object({
  summary: z.string().max(300),
  signals: z.array(z.string()).max(8).default([]),
  nextActions: z.array(z.string()).max(8).default([]),
  suggestedReply: z.string().max(400).default(''),
});

const ANALYSIS_PROMPT = `你是求职者的聊天分析师。根据 HR 与候选人的完整聊天记录，分析意图并给出下一步。

只输出 JSON：
{
  "summary": "这段对话现在处于什么阶段、HR 最关心什么（80 字内）",
  "signals": ["从 HR 措辞里读出的信号，例如急招/在比价/流程慢/岗位可能改方向"],
  "nextActions": ["候选人接下来该做的 2~4 个动作，按优先级"],
  "suggestedReply": "如果现在要回一句，最稳妥的回复（80 字内）"
}

规则：
- 只依据聊天记录和岗位信息，不脑补；
- 不承诺薪资/到岗时间；
- 只输出 JSON，不要代码块。`;

function stripFence(raw: string): string {
  const trimmed = raw.trim();
  const fenced = /^```(?:json)?\s*([\s\S]*?)\s*```$/i.exec(trimmed);
  return fenced?.[1]?.trim() ?? trimmed;
}

/** 分析整段聊天。 */
export async function analyzeChat(db: Db, jobId: number): Promise<ChatAnalysis> {
  const messages = listChatMessages(db, jobId);
  if (messages.length === 0) throw badRequest('这个岗位还没有聊天记录，先加几条');

  const job = getJob(db, jobId);
  if (!job) throw notFound(`岗位 ${jobId} 不存在`);

  const resume = getActiveResume(db);
  const history = messages
    .map((item) => `${item.role === 'hr' ? 'HR' : '我'}：${item.content}`)
    .join('\n');

  const result = await chatJson(getLlmSettings(db), [
    { role: 'system', content: ANALYSIS_PROMPT },
    {
      role: 'user',
      content: [
        `===== 岗位 =====\n${job.title} · ${job.company} · ${job.salaryText || '薪资未标'}`,
        `===== 我的简历 =====\n${resume ? resume.skills.join('、') || '未填' : '未填'}`,
        `===== 聊天记录 =====\n${history.slice(-4000)}`,
      ].join('\n\n'),
    },
  ]);

  let json: unknown;
  try {
    json = JSON.parse(stripFence(result.content));
  } catch {
    throw badRequest('模型输出不是合法 JSON，重试一次');
  }

  const parsed = analysisSchema.safeParse(json);
  if (!parsed.success) throw badRequest('模型输出字段不符合要求，重试一次');
  return parsed.data;
}
