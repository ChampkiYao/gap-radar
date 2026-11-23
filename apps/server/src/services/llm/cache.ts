/**
 * LLM 结果缓存：同一个（模型 + prompt 版本 + 简历 + JD）只花一次钱。
 *
 * key 用 sha256：内容再长也是定长、不含敏感信息、可直接做主键。
 */

import { createHash } from 'node:crypto';
import type { LlmMatch } from '@gap/shared';
import { llmMatchSchema } from '@gap/shared';
import type { Db } from '../../db/client';

/** 生成缓存 key；各段之间用 \u0000 分隔，避免拼接歧义。 */
export function buildCacheKey(parts: string[]): string {
  return createHash('sha256').update(parts.join('\u0000')).digest('hex');
}

/** 读缓存；内容被人工改坏时返回 null（当作没命中）。 */
export function readCache(db: Db, key: string): { match: LlmMatch; tokens: number } | null {
  const row = db
    .prepare('select response_json, tokens from llm_cache where cache_key = ?')
    .get(key) as { response_json: string; tokens: number } | undefined;

  if (!row) return null;

  try {
    const parsed: unknown = JSON.parse(row.response_json);
    const result = llmMatchSchema.safeParse(parsed);
    return result.success ? { match: result.data, tokens: row.tokens } : null;
  } catch {
    return null;
  }
}

/** 写缓存（覆盖）。 */
export function writeCache(db: Db, key: string, model: string, match: LlmMatch, tokens: number): void {
  db.prepare(
    `insert into llm_cache (cache_key, model, response_json, tokens, created_at)
     values (?, ?, ?, ?, ?)
     on conflict (cache_key) do update set
       response_json = excluded.response_json,
       tokens = excluded.tokens,
       created_at = excluded.created_at`,
  ).run(key, model, JSON.stringify(match), tokens, new Date().toISOString());
}
