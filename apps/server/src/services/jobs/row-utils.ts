/**
 * 岗位行的 JSON 列解析工具。
 *
 * 单独一个无依赖的小模块，是为了让 `mapper.ts`（行 → API 模型）和
 * `tags.ts`（派生标签写库）都能用它而不互相 import——那两个模块互相引用会成环。
 */

import type { BusinessTagEvidence, JobBusinessTag } from '@gap/shared';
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
