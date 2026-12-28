/**
 * 从 BOSS 岗位链接抓取岗位信息。
 *
 * 走采集浏览器（独立 profile，带登录态）＋裸 CDP 读页面 DOM：
 * 不需要在浏览器里装插件、扩展或书签脚本，也不用手动复制页面文字。
 *
 * BOSS 的 DOM 类名会改，所以每类字段都给了多个选择器兜底；
 * 抓不到 JD 就报错，不把半截内容塞进岗位库。
 */

import type { BossJobDraft } from '@gap/shared';
import { upstreamError } from '../../lib/errors';
import { parseManualJd } from '../jobs/manual';
import { evaluate } from './boss-cdp';
import { getBrowserClient } from './cdp-client';
import { normalizeCrawlUrl, openJobPage } from './session';

/** 页面抓回来的原始文本（还没整理）。 */
export interface BossPageText {
  url: string;
  title: string;
  company: string;
  salary: string;
  /** 城市/经验/学历那一行，如「深圳 · 南山区 3-5年 本科」。 */
  meta: string;
  /** 工作地址，如「深圳宝安区云海大厦-5栋1」；新模板的区域只在这里出现。 */
  address?: string;
  jd: string;
  skills: string[];
}

/** 常见城市（与手动粘贴保持一致）。 */
const CITIES = [
  '深圳', '广州', '上海', '北京', '杭州', '成都', '武汉', '南京', '西安', '苏州',
  '长沙', '厦门', '重庆', '天津', '合肥', '郑州', '青岛', '东莞', '佛山', '珠海',
];

const DEGREES = ['大专', '本科', '硕士', '博士'];

/**
 * 页面内抽取脚本。
 *
 * 注意：这是塞进浏览器执行的源码字符串，`\\s` 必须双写，
 * 否则模板字符串会先把它吃掉，页面上拿到的就是 `/s+/`。
 */
const EXTRACT_SCRIPT = `(() => {
  const raw = (el) => ((el && (el.innerText || el.textContent)) || '').trim();
  const clean = (el) => raw(el).replace(/\\s+/g, ' ');
  const first = (selectors, squash) => {
    for (const selector of selectors) {
      const el = document.querySelector(selector);
      const text = squash ? clean(el) : raw(el);
      if (text) return text;
    }
    return '';
  };

  const title = first(['.job-banner .name h1', '.job-banner h1', '.job-title', 'h1'], true);
  // 公司名只认侧栏公司卡 / 公司信息区：页面下方「看了又看」的相似职位卡片里也有
  // .company-name，全局选择会把别的公司抓过来（实测把微创软件抓成了万宝盛华）。
  const company = first(
    ['.sider-company .company-info', '.company-info .company-name', '.sider-company .company-name',
     '.job-company', '.job-detail-company .company-name'],
    true,
  );
  const address = first(
    ['.location-address', '.job-banner .job-address', '.company-address .location-address',
     '.company-address'],
    true,
  );
  const salary = first(
    ['.job-banner .salary', '.info-primary .salary', '.job-salary', '.salary'],
    true,
  );
  const meta = first(
    ['.job-banner .info-primary', '.info-primary', '.job-banner .job-address',
     '.location-address'],
    true,
  );
  const jd = first(
    ['.job-sec-text', '.job-detail-section .job-sec-text', '.job-detail-section',
     '.detail-content', '.job-detail'],
    false,
  );
  const skills = Array.from(
    document.querySelectorAll('.job-keyword-list li, .job-tags li, .tag-list li'),
  )
    .map(clean)
    .filter(Boolean);

  return JSON.stringify({ url: location.href, title, company, salary, meta, address, jd, skills });
})()`;

/** 文档标题里常带「-BOSS直聘」后缀，抽标题时顺手去掉。 */
function cleanTitle(title: string): string {
  return title
    .replace(/\s*[-|｜]\s*BOSS直聘.*$/i, '')
    .replace(/\s+/g, ' ')
    .trim()
    .slice(0, 120);
}

/** 公司名清理：去掉「公司名称」这类标签和多余空白。 */
export function cleanCompanyName(raw: string): string {
  return raw
    .replace(/\s+/g, ' ')
    .replace(/^(公司名称|公司全称|企业名称|公司)\s*[:：]?\s*/, '')
    .trim()
    .slice(0, 80);
}

/**
 * 从工作地址里取区县。
 *
 * BOSS 新模板的城市行只有「深圳」，区域只出现在「工作地址 深圳宝安区云海大厦-5栋1」
 * 里且没有分隔符；也有「深圳 · 南山区」这种旧写法。两种都要能认。
 */
export function parseAreaFromAddress(address: string, city: string): string {
  const text = address.replace(/\s+/g, ' ').trim();
  if (!text) return '';

  if (city) {
    const separated = new RegExp(`${city}\\s*[·・]\\s*([^\\s·・|]{1,15})`).exec(text);
    if (separated?.[1]) return separated[1];
  }

  let rest = text;
  const index = city ? text.indexOf(city) : -1;
  if (index >= 0) rest = text.slice(index + city.length);
  // 「深圳市宝安区」多一个「市」
  rest = rest.replace(/^市\s*/, '');

  // 「深圳宝安区云海大厦」→ 宝安区；「上海浦东新区…」→ 浦东新区
  const match = /^([^\s区县市旗]{1,6}?(?:区|县|市|旗))/.exec(rest);
  return match?.[1] ?? '';
}

/** 纯函数：把页面原始文本整理成草稿（可单测）。 */
export function parseBossJobText(raw: BossPageText): BossJobDraft {
  const meta = raw.meta.replace(/\s+/g, ' ').trim();
  const address = (raw.address ?? '').replace(/\s+/g, ' ').trim();

  // 选择器抓不到的字段，用现有规则解析兜底
  const fallback = parseManualJd(
    [raw.title, raw.company, raw.salary, meta, raw.jd].filter((part) => part.length > 0).join('\n'),
  );

  const city =
    CITIES.find((item) => meta.includes(item)) ??
    CITIES.find((item) => address.includes(item)) ??
    fallback.city;

  const areaMatch = city
    ? new RegExp(`${city}\\s*[·・]\\s*([^\\s·・|]{1,15})`).exec(meta)
    : null;

  const experience =
    /(\d+\s*[-~至]\s*\d+\s*年|经验不限|应届毕业生|应届|在校生)/.exec(meta)?.[0] ??
    fallback.experience;

  const degree = DEGREES.find((item) => meta.includes(item)) ?? fallback.degree;
  const skills = [...new Set(raw.skills.map((item) => item.trim()).filter(Boolean))].slice(0, 30);

  return {
    title: cleanTitle(raw.title || fallback.title),
    company: cleanCompanyName(raw.company) || fallback.company,
    city,
    area: areaMatch?.[1] ?? parseAreaFromAddress(address, city),
    salaryText: raw.salary || fallback.salaryText,
    experience,
    degree,
    skills: skills.length > 0 ? skills : fallback.skills,
    jdText: raw.jd.trim(),
    url: raw.url,
  };
}

/** 等页面出内容的上限；BOSS 首屏之后还有一次渲染，给宽一点。 */
const WAIT_TIMEOUT_MS = 30_000;
const POLL_INTERVAL_MS = 800;

/** 页面被踢回登录/安全校验时，别等满 30 秒。 */
function assertPageUsable(url: string): void {
  if (/\/web\/user|\/login|passport/i.test(url)) {
    throw upstreamError('采集浏览器未登录（页面跳到了登录页）：先去「采集」页扫码登录');
  }
  if (/security\.html/i.test(url)) {
    throw upstreamError('页面进入安全校验：先在采集浏览器里手动过一次验证，再回来重试');
  }
}

/** 新标签页刚创建时本来就在 about:blank，持续空白超过这个时长才算被重置。 */
const BLANK_TOLERANCE_MS = 5_000;

/**
 * 用采集浏览器打开 BOSS 岗位链接，抓取可核对的草稿（不落库）。
 *
 * 页面用「直接带 URL 建标签页」的方式打开，用户能直接看到；
 * 读 DOM 只 attach 页面会话发 Runtime.evaluate，不开调试域、不导航。
 */
export async function fetchBossJobDraft(rawUrl: string): Promise<BossJobDraft> {
  const url = normalizeCrawlUrl(rawUrl);
  const client = await getBrowserClient();
  const { targetId } = await openJobPage(client, url);

  // 只 attach 页面会话做 Runtime.evaluate。不要 Page.enable / Runtime.enable /
  // Page.navigate：实测它们会让 BOSS 把页面重置成 about:blank。
  const { sessionId } = await client.send<{ sessionId: string }>('Target.attachToTarget', {
    targetId,
    flatten: true,
  });

  try {
    const deadline = Date.now() + WAIT_TIMEOUT_MS;
    let lastUrl = '';
    let blankSince = 0;
    let partial: BossPageText | null = null;

    while (Date.now() < deadline) {
      const text = await evaluate<string>(client, sessionId, EXTRACT_SCRIPT).catch(() => null);

      if (text) {
        try {
          const raw = JSON.parse(text) as BossPageText;
          if (raw.title) partial = raw;
          if (raw.title && raw.jd.length >= 10) return parseBossJobText(raw);
        } catch {
          // 页面还没渲染完，下一轮再试
        }
      }

      const current = await evaluate<string>(client, sessionId, 'location.href').catch(() => null);
      if (current) lastUrl = current;

      if (current === 'about:blank') {
        // 刚建标签页时会短暂空白，等一会儿还空白才判定被重置
        blankSince ||= Date.now();
        if (Date.now() - blankSince > BLANK_TOLERANCE_MS) {
          throw upstreamError('页面被重置为 about:blank：可能触发风控，稍后重试');
        }
      } else {
        blankSince = 0;
        if (current) assertPageUsable(current);
      }

      await new Promise((resolve) => setTimeout(resolve, POLL_INTERVAL_MS));
    }

    if (partial) {
      throw upstreamError(
        `抓到了岗位「${partial.title}」，但没读到 JD 正文（页面可能改版）：可以改用「粘贴 JD」手动导入`,
      );
    }

    throw upstreamError(
      `30 秒内没抓到岗位页面（当前地址：${lastUrl || '未知'}）。可能未登录、验证码或页面结构变化`,
    );
  } finally {
    // 抓完就断开页面会话，避免留着调试器连接
    await client.send('Target.detachFromTarget', { sessionId }).catch(() => undefined);
  }
}
