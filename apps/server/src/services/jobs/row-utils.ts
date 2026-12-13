/**
 * 岗位行的 JSON 列解析工具。
 *
 * 单独一个无依赖的小模块，是为了让 `mapper.ts`（行 → API 模型）和
 * `tags.ts`（派生标签写库）都能用它而不互相 import——那两个模块互相引用会成环。
 */

import type { BusinessTagEvidence, IndustryJudgement, JobBusinessTag } from '@gap/shared';
import { INDUSTRY_GUESS_OPTIONS } from '@gap/shared';
import { z } from 'zod';

const stringArraySchema = z.array(z.string());

/** JSON 数组列解析：坏了就当空数组，绝不让一条脏数据炸整个列表。 */
export function parseStringArray(raw: string): string[] {
  try {
    const parsed: unknown = JSON.parse(raw);
    const result = stringArraySchema.safeParse(parsed);
    return result.success ? result.data : [];
  } catch {
    return [];
  }
}

/** 存库格式前后带逗号，筛选 `like '%,游戏,%'` 精确匹配，「小游戏」不会串到「游戏」。 */
export function encodeTagList(tags: readonly string[]): string {
  return tags.length === 0 ? '' : `,${tags.join(',')},`;
}

/** 从库里存着的包围格式还原标签数组。 */
export function decodeTagList(raw: string): JobBusinessTag[] {
  return raw
    .split(',')
    .map((item) => item.trim())
    .filter((item): item is JobBusinessTag => item.length > 0);
}

/** 解析存库的判定依据 JSON，坏了就当空数组。 */
export function parseTagEvidence(raw: string | null | undefined): BusinessTagEvidence[] {
  if (!raw) return [];
  try {
    const parsed: unknown = JSON.parse(raw);
    if (!Array.isArray(parsed)) return [];
    return parsed.filter(
      (item): item is BusinessTagEvidence =>
        typeof item === 'object' &&
        item !== null &&
        typeof (item as BusinessTagEvidence).tag === 'string' &&
        typeof (item as BusinessTagEvidence).keyword === 'string' &&
        typeof (item as BusinessTagEvidence).snippet === 'string',
    );
  } catch {
    return [];
  }
}

/** 解析模型行业判定列；行业不在枚举里或 JSON 坏了都当没判过。 */
export function parseIndustry(raw: string | null | undefined): IndustryJudgement | null {
  if (!raw) return null;
  try {
    const parsed: unknown = JSON.parse(raw);
    if (typeof parsed !== 'object' || parsed === null) return null;

    const obj = parsed as Record<string, unknown>;
    const industry = obj.industry;
    if (typeof industry !== 'string') return null;
    if (!(INDUSTRY_GUESS_OPTIONS as readonly string[]).includes(industry)) return null;

    const rawConfidence = typeof obj.confidence === 'number' ? obj.confidence : 0;

    return {
      industry: industry as IndustryJudgement['industry'],
      confidence: Math.min(Math.max(rawConfidence, 0), 1),
      reason: typeof obj.reason === 'string' ? obj.reason : '',
      source: 'llm',
      model: typeof obj.model === 'string' ? obj.model : undefined,
      at: typeof obj.at === 'string' ? obj.at : undefined,
    };
  } catch {
    return null;
  }
}
