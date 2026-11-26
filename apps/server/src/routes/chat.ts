/** HR 聊天回复建议接口。 */

import { Router } from 'express';
import { z } from 'zod';
import { getDb } from '../db/client';
import { badRequest } from '../lib/errors';
import { generateChatReply } from '../services/chat/reply';

export const chatRouter: Router = Router();

/** POST /api/chat/reply —— 粘贴 HR 消息，生成 3 条回复建议。 */
chatRouter.post('/chat/reply', async (req, res) => {
  const parsed = z
    .object({
      message: z.string().trim().min(1).max(2000),
      jobId: z.number().int().positive().nullable().optional(),
    })
    .safeParse(req.body);
  if (!parsed.success) throw badRequest('参数不合法', parsed.error.issues);

  const result = await generateChatReply(getDb(), {
    message: parsed.data.message,
    jobId: parsed.data.jobId ?? null,
  });
  res.json({ ok: true, data: result });
});
