/**
 * BOSS 直聘采集：优先读页面接口的 JSON，不解析 DOM。
 *
 * 为什么不解析 DOM：列表页结构三天两头改，而 `joblist.json` 的字段稳定得多；
 * 真要改，也只改这一个文件的字段映射。
 *
 * 合规：只读 GET、只抓公开职位信息；不点「沟通」、不投递。
 */

import { z } from 'zod';
import type { Page, Response } from 'playwright';
import type { CrawlFilters } from '@gap/shared';

/** 城市名 → BOSS 城市码（常用城市，够用即可）。 */
export const CITY_CODES: Readonly<Record<string, string>> = {
  深圳: '101280600',
  广州: '101280100',
  上海: '101020100',
  北京: '101010100',
  杭州: '101210100',
  成都: '101270100',
  武汉: '101200100',
  南京: '101190100',
  西安: '101110100',
  苏州: '101190400',
  长沙: '101250100',
  厦门: '101230200',
};

/** 默认城市码（深圳）。 */
const DEFAULT_CITY = '101280600';

/** 构造搜索页 URL（页面会自己发 joblist 请求，我们不手拼接口参数）。 */
export function buildSearchUrl(
  keyword: string,
  city: string,
  page: number,
  filters: CrawlFilters = {},
): string {
  const code = CITY_CODES[city] ?? DEFAULT_CITY;
  const params = new URLSearchParams({
    query: keyword,
    city: code,
    page: String(page),
  });

  // 条件参数与 BOSS 页面下拉框一一对应；空值不传，交给页面默认「不限」
  const filterParams: Array<[keyof CrawlFilters, string]> = [
    ['jobType', 'jobType'],
    ['salary', 'salary'],
    ['experience', 'experience'],
    ['degree', 'degree'],
    ['industry', 'industry'],
    ['scale', 'scale'],
  ];

  for (const [key, param] of filterParams) {
    const value = filters[key];
    if (value) params.set(param, value);
  }

  return `https://www.zhipin.com/web/geek/job?${params.toString()}`;
}

/** 列表页解析出来的岗位摘要。 */
export interface BossJobSummary {
  encryptJobId: string;
  securityId: string;
  lid: string;
  title: string;
  company: string;
  salaryDesc: string;
  city: string;
  area: string;
  experience: string;
  degree: string;
  skills: string[];
}

/** 被风控 / 未登录：需要立即停下等人工处理。 */
export class CrawlBlockedError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'CrawlBlockedError';
  }
}

/** 只校验真正用到的字段，其余忽略。 */
const jobItemSchema = z.object({
  encryptJobId: z.string().min(1),
  securityId: z.string().default(''),
  lid: z.string().default(''),
  jobName: z.string().default(''),
  brandName: z.string().default(''),
  salaryDesc: z.string().default(''),
  cityName: z.string().default(''),
  areaDistrict: z.string().default(''),
  jobExperience: z.string().default(''),
  jobDegree: z.string().default(''),
  skills: z.array(z.string()).default([]),
});

const searchPayloadSchema = z.object({
  code: z.number().optional(),
  message: z.string().optional(),
  zpData: z
    .object({
      jobList: z.array(z.unknown()).default([]),
      hasMore: z.boolean().optional(),
    })
    .optional(),
});

/** 从响应体里提取岗位列表；code 37 视为风控。 */
export function parseSearchPayload(raw: unknown): BossJobSummary[] {
  const parsed = searchPayloadSchema.safeParse(raw);
  if (!parsed.success) {
    throw new CrawlBlockedError('接口返回结构异常，可能页面改版或触发风控');
  }

  if (parsed.data.code === 37) {
    throw new CrawlBlockedError('接口要求安全校验（code 37），请手动刷新页面完成验证后再续爬');
  }

  const list = parsed.data.zpData?.jobList ?? [];
  const jobs: BossJobSummary[] = [];

  for (const item of list) {
    const job = jobItemSchema.safeParse(item);
    if (!job.success) continue;
    const data = job.data;

    jobs.push({
      encryptJobId: data.encryptJobId,
      securityId: data.securityId,
      lid: data.lid,
      title: data.jobName,
      company: data.brandName,
      salaryDesc: data.salaryDesc,
      city: data.cityName,
      area: data.areaDistrict,
      experience: data.jobExperience,
      degree: data.jobDegree,
      skills: data.skills.filter((skill) => skill.trim().length > 0),
    });
  }

  return jobs;
}

/** 登录成功后 BOSS 会种下的 cookie（任意一个存在即视为已登录）。 */
export const AUTH_COOKIE_NAMES = ['bst', 'zp_token', 'wt2', 'zp_at', 'at'] as const;

/** 登录页地址（直接打开，不触发搜索接口）。 */
export const LOGIN_URL = 'https://www.zhipin.com/web/user/?ka=header-login';

/** 判断一组 cookie 里是否已有登录态。 */
export function hasAuthCookie(cookies: Array<{ name: string; value: string }>): boolean {
  return cookies.some(
    (cookie) =>
      AUTH_COOKIE_NAMES.includes(cookie.name as (typeof AUTH_COOKIE_NAMES)[number]) &&
      cookie.value.trim().length > 0,
  );
}

/**
 * 打开搜索页并截获 joblist 响应。
 *
 * @throws CrawlBlockedError 未登录 / 弹验证 / 接口异常
 */
export async function collectSearchPage(
  page: Page,
  keyword: string,
  city: string,
  pageNo: number,
  filters: CrawlFilters = {},
): Promise<BossJobSummary[]> {
  const url = buildSearchUrl(keyword, city, pageNo, filters);

  const responsePromise = page
    .waitForResponse(
      (response: Response) => response.url().includes('/wapi/zpgeek/search/joblist.json'),
      { timeout: 30_000 },
    )
    .catch(() => null);

  await page.goto(url, { waitUntil: 'domcontentloaded', timeout: 45_000 });

  const response = await responsePromise;
  if (!response) {
    throw new CrawlBlockedError(
      '没有拿到职位列表：可能未登录、弹出验证码，或页面结构变化。请在弹出的窗口里登录/验证后点「续爬」',
    );
  }

  if (response.status() === 403) {
    throw new CrawlBlockedError('接口返回 403，已停止采集，请稍后再试');
  }

  // 风控时接口可能回 200 + HTML（安全校验页），这里明确区分「不是 JSON」
  const text = await response.text().catch(() => '');
  let payload: unknown = null;
  try {
    payload = JSON.parse(text);
  } catch {
    const snippet = text.slice(0, 120).replace(/\s+/g, ' ');
    throw new CrawlBlockedError(
      `职位列表返回的不是 JSON（HTTP ${response.status()}），多半是安全校验页：${snippet || '无内容'}`,
    );
  }

  return parseSearchPayload(payload);
}

/** 详情接口的响应结构（只取 JD 正文）。 */
const detailPayloadSchema = z.object({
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

/**
 * 在页面上下文里请求详情接口，拿 JD 正文。
 *
 * 用 `page.evaluate` 而不是 Node 直接 fetch：这样请求自动带上页面 cookie、
 * referer 与同源策略所需的头，少一次「为什么 403」的排查。
 */
export async function fetchJobDetail(page: Page, job: BossJobSummary): Promise<string> {
  if (!job.securityId) return '';

  const raw = await page.evaluate(
    async (args: { securityId: string; lid: string }) => {
      const url = `/wapi/zpgeek/job/detail.json?securityId=${encodeURIComponent(args.securityId)}&lid=${encodeURIComponent(args.lid)}`;
      try {
        const response = await fetch(url, { headers: { accept: 'application/json' } });
        return (await response.json()) as unknown;
      } catch {
        return null;
      }
    },
    { securityId: job.securityId, lid: job.lid },
  );

  if (raw === null) return '';

  const parsed = detailPayloadSchema.safeParse(raw);
  if (!parsed.success) return '';

  const info = parsed.data.zpData?.jobInfo;
  return info?.jobDescription ?? info?.jobDesc ?? info?.postDescription ?? '';
}
