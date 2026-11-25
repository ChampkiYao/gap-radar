/**
 * LLM 设置接口封装。
 *
 * 注意：响应里没有 key 原文，只有 apiKeySet；保存时传空字符串表示「不改」。
 */

import type {
  DailyBrief,
  DailySettings,
  LlmModelInfo,
  LlmSettingsPublic,
  NightlySettings,
  ProfileSettings,
} from '@gap/shared';
import { get, post, request } from './client';

/** 连通性测试结果。 */
export interface LlmTestResult {
  latencyMs: number;
  model: string;
  baseUrl: string;
  sample: string;
  tokens: number;
}

/** 读取当前配置。 */
export function fetchLlmSettings(): Promise<LlmSettingsPublic> {
  return get<LlmSettingsPublic>('/settings/llm');
}

/** 服务商真实可用的模型列表。 */
export function fetchLlmModels(): Promise<LlmModelInfo[]> {
  return get<LlmModelInfo[]>('/settings/llm/models');
}

/** 保存配置；apiKey 传 'clear' 表示清空。 */
export function saveLlmSettings(patch: {
  baseUrl?: string;
  model?: string;
  temperature?: number;
  greetingTemperature?: number;
  reasoningEffort?: '' | 'low' | 'medium' | 'high' | 'max';
  apiKey?: string | 'clear';
}): Promise<LlmSettingsPublic> {
  return request<LlmSettingsPublic>('/settings/llm', {
    method: 'PUT',
    body: JSON.stringify(patch),
  });
}

/** 真发一次最小请求验证 key。 */
export function testLlm(): Promise<LlmTestResult> {
  return post<LlmTestResult>('/settings/llm/test', {});
}

/** 求职方向。 */
export function fetchProfileSettings(): Promise<ProfileSettings> {
  return get<ProfileSettings>('/settings/profile');
}

export function saveProfileSettings(targetDirections: string): Promise<ProfileSettings> {
  return request<ProfileSettings>('/settings/profile', {
    method: 'PUT',
    body: JSON.stringify({ targetDirections }),
  });
}

/** 自定义招呼语提示词。 */
export function fetchGreetingPrompt(): Promise<{ prompt: string }> {
  return get<{ prompt: string }>('/settings/greeting');
}

/** 每日自动采集配置。 */
export function fetchDailySettings(): Promise<DailySettings> {
  return get<DailySettings>('/settings/daily');
}

export function saveDailySettings(patch: Partial<DailySettings>): Promise<DailySettings> {
  return request<DailySettings>('/settings/daily', {
    method: 'PUT',
    body: JSON.stringify(patch),
  });
}

/** 今日简报。 */
export function fetchDailyBrief(): Promise<DailyBrief> {
  return get<DailyBrief>('/daily/brief');
}

/** 立即跑一次（手动触发）。 */
export function runDaily(): Promise<{ message: string }> {
  return post<{ message: string }>('/daily/run', {});
}

/** 夜间省钱任务。 */
export function fetchNightlySettings(): Promise<NightlySettings> {
  return get<NightlySettings>('/settings/nightly');
}

export function saveNightlySettings(patch: Partial<NightlySettings>): Promise<NightlySettings> {
  return request<NightlySettings>('/settings/nightly', {
    method: 'PUT',
    body: JSON.stringify(patch),
  });
}

export function runNightly(): Promise<{ message: string }> {
  return post<{ message: string }>('/nightly/run', {});
}

export function saveGreetingPrompt(prompt: string): Promise<{ prompt: string }> {
  return request<{ prompt: string }>('/settings/greeting', {
    method: 'PUT',
    body: JSON.stringify({ prompt }),
  });
}
