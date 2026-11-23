/**
 * LLM 输出解析：模型偶尔会包 ```json 代码块，或者多写一句解释。
 * 这里负责剥壳 + zod 校验，校验失败把「差在哪」抛给上层去重试。
 */

import { llmMatchSchema } from '@gap/shared';
import type { LlmMatch } from '@gap/shared';

/** 去掉 markdown 代码块围栏，只留 JSON 主体。 */
export function stripCodeFence(raw: string): string {
  const trimmed = raw.trim();
  const fenced = /^```(?:json)?\s*([\s\S]*?)\s*```$/i.exec(trimmed);
  return fenced?.[1]?.trim() ?? trimmed;
}

/**
 * 解析并校验成 `LlmMatch`。
 *
 * 抛错信息会回灌给模型做一次修复重试，所以要写人话：
 * 「scores.skill 必须是 0-100 的数字」比「invalid_type」有用。
 */
export function parseLlmMatch(raw: string): LlmMatch {
  const body = stripCodeFence(raw);

  let json: unknown;
  try {
    json = JSON.parse(body);
  } catch {
    throw new Error('输出不是合法 JSON');
  }

  const result = llmMatchSchema.safeParse(json);
  if (!result.success) {
    const first = result.error.issues[0];
    const path = first?.path.join('.') || '(root)';
    throw new Error(`字段 ${path} 不符合要求：${first?.message ?? '格式错误'}`);
  }

  return result.data;
}

/** 修复重试时追加的提示。 */
export function buildRepairMessage(previousRaw: string, error: string): string {
  return `你上一次的输出无法解析（${error}）。请严格只输出一个 JSON 对象，字段为 scores{skill,experience,business,hard}、matchedSkills、missingSkills、verdict、pros、cons、advice，数值范围 0-100。上一次输出片段：${previousRaw.slice(0, 200)}`;
}
