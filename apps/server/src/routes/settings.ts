/**
 * 设置接口：读写 LLM 配置 + 连通性测试。
 *
 * 安全约定：读接口永远不返回 key 原文，只返回 `apiKeySet`；
 * 写接口里 `apiKey` 省略表示「不改」，传空串也当不改，传 `"clear"` 才清空。
 */

import { Router } from 'express';
import { z } from 'zod';
import { getDb } from '../db/client';
import { badRequest } from '../lib/errors';
import { chatJson } from '../services/llm/client';
import {
  getLlmSettings,
  saveLlmSettings,
  toPublicLlmSettings,
} from '../services/settings/store';

export const settingsRouter: Router = Router();

const updateSchema = z.object({
  baseUrl: z.string().trim().min(1).max(300).optional(),
  model: z.string().trim().min(1).max(100).optional(),
  temperature: z.coerce.number().min(0).max(2).optional(),
  apiKey: z.union([z.string().max(300), z.literal('clear')]).optional(),
});

/** GET /api/settings/llm */
settingsRouter.get('/settings/llm', (_req, res) => {
  const db = getDb();
  const settings = getLlmSettings(db);
  res.json({ ok: true, data: toPublicLlmSettings(db, settings) });
});

/** PUT /api/settings/llm */
settingsRouter.put('/settings/llm', (req, res) => {
  const parsed = updateSchema.safeParse(req.body);
  if (!parsed.success) throw badRequest('设置内容不合法', parsed.error.issues);

  const db = getDb();
  const settings = saveLlmSettings(db, parsed.data);
  res.json({ ok: true, data: toPublicLlmSettings(db, settings) });
});

/** POST /api/settings/llm/test —— 真发一次最小请求，验证 key / 地址 / 模型名。 */
settingsRouter.post('/settings/llm/test', async (_req, res) => {
  const settings = getLlmSettings(getDb());
  const startedAt = Date.now();

  const result = await chatJson(
    { ...settings, temperature: 0 },
    [{ role: 'user', content: '只输出 JSON：{"ok":true}' }],
    { retries: 0 },
  );

  res.json({
    ok: true,
    data: {
      latencyMs: Date.now() - startedAt,
      model: settings.model,
      baseUrl: settings.baseUrl,
      sample: result.content.slice(0, 120),
      tokens: result.usage.promptTokens + result.usage.completionTokens,
    },
  });
});
