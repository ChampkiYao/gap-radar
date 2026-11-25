/**
 * 设置接口：读写 LLM 配置 + 连通性测试。
 *
 * 安全约定：读接口永远不返回 key 原文，只返回 `apiKeySet`；
 * 写接口里 `apiKey` 省略表示「不改」，传空串也当不改，传 `"clear"` 才清空。
 */

import { Router } from 'express';
import { z } from 'zod';
import { getDb } from '../db/client';
import { badRequest, upstreamError } from '../lib/errors';
import { chatJson } from '../services/llm/client';
import {
  getDailyBrief,
  getDailySettings,
  runDailyNow,
  saveDailySettings,
} from '../services/daily/scheduler';
import {
  getNightlySettings,
  runNightly,
  saveNightlySettings,
} from '../services/nightly/scheduler';
import {
  getGreetingPrompt,
  getLlmSettings,
  getProfileSettings,
  saveGreetingPrompt,
  saveLlmSettings,
  saveProfileSettings,
  toPublicLlmSettings,
} from '../services/settings/store';

export const settingsRouter: Router = Router();

const updateSchema = z.object({
  baseUrl: z.string().trim().min(1).max(300).optional(),
  model: z.string().trim().min(1).max(100).optional(),
  temperature: z.coerce.number().min(0).max(2).optional(),
  greetingTemperature: z.coerce.number().min(0).max(2).optional(),
  reasoningEffort: z.enum(['', 'low', 'medium', 'high', 'max']).optional(),
  apiKey: z.union([z.string().max(300), z.literal('clear')]).optional(),
});

const modelListSchema = z.object({
  data: z.array(
    z.object({
      id: z.string(),
      name: z.string().optional(),
      context_window: z.number().optional(),
      effort: z
        .object({
          supported_levels: z.array(z.string()).optional(),
          default_level: z.string().optional(),
        })
        .optional(),
    }),
  ),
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

/** GET /api/settings/llm/models —— 从服务商拉真实可用模型列表。 */
settingsRouter.get('/settings/llm/models', async (_req, res) => {
  const settings = getLlmSettings(getDb());
  const url = `${settings.baseUrl.replace(/\/+$/, '')}/models`;

  const response = await fetch(url, {
    headers: { Authorization: `Bearer ${settings.apiKey}` },
    signal: AbortSignal.timeout(10_000),
  }).catch(() => null);

  if (!response || !response.ok) {
    throw upstreamError(
      `拉模型列表失败（HTTP ${response?.status ?? '网络错误'}）：检查接口地址与 Key`,
    );
  }

  const payload: unknown = await response.json().catch(() => null);
  const parsed = modelListSchema.safeParse(payload);
  if (!parsed.success) throw upstreamError('模型列表格式不认识');

  res.json({
    ok: true,
    data: parsed.data.data.map((model) => ({
      id: model.id,
      name: model.name ?? model.id,
      contextWindow: model.context_window ?? null,
      effortLevels: model.effort?.supported_levels ?? [],
      defaultEffort: model.effort?.default_level ?? null,
    })),
  });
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

const dailySchema = z.object({
  enabled: z.boolean().optional(),
  time: z
    .string()
    .regex(/^\d{2}:\d{2}$/, '时间格式应为 HH:mm')
    .optional(),
  keyword: z.string().trim().min(1).max(50).optional(),
  city: z.string().trim().min(1).max(50).optional(),
  maxPages: z.coerce.number().int().min(1).max(10).optional(),
  match: z.boolean().optional(),
});

/** GET /api/settings/daily —— 每日自动采集配置。 */
settingsRouter.get('/settings/daily', (_req, res) => {
  res.json({ ok: true, data: getDailySettings(getDb()) });
});

/** PUT /api/settings/daily */
settingsRouter.put('/settings/daily', (req, res) => {
  const parsed = dailySchema.safeParse(req.body);
  if (!parsed.success) throw badRequest('每日采集配置不合法', parsed.error.issues);

  res.json({ ok: true, data: saveDailySettings(getDb(), parsed.data) });
});

/** GET /api/daily/brief —— 今日简报。 */
settingsRouter.get('/daily/brief', (_req, res) => {
  res.json({ ok: true, data: getDailyBrief(getDb()) });
});

/** POST /api/daily/run —— 立即跑一次（手动触发，不受开关限制）。 */
settingsRouter.post('/daily/run', async (_req, res) => {
  const message = await runDailyNow(getDb());
  res.json({ ok: true, data: { message } });
});

/** GET /api/settings/profile —— 求职方向。 */
settingsRouter.get('/settings/profile', (_req, res) => {
  res.json({ ok: true, data: getProfileSettings(getDb()) });
});

/** PUT /api/settings/profile */
settingsRouter.put('/settings/profile', (req, res) => {
  const parsed = z.object({ targetDirections: z.string().max(100) }).safeParse(req.body);
  if (!parsed.success) throw badRequest('targetDirections 不合法', parsed.error.issues);

  res.json({ ok: true, data: saveProfileSettings(getDb(), parsed.data.targetDirections) });
});

const nightlySchema = z.object({
  enabled: z.boolean().optional(),
  time: z
    .string()
    .regex(/^\d{2}:\d{2}$/, '时间格式应为 HH:mm')
    .optional(),
  catchUpUntil: z
    .string()
    .regex(/^\d{2}:\d{2}$/, '时间格式应为 HH:mm')
    .optional(),
  matchUnmatched: z.boolean().optional(),
  gapReports: z.boolean().optional(),
  interviewGuides: z.boolean().optional(),
  maxGuides: z.coerce.number().int().min(1).max(20).optional(),
});

/** GET /api/settings/nightly —— 夜间省钱任务配置。 */
settingsRouter.get('/settings/nightly', (_req, res) => {
  res.json({ ok: true, data: getNightlySettings(getDb()) });
});

/** PUT /api/settings/nightly */
settingsRouter.put('/settings/nightly', (req, res) => {
  const parsed = nightlySchema.safeParse(req.body);
  if (!parsed.success) throw badRequest('夜间任务配置不合法', parsed.error.issues);

  res.json({ ok: true, data: saveNightlySettings(getDb(), parsed.data) });
});

/** POST /api/nightly/run —— 立即跑一轮（手动触发，不受开关限制）。 */
settingsRouter.post('/nightly/run', async (_req, res) => {
  const message = await runNightly(getDb());
  res.json({ ok: true, data: { message } });
});

/** GET /api/settings/greeting —— 自定义招呼语提示词。 */settingsRouter.get('/settings/greeting', (_req, res) => {
  res.json({ ok: true, data: { prompt: getGreetingPrompt(getDb()) } });
});

/** PUT /api/settings/greeting —— 保存提示词（空串恢复默认）。 */
settingsRouter.put('/settings/greeting', (req, res) => {
  const schema = z.object({ prompt: z.string().max(1000) });
  const parsed = schema.safeParse(req.body);
  if (!parsed.success) throw badRequest('prompt 必须是 1000 字以内的字符串', parsed.error.issues);

  res.json({ ok: true, data: { prompt: saveGreetingPrompt(getDb(), parsed.data.prompt) } });
});
