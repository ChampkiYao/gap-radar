/**
 * 运行配置存取：现在是 LLM 配置，以后可加采集参数等。
 *
 * 为什么存库里而不是只读 .env：页面上能改、改完立即生效、不用重启；
 * `.env` 仍然作为「没配过时的默认值」，两者取并集。
 */

import type { Db } from '../../db/client';
import type { LlmSettingsPublic } from '@gap/shared';
import { env } from '../../env';
import { z } from 'zod';

/** 设置项 key。 */
const LLM_SETTINGS_KEY = 'llm';
const GREETING_SETTINGS_KEY = 'greeting';

/** 库里存的结构（允许部分字段，缺的用 env 补）。 */
const storedSchema = z.object({
  baseUrl: z.string().optional(),
  model: z.string().optional(),
  apiKey: z.string().optional(),
  temperature: z.number().min(0).max(2).optional(),
  greetingTemperature: z.number().min(0).max(2).optional(),
  reasoningEffort: z.enum(['', 'low', 'medium', 'high', 'max']).optional(),
});

type StoredLlmSettings = z.infer<typeof storedSchema>;

/** 生效配置（已与 env 合并）。 */
export interface LlmSettings {
  baseUrl: string;
  model: string;
  apiKey: string;
  temperature: number;
  greetingTemperature: number;
  reasoningEffort: '' | 'low' | 'medium' | 'high' | 'max';
  timeoutMs: number;
}

/** 能安全返回给前端的形态：key 只报「有没有配」。 */
export type PublicLlmSettings = LlmSettingsPublic;

/** 读取库里的部分配置；没有或坏了都当空对象。 */
function readStored(db: Db): StoredLlmSettings {
  const row = db.prepare('select value from app_settings where key = ?').get(LLM_SETTINGS_KEY) as
    | { value: string }
    | undefined;
  if (!row) return {};

  try {
    const parsed: unknown = JSON.parse(row.value);
    const result = storedSchema.safeParse(parsed);
    return result.success ? result.data : {};
  } catch {
    return {};
  }
}

/** 合并顺序：库 > env > 代码默认。 */
export function getLlmSettings(db: Db): LlmSettings {
  const stored = readStored(db);

  return {
    baseUrl: stored.baseUrl?.trim() || env.LLM_BASE_URL,
    model: stored.model?.trim() || env.LLM_MODEL,
    apiKey: stored.apiKey?.trim() || env.LLM_API_KEY,
    temperature: stored.temperature ?? env.LLM_TEMPERATURE,
    greetingTemperature: stored.greetingTemperature ?? env.LLM_GREETING_TEMPERATURE,
    reasoningEffort: stored.reasoningEffort ?? env.LLM_REASONING_EFFORT,
    timeoutMs: env.LLM_TIMEOUT_MS,
  };
}

/**
 * 更新配置：只覆盖传入的字段。
 *
 * `apiKey` 传空字符串表示「不改」，传 `clear` 表示清空——
 * 避免用户只改模型名时把 key 冲掉。
 */
export function saveLlmSettings(
  db: Db,
  patch: {
    baseUrl?: string;
    model?: string;
    temperature?: number;
    greetingTemperature?: number;
    reasoningEffort?: '' | 'low' | 'medium' | 'high' | 'max';
    apiKey?: string | 'clear';
  },
): LlmSettings {
  const stored = readStored(db);
  const next: StoredLlmSettings = { ...stored };

  if (patch.baseUrl !== undefined) next.baseUrl = patch.baseUrl.trim();
  if (patch.model !== undefined) next.model = patch.model.trim();
  if (patch.temperature !== undefined) next.temperature = patch.temperature;
  if (patch.greetingTemperature !== undefined) next.greetingTemperature = patch.greetingTemperature;
  if (patch.reasoningEffort !== undefined) next.reasoningEffort = patch.reasoningEffort;

  if (patch.apiKey === 'clear') {
    delete next.apiKey;
  } else if (typeof patch.apiKey === 'string' && patch.apiKey.trim().length > 0) {
    next.apiKey = patch.apiKey.trim();
  }

  db.prepare(
    `insert into app_settings (key, value, updated_at) values (?, ?, ?)
     on conflict (key) do update set value = excluded.value, updated_at = excluded.updated_at`,
  ).run(LLM_SETTINGS_KEY, JSON.stringify(next), new Date().toISOString());

  return getLlmSettings(db);
}

/** 转成前端可见形态。 */
export function toPublicLlmSettings(db: Db, settings: LlmSettings): PublicLlmSettings {
  const stored = readStored(db);
  const hasStoredKey = Boolean(stored.apiKey?.trim());
  const hasEnvKey = env.LLM_API_KEY.trim().length > 0;

  return {
    baseUrl: settings.baseUrl,
    model: settings.model,
    temperature: settings.temperature,
    greetingTemperature: settings.greetingTemperature,
    reasoningEffort: settings.reasoningEffort,
    apiKeySet: settings.apiKey.trim().length > 0,
    apiKeySource: hasStoredKey ? 'db' : hasEnvKey ? 'env' : 'none',
  };
}

/** 自定义招呼语提示词（追加到系统提示后面）。 */
export function getGreetingPrompt(db: Db): string {
  const row = db
    .prepare('select value from app_settings where key = ?')
    .get(GREETING_SETTINGS_KEY) as { value: string } | undefined;
  if (!row) return '';

  try {
    const parsed: unknown = JSON.parse(row.value);
    if (typeof parsed === 'object' && parsed !== null && 'prompt' in parsed) {
      const prompt = (parsed as { prompt: unknown }).prompt;
      return typeof prompt === 'string' ? prompt.trim() : '';
    }
  } catch {
    return '';
  }
  return '';
}

/** 保存招呼语提示词（空串恢复默认风格）。 */
export function saveGreetingPrompt(db: Db, prompt: string): string {
  const value = prompt.trim().slice(0, 1000);
  db.prepare(
    `insert into app_settings (key, value, updated_at) values (?, ?, ?)
     on conflict (key) do update set value = excluded.value, updated_at = excluded.updated_at`,
  ).run(GREETING_SETTINGS_KEY, JSON.stringify({ prompt: value }), new Date().toISOString());
  return value;
}

/** 求职方向：缺口/整理/薪资/简历改写的默认过滤条件。 */
const PROFILE_SETTINGS_KEY = 'profile';

export function getProfileSettings(db: Db): { targetDirections: string } {
  const row = db
    .prepare('select value from app_settings where key = ?')
    .get(PROFILE_SETTINGS_KEY) as { value: string } | undefined;

  if (!row) return { targetDirections: '' };

  try {
    const parsed: unknown = JSON.parse(row.value);
    if (typeof parsed === 'object' && parsed !== null) {
      const value = (parsed as Record<string, unknown>)['targetDirections'];
      return { targetDirections: typeof value === 'string' ? value.trim() : '' };
    }
  } catch {
    // 坏数据按未配置处理
  }

  return { targetDirections: '' };
}

export function saveProfileSettings(db: Db, targetDirections: string): { targetDirections: string } {
  const value = targetDirections.trim().slice(0, 100);

  db.prepare(
    `insert into app_settings (key, value, updated_at) values (?, ?, ?)
     on conflict (key) do update set value = excluded.value, updated_at = excluded.updated_at`,
  ).run(PROFILE_SETTINGS_KEY, JSON.stringify({ targetDirections: value }), new Date().toISOString());

  return { targetDirections: value };
}
