/**
 * 行业判定批量补齐：本地规则判不出标签的岗位，交给模型从 JD 猜一个行业。
 *
 * 为什么不塞进匹配：匹配会带上简历，改 prompt 就得让 664 条缓存全部失效重跑（约 $0.78）。
 * 这里独立成一条流程：只处理「规则判不出标签 + 还没判过」的岗位，按 JD 哈希缓存，
 * 同一个 JD 永远只问一次模型；失败不写库，下次还会再试。
 *
 * 定位要诚实：模型读的仍然只是 JD，输出的是「这个岗位看起来在什么行业」，
 * 不是「这家公司工商登记是什么行业」。所以它带置信度和依据，置信度不够不进筛选。
 */

import { createHash } from 'node:crypto';
import type { IndustryGuess, IndustryJudgement } from '@gap/shared';
import { INDUSTRY_GUESS_OPTIONS } from '@gap/shared';
import type { Db } from '../../db/client';
import { syncJobTags } from '../jobs/tags';
import { chatJson } from '../llm/client';
import { costOf, totalTokens } from '../llm/cost';
import { getLlmSettings } from '../settings/store';

/** 一次问模型多少个岗位：太小浪费指令 token，太大容易截断输出。 */
const BATCH_SIZE = 20;

/** JD 截断长度：平均 JD 623 字，截 600 已经能看清业务，再长只是堆职责。 */
const JD_CLIP = 600;

/** 改 prompt 或行业枚举就加一，老缓存自动失效。 */
const PROMPT_VERSION = 1;

const CACHE_PREFIX = `industry:v1:${PROMPT_VERSION}:`;

/** 待补齐条件：规则判不出标签、还没让模型判过、有 JD、没归档。 */
const PENDING_WHERE = "archived_at = '' and jd_text <> '' and business_tags = '' and industry_json = ''";

export interface IndustryProgress {
  /** 库里还需要判的总数。 */
  pending: number;
  /** 已判过（有 industry_json）的总数。 */
  judged: number;
}

export interface IndustryBatchResult {
  /** 本轮取出来处理的岗位数。 */
  processed: number;
  /** 成功写入（含缓存命中）。 */
  judged: number;
  /** 模型调用失败、本轮没写库的数量。 */
  failed: number;
  /** 缓存命中数（不花 token）。 */
  cached: number;
  tokens: number;
  costUsd: number;
  pending: number;
}

interface CandidateRow {
  id: number;
  title: string;
  jd_text: string;
}

/** 当前还剩多少要判、已经判过多少。 */
export function getIndustryProgress(db: Db): IndustryProgress {
  const pendingRow = db
    .prepare(`select count(*) as total from jobs where ${PENDING_WHERE}`)
    .get() as { total: number } | undefined;
  const judgedRow = db
    .prepare("select count(*) as total from jobs where industry_json <> ''")
    .get() as { total: number } | undefined;

  return { pending: pendingRow?.total ?? 0, judged: judgedRow?.total ?? 0 };
}

function cacheKeyOf(jdText: string): string {
  const hash = createHash('sha1').update(jdText).digest('hex');
  return `${CACHE_PREFIX}${hash}`;
}

/** 读缓存里同一段 JD 的判定结果。 */
function readIndustryCache(db: Db, jdText: string): IndustryJudgement | null {
  const row = db
    .prepare('select response_json from llm_cache where cache_key = ?')
    .get(cacheKeyOf(jdText)) as { response_json: string } | undefined;
  if (!row) return null;

  try {
    const parsed: unknown = JSON.parse(row.response_json);
    if (typeof parsed !== 'object' || parsed === null) return null;
    const obj = parsed as Record<string, unknown>;
    const industry = obj.industry;
    if (typeof industry !== 'string') return null;
    if (!(INDUSTRY_GUESS_OPTIONS as readonly string[]).includes(industry)) return null;

    return {
      industry: industry as IndustryGuess,
      confidence: typeof obj.confidence === 'number' ? obj.confidence : 0,
      reason: typeof obj.reason === 'string' ? obj.reason : '',
      source: 'llm',
    };
  } catch {
    return null;
  }
}

function writeIndustryCache(db: Db, jdText: string, judgement: IndustryJudgement): void {
  db.prepare(
    `insert into llm_cache (cache_key, model, response_json, tokens, created_at)
     values (?, ?, ?, 0, ?)
     on conflict (cache_key) do update set response_json = excluded.response_json,
       created_at = excluded.created_at`,
  ).run(
    cacheKeyOf(jdText),
    judgement.model ?? 'industry',
    JSON.stringify({
      industry: judgement.industry,
      confidence: judgement.confidence,
      reason: judgement.reason,
    }),
    new Date().toISOString(),
  );
}

/** 把判定写回岗位：industry_json 存原样，business_tags 顺手重算（可能补上一个标签）。 */
function saveJudgement(db: Db, jobId: number, judgement: IndustryJudgement): void {
  db.prepare('update jobs set industry_json = ? where id = ?').run(JSON.stringify(judgement), jobId);
  syncJobTags(db, jobId);
}

const SYSTEM_PROMPT = [
  '你是招聘岗位的行业分析师。给你一批岗位的标题和岗位描述，判断「这个岗位所在公司的业务大概率属于哪个行业」。',
  `行业只能从这些里选一个：${INDUSTRY_GUESS_OPTIONS.join('、')}。`,
  '判断要点：',
  '- 看公司/业务在做什么，不要看岗位要求了什么工具。「熟练使用 AI 编程工具」不等于 AI 行业，「配合游戏项目做后台」不等于游戏公司。',
  '- 「中后台」指做 B 端管理系统/平台；「电商」指商品、订单、店铺、跨境交易这类业务。',
  '- 外包/驻场不是行业：如果只能看出是外包，仍按项目所属业务判断；看不出来就给「未知」。',
  '- confidence 取 0~1：0.8 以上表示 JD 明确写了业务；0.5~0.8 是推测；低于 0.5 基本是猜。',
  '- reason 用一句中文说明依据，尽量引用 JD 原文片段，不超过 40 字。',
  '只输出 JSON，格式：{"items":[{"id":1,"industry":"游戏","confidence":0.85,"reason":"JD 写「负责手游发行平台」"}]}，不要解释。',
].join('\n');

interface ParsedItem {
  id: number;
  industry: IndustryGuess;
  confidence: number;
  reason: string;
}

/** 解析模型返回；容忍 ```json 包裹、多余字段和缺失条目。 */
export function parseIndustryResponse(raw: string): ParsedItem[] {
  const body = raw
    .trim()
    .replace(/^```(?:json)?\s*([\s\S]*?)\s*```$/i, '$1');

  let json: unknown;
  try {
    json = JSON.parse(body);
  } catch {
    return [];
  }

  const container =
    typeof json === 'object' && json !== null && Array.isArray((json as { items?: unknown }).items)
      ? ((json as { items: unknown[] }).items ?? [])
      : Array.isArray(json)
        ? json
        : [];

  const result: ParsedItem[] = [];
  for (const entry of container) {
    if (typeof entry !== 'object' || entry === null) continue;
    const obj = entry as Record<string, unknown>;

    const id = Number(obj.id);
    const industry = obj.industry;
    if (!Number.isInteger(id) || id <= 0) continue;
    if (typeof industry !== 'string') continue;
    if (!(INDUSTRY_GUESS_OPTIONS as readonly string[]).includes(industry)) continue;

    const rawConfidence = Number(obj.confidence);
    result.push({
      id,
      industry: industry as IndustryGuess,
      confidence: Number.isFinite(rawConfidence) ? Math.min(Math.max(rawConfidence, 0), 1) : 0.3,
      reason: typeof obj.reason === 'string' ? obj.reason.slice(0, 80) : '',
    });
  }

  return result;
}

function buildUserMessage(batch: CandidateRow[]): string {
  const lines = batch.map((row, index) => {
    const jd = row.jd_text.replace(/\s+/g, ' ').slice(0, JD_CLIP);
    return `${index + 1}. id=${row.id} 标题：${row.title}｜JD：${jd}`;
  });
  return `共 ${batch.length} 个岗位：\n${lines.join('\n')}`;
}

/**
 * 处理一批待补齐岗位。
 *
 * 先查缓存（同一段 JD 只问一次模型），剩下的才真正调用；`limit` 由路由控制，
 * 前端循环调用就能边跑边看进度，避免一个长请求超时。
 */
export async function classifyIndustries(
  db: Db,
  options: { limit: number },
): Promise<IndustryBatchResult> {
  const limit = Math.min(Math.max(Math.trunc(options.limit), 1), 200);

  const candidates = db
    .prepare(`select id, title, jd_text from jobs where ${PENDING_WHERE} order by fetched_at desc limit ?`)
    .all(limit) as unknown as CandidateRow[];

  const result: IndustryBatchResult = {
    processed: candidates.length,
    judged: 0,
    failed: 0,
    cached: 0,
    tokens: 0,
    costUsd: 0,
    pending: 0,
  };

  if (candidates.length === 0) {
    result.pending = getIndustryProgress(db).pending;
    return result;
  }

  const settings = getLlmSettings(db);
  const uncached: CandidateRow[] = [];

  for (const row of candidates) {
    const cached = readIndustryCache(db, row.jd_text);
    if (!cached) {
      uncached.push(row);
      continue;
    }
    saveJudgement(db, row.id, { ...cached, model: settings.model, at: new Date().toISOString() });
    result.judged += 1;
    result.cached += 1;
  }

  for (let index = 0; index < uncached.length; index += BATCH_SIZE) {
    const batch = uncached.slice(index, index + BATCH_SIZE);

    try {
      const response = await chatJson(
        { ...settings, temperature: 0 },
        [
          { role: 'system', content: SYSTEM_PROMPT },
          { role: 'user', content: buildUserMessage(batch) },
        ],
        { retries: 0 },
      );

      result.tokens += totalTokens(response.usage);
      result.costUsd += costOf(response.usage);

      const parsed = parseIndustryResponse(response.content);
      const byId = new Map(parsed.map((item) => [item.id, item]));

      for (const row of batch) {
        const hit = byId.get(row.id);
        if (!hit) {
          result.failed += 1;
          continue;
        }

        const judgement: IndustryJudgement = {
          industry: hit.industry,
          confidence: hit.confidence,
          reason: hit.reason,
          source: 'llm',
          model: settings.model,
          at: new Date().toISOString(),
        };

        saveJudgement(db, row.id, judgement);
        writeIndustryCache(db, row.jd_text, judgement);
        result.judged += 1;
      }
    } catch {
      // 模型不可用不该污染数据：整批记为失败、不写库，下次重跑还会再试
      result.failed += batch.length;
    }
  }

  result.pending = getIndustryProgress(db).pending;
  return result;
}
