/**
 * 学习成本解析：内置表优先，未知技能批量问 LLM，结果落缓存。
 *
 * 为什么是「表 + LLM 兜底」而不是全问模型：
 * 常见技能（80 条）直接查表，零成本、结果稳定；表外的才调模型，且同一个技能
 * 永远只问一次（缓存 key 带技能名）。代价几乎为零，覆盖面却完整。
 */

import type { LearnCost } from '@gap/shared';
import {
  DEFAULT_LEARN_COST,
  lookupLearnCost,
  normalizeSkillName,
} from '@gap/shared';
import type { Db } from '../../db/client';
import { chatJson } from '../llm/client';
import { getLlmSettings } from '../settings/store';

/** 单次问模型最多问多少个技能（控制 prompt 长度）。 */
const BATCH_SIZE = 20;

const CACHE_PREFIX = 'learncost:v1:';

/** 读单个技能的缓存。 */
function readCostCache(db: Db, key: string): LearnCost | null {
  const row = db
    .prepare('select response_json from llm_cache where cache_key = ?')
    .get(`${CACHE_PREFIX}${key}`) as { response_json: string } | undefined;
  if (!row) return null;

  try {
    const parsed: unknown = JSON.parse(row.response_json);
    if (typeof parsed === 'object' && parsed !== null && 'cost' in parsed) {
      const cost = (parsed as { cost: unknown }).cost;
      return cost === 1 || cost === 2 || cost === 3 ? cost : null;
    }
    return null;
  } catch {
    return null;
  }
}

/** 写缓存。 */
function writeCostCache(db: Db, key: string, cost: LearnCost): void {
  db.prepare(
    `insert into llm_cache (cache_key, model, response_json, tokens, created_at)
     values (?, 'learncost', ?, 0, ?)
     on conflict (cache_key) do update set response_json = excluded.response_json,
       created_at = excluded.created_at`,
  ).run(`${CACHE_PREFIX}${key}`, JSON.stringify({ cost }), new Date().toISOString());
}

/** 解析模型返回的 {技能: 档位}。 */
function parseCosts(raw: string, batch: Array<{ key: string; display: string }>): Map<string, LearnCost> {
  const result = new Map<string, LearnCost>();
  const body = raw.trim().replace(/^```(?:json)?\s*([\s\S]*?)\s*```$/i, '$1');

  let json: unknown;
  try {
    json = JSON.parse(body);
  } catch {
    return result;
  }
  if (typeof json !== 'object' || json === null) return result;

  const entries = Object.entries(json as Record<string, unknown>);
  for (const { key, display } of batch) {
    const hit =
      entries.find(([name]) => normalizeSkillName(name) === key) ??
      entries.find(([name]) => normalizeSkillName(name) === normalizeSkillName(display));

    if (!hit) continue;
    const value = Number(hit[1]);
    if (value === 1 || value === 2 || value === 3) result.set(key, value);
  }
  return result;
}

/**
 * 同步版本：只查内置表与缓存，不调 LLM。
 *
 * 首页概览这类每次加载都要算的地方用它——为了一个未知技能去要一次模型调用不值得，
 * 缓存里有就用缓存（报告生成时写进去的），没有按默认中等成本。
 */
export function resolveLearnCostsSync(db: Db, skills: string[]): Map<string, LearnCost> {
  const resolved = new Map<string, LearnCost>();
  const seen = new Set<string>();

  for (const skill of skills) {
    const key = normalizeSkillName(skill);
    if (key.length === 0 || seen.has(key)) continue;
    seen.add(key);

    const fromTable = lookupLearnCost(skill);
    if (fromTable !== null) {
      resolved.set(key, fromTable);
      continue;
    }

    const cached = readCostCache(db, key);
    resolved.set(key, cached ?? DEFAULT_LEARN_COST);
  }

  return resolved;
}

/**
 * 批量解析技能学习成本。
 *
 * 表里有的直接给；没有的先查缓存；还没有的攒成一批问模型（失败就按默认 2）。
 */
export async function resolveLearnCosts(db: Db, skills: string[]): Promise<Map<string, LearnCost>> {
  const resolved = new Map<string, LearnCost>();
  const unknown: Array<{ key: string; display: string }> = [];
  const seen = new Set<string>();

  for (const skill of skills) {
    const key = normalizeSkillName(skill);
    if (key.length === 0 || seen.has(key)) continue;
    seen.add(key);

    const fromTable = lookupLearnCost(skill);
    if (fromTable !== null) {
      resolved.set(key, fromTable);
      continue;
    }

    const cached = readCostCache(db, key);
    if (cached !== null) {
      resolved.set(key, cached);
      continue;
    }

    unknown.push({ key, display: skill });
  }

  if (unknown.length === 0) return resolved;

  const settings = getLlmSettings(db);

  for (let index = 0; index < unknown.length; index += BATCH_SIZE) {
    const batch = unknown.slice(index, index + BATCH_SIZE);

    try {
      const result = await chatJson(
        { ...settings, temperature: 0 },
        [
          {
            role: 'system',
            content:
              '你是技术学习路径规划师。为每个技能估计「从不会到能写进简历/能面试讲清」的成本档位：' +
              '1=一周内（普通库/工具），2=一个月（框架/语言基础），3=几个月（分布式/算法/体系化）。' +
              '只输出 JSON 对象，键是技能名，值是 1/2/3 的数字，不要解释。',
          },
          { role: 'user', content: `技能列表：${batch.map((item) => item.display).join('、')}` },
        ],
        { retries: 0 },
      );

      const parsed = parseCosts(result.content, batch);
      for (const item of batch) {
        const cost = parsed.get(item.key) ?? DEFAULT_LEARN_COST;
        resolved.set(item.key, cost);
        writeCostCache(db, item.key, cost);
      }
    } catch {
      // 模型不可用不该阻塞报告：按默认中等成本，并本次不写缓存（下次还会再试）
      for (const item of batch) resolved.set(item.key, DEFAULT_LEARN_COST);
    }
  }

  return resolved;
}
