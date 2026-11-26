/** HR 聊天回复建议接口。 */

import { Router } from 'express';
import { z } from 'zod';
import { getDb } from '../db/client';
import { badRequest, notFound } from '../lib/errors';
import { generateChatReply } from '../services/chat/reply';
import {
  addChatMessage,
  analyzeChat,
  deleteChatMessage,
  listChatMessages,
} from '../services/chat/history';

export const chatRouter: Router = Router();

/** GET /api/chat/messages?jobId= —— 某岗位的聊天记录。 */
chatRouter.get('/chat/messages', (req, res) => {
  const parsed = z
    .object({ jobId: z.coerce.number().int().positive() })
    .safeParse(req.query);
  if (!parsed.success) throw badRequest('需要 jobId', parsed.error.issues);

  res.json({ ok: true, data: listChatMessages(getDb(), parsed.data.jobId) });
});

/** POST /api/chat/messages —— 追加一条聊天记录。 */
chatRouter.post('/chat/messages', (req, res) => {
  const parsed = z
    .object({
      jobId: z.number().int().positive(),
      role: z.enum(['hr', 'me']),
      content: z.string().trim().min(1).max(2000),
    })
    .safeParse(req.body);
  if (!parsed.success) throw badRequest('参数不合法', parsed.error.issues);

  res.status(201).json({
    ok: true,
    data: addChatMessage(getDb(), parsed.data.jobId, parsed.data.role, parsed.data.content),
  });
});

/** DELETE /api/chat/messages/:id */
chatRouter.delete('/chat/messages/:id', (req, res) => {
  const id = Number(req.params.id);
  if (!Number.isInteger(id) || id <= 0) throw badRequest('id 不合法');
  if (!deleteChatMessage(getDb(), id)) throw notFound('消息不存在');
  res.json({ ok: true, data: { deleted: true } });
});

/** POST /api/chat/analyze —— 分析整段聊天。 */
chatRouter.post('/chat/analyze', async (req, res) => {
  const parsed = z
    .object({ jobId: z.number().int().positive() })
    .safeParse(req.body);
  if (!parsed.success) throw badRequest('需要 { jobId }', parsed.error.issues);

  const data = await analyzeChat(getDb(), parsed.data.jobId);
  res.json({ ok: true, data });
});

/** POST /api/chat/reply —— 粘贴 HR 消息，生成 3 条回复建议。 */
chatRouter.post('/chat/reply', async (req, res) => {
  const parsed = z
    .object({
      message: z.string().trim().min(1).max(2000),
      jobId: z.number().int().positive().nullable().optional(),
      history: z
        .array(z.object({ role: z.enum(['hr', 'me']), content: z.string().max(2000) }))
        .max(50)
        .optional(),
    })
    .safeParse(req.body);
  if (!parsed.success) throw badRequest('参数不合法', parsed.error.issues);

  const result = await generateChatReply(getDb(), {
    message: parsed.data.message,
    jobId: parsed.data.jobId ?? null,
    history: parsed.data.history,
  });
  res.json({ ok: true, data: result });
});
