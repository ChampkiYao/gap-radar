/**
 * BOSS 接口直连：用浏览器里取到的 cookie，在 Node 侧直接调 wapi。
 *
 * 为什么不再走「页面导航 + 钩子」：BOSS 会在几秒内把自动化页面重置成 about:blank，
 * 页面一死后续详情就全废；而接口请求不依赖页面存活，快且稳。
 *
 * 前提：Chrome 里已经登录（__zp_stoken__ 等 cookie 已就位）。
 */

import { z } from 'zod';
import type { CrawlFilters } from '@gap/shared';
import { upstreamError } from '../../lib/errors';
import type { CdpClient } from './cdp-client';
import { CITY_CODES, parseSearchPayload } from './boss';
import type { BossJobSummary } from './boss';
import { resolveBrowser } from './cdp-client';
import { obtainStoken, parseChallenge, refreshStokenFromPage } from './stoken';

/** 一次采集会话需要的凭据。 */
export interface BossSession {
  cookieHeader: string;
  userAgent: string;
  /** 让浏览器重算一枚 `__zp_stoken__`。 */
  refreshStoken: () => Promise<string>;
}

/**
 * 请求 UA 必须和 stoken runner 里的一致（Chrome/126）。
 * 安全脚本会把 UA 指纹算进 token，UA 对不上 token 就作废。
 */
const BOSS_UA =
  'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/126.0.0.0 Safari/537.36';

const cookieSchema = z.object({
  cookies: z
    .array(z.object({ name: z.string(), value: z.string(), domain: z.string().default('') }))
    .default([]),
});

/** 从浏览器读 cookie。 */
export async function loadBossSession(client: CdpClient): Promise<BossSession> {
  const raw = await client.send<unknown>('Storage.getCookies', {});
  const parsed = cookieSchema.safeParse(raw);
  const cookies = (parsed.data?.cookies ?? []).filter((cookie) =>
    cookie.domain.includes('zhipin'),
  );

  if (cookies.length === 0) {
    throw upstreamError('没有拿到 BOSS cookie：请先到「采集」页登录');
  }

  // Chrome 走固定 UA（和 Node 兜底脚本指纹一致）；Edge 的页面 token 绑定 Edge UA
  let userAgent = BOSS_UA;
  if (resolveBrowser().name === 'edge') {
    try {
      const version = z
        .object({ userAgent: z.string().optional() })
        .safeParse(await client.send<unknown>('Browser.getVersion', {}));
      if (version.success && version.data.userAgent) userAgent = version.data.userAgent;
    } catch {
      // 拿不到就退回固定 UA
    }
  }

  return {
    cookieHeader: cookies.map((cookie) => `${cookie.name}=${cookie.value}`).join('; '),
    userAgent,
    refreshStoken: () => refreshStokenFromPage(client),
  };
}

/** 统一请求头：cookie + UA + referer，缺一不可。 */
function buildHeaders(session: BossSession, referer: string): Record<string, string> {
  return {
    cookie: session.cookieHeader,
    'user-agent': session.userAgent,
    accept: 'application/json, text/plain, */*',
    referer,
    'accept-language': 'zh-CN,zh;q=0.9',
  };
}

/** 跑接口请求并解析 JSON；非 JSON / 非 200 都给出人话错误。 */
async function requestJson(url: string, session: BossSession, referer: string): Promise<unknown> {
  const response = await fetch(url, {
    headers: buildHeaders(session, referer),
    // 没有超时的话接口卡住会让整个任务永远停在「第 1 页」
    signal: AbortSignal.timeout(25_000),
  });
  const text = await response.text();

  if (!response.ok) {
    throw upstreamError(`接口 HTTP ${response.status}：${text.slice(0, 120)}`);
  }

  try {
    return JSON.parse(text);
  } catch {
    throw upstreamError(`接口返回的不是 JSON：${text.slice(0, 120)}`);
  }
}

const envelopeSchema = z.object({
  code: z.number().optional(),
  message: z.string().optional(),
  zpData: z.record(z.string(), z.unknown()).optional(),
});

/** 检查业务 code；code 37 是安全校验（需要 __zp_stoken__）。 */
function assertCode(payload: unknown): void {
  const parsed = envelopeSchema.safeParse(payload);
  if (!parsed.success) return;

  const code = parsed.data.code ?? 0;
  if (code === 0) return;

  if (code === 37) {
    const seed = parsed.data.zpData?.['seed'];
    throw upstreamError(
      `接口要求安全校验（code 37${seed ? '，带 seed' : ''}）：自动换令牌也失败了，请在「采集」页重新登录后再试`,
    );
  }

  throw upstreamError(`接口返回 code=${code}：${parsed.data.message ?? '未知错误'}`);
}

/** 读业务 code（用于判断是否要换 stoken 重试）。 */
function codeOf(payload: unknown): number {
  const parsed = envelopeSchema.safeParse(payload);
  return parsed.success ? (parsed.data.code ?? 0) : 0;
}

/** 往 cookie 串里写入/覆盖一个 cookie。 */
function withCookie(header: string, name: string, value: string): string {
  const parts = header
    .split(';')
    .map((item) => item.trim())
    .filter((item) => item.length > 0 && !item.startsWith(`${name}=`));
  parts.push(`${name}=${value}`);
  return parts.join('; ');
}

/**
 * 带 stoken 重试的请求：
 * 撞 code 37 → 下载安全脚本算 token → 写回 cookie → 重试一次。
 */
async function requestJsonWithStoken(
  url: string,
  session: BossSession,
  referer: string,
): Promise<unknown> {
  const first = await requestJson(url, session, referer);
  if (codeOf(first) !== 37) return first;

  const challenge = parseChallenge(first);

  // 首选：让浏览器页面自己算（jobpilot 的做法，令牌一定有效）
  let token: string;
  try {
    token = await session.refreshStoken();
  } catch (error) {
    if (!challenge) throw error;
    // 兜底：用挑战 seed 跑安全脚本
    token = await obtainStoken(session, challenge);
  }

  session.cookieHeader = withCookie(session.cookieHeader, '__zp_stoken__', token);
  return requestJson(url, session, referer);
}

/** 采集条件 → 接口参数。 */
function applyFilters(params: URLSearchParams, filters: CrawlFilters): void {
  const mapping: Array<[keyof CrawlFilters, string]> = [
    ['jobType', 'jobType'],
    ['salary', 'salary'],
    ['experience', 'experience'],
    ['degree', 'degree'],
    ['industry', 'industry'],
    ['scale', 'scale'],
  ];

  for (const [key, name] of mapping) {
    const value = filters[key];
    if (value) params.set(name, value);
  }
}

/** 搜索接口：直接拿结构化 JSON。 */
export async function fetchSearchPageApi(
  session: BossSession,
  input: { keyword: string; city: string; page: number; filters: CrawlFilters },
): Promise<BossJobSummary[]> {
  const params = new URLSearchParams({
    query: input.keyword,
    city: CITY_CODES[input.city] ?? '101280600',
    page: String(input.page),
    pageSize: '30',
    scene: '1',
  });
  applyFilters(params, input.filters);

  const url = `https://www.zhipin.com/wapi/zpgeek/search/joblist.json?${params.toString()}`;
  const referer = `https://www.zhipin.com/web/geek/job?query=${encodeURIComponent(input.keyword)}`;

  const payload = await requestJsonWithStoken(url, session, referer);
  assertCode(payload);

  return parseSearchPayload(payload);
}

/** 推荐页接口：BOSS 的「推荐」列表（/web/geek/jobs），按求职期望推荐、不需要关键词。 */
export async function fetchRecommendPageApi(
  session: BossSession,
  input: { city: string; page: number; filters: CrawlFilters; expectId?: string },
): Promise<BossJobSummary[]> {
  const params = new URLSearchParams({
    page: String(input.page),
    pageSize: '15',
    city: CITY_CODES[input.city] ?? '101280600',
    encryptExpectId: input.expectId ?? '',
    mixExpectType: '',
    expectInfo: '',
  });
  applyFilters(params, input.filters);

  const url = `https://www.zhipin.com/wapi/zpgeek/pc/recommend/job/list.json?${params.toString()}`;
  const referer = 'https://www.zhipin.com/web/geek/jobs';

  const payload = await requestJsonWithStoken(url, session, referer);
  assertCode(payload);

  return parseSearchPayload(payload);
}

/** BOSS 账号里的「求职期望」摘要（推荐页按它来推）。 */
export interface BossExpectSummary {
  /** 加密 id，推荐接口的 encryptExpectId 参数用它 */
  id: string;
  /** 展示名，如「前端开发工程师 · 深圳 · 10-14K」 */
  name: string;
}

const expectListSchema = z.object({
  code: z.number().optional(),
  zpData: z
    .object({
      expectList: z
        .array(
          z.object({
            encryptId: z.string(),
            positionName: z.string().default(''),
            locationName: z.string().default(''),
            salary: z.string().default(''),
          }),
        )
        .default([]),
    })
    .optional(),
});

/** 解析「求职期望」接口的返回（纯函数，便于单测）。 */
export function parseExpectList(payload: unknown): BossExpectSummary[] {
  const parsed = expectListSchema.safeParse(payload);
  if (!parsed.success) return [];

  return (parsed.data.zpData?.expectList ?? [])
    .filter((item) => item.encryptId.length > 0)
    .map((item) => ({
      id: item.encryptId,
      name: [item.positionName, item.locationName, item.salary].filter(Boolean).join(' · '),
    }));
}

/** 拉当前 BOSS 账号的求职期望列表（采集页「推荐页」模式下拉下拉用）。 */
export async function fetchExpectListApi(session: BossSession): Promise<BossExpectSummary[]> {
  const url = 'https://www.zhipin.com/wapi/zpgeek/pc/recommend/expect/list.json';
  const payload = await requestJsonWithStoken(url, session, 'https://www.zhipin.com/web/geek/jobs');
  assertCode(payload);
  return parseExpectList(payload);
}

/** 详情响应只取 JD 正文。 */
const detailSchema = z.object({
  code: z.number().optional(),
  zpData: z
    .object({
      jobInfo: z
        .object({
          jobDescription: z.string().optional(),
          jobDesc: z.string().optional(),
          postDescription: z.string().optional(),
        })
        .optional(),
    })
    .optional(),
});

/** 详情接口：补 JD 正文。 */
export async function fetchJobDetailApi(
  session: BossSession,
  job: BossJobSummary,
): Promise<string> {
  if (!job.securityId) return '';

  const url =
    'https://www.zhipin.com/wapi/zpgeek/job/detail.json' +
    `?securityId=${encodeURIComponent(job.securityId)}&lid=${encodeURIComponent(job.lid)}`;
  const referer = `https://www.zhipin.com/job_detail/${job.encryptJobId}.html`;

  const payload = await requestJsonWithStoken(url, session, referer);
  assertCode(payload);

  const parsed = detailSchema.safeParse(payload);
  if (!parsed.success) return '';

  const info = parsed.data.zpData?.jobInfo;
  return info?.jobDescription ?? info?.jobDesc ?? info?.postDescription ?? '';
}
