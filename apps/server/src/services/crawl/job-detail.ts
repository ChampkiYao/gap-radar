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
import { ensureJobPage, normalizeCrawlUrl } from './session';

/** 页面抓回来的原始文本（还没整理）。 */
export interface BossPageText {
  url: string;
  title: string;
  company: string;
  salary: string;
  /** 城市/经验/学历那一行，如「深圳 · 南山区 3-5年 本科」。 */
  meta: string;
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
  const company = first(
    ['.company-info .company-name', '.sider-company .company-name', '.job-company',
     '.company-name', 'a[href*="/gongsi/"]'],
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

  return JSON.stringify({ url: location.href, title, company, salary, meta, jd, skills });
})()`;

/** 文档标题里常带「-BOSS直聘」后缀，抽标题时顺手去掉。 */
function cleanTitle(title: string): string {
  return title
    .replace(/\s*[-|｜]\s*BOSS直聘.*$/i, '')
    .replace(/\s+/g, ' ')
    .trim()
    .slice(0, 120);
}

/** 纯函数：把页面原始文本整理成草稿（可单测）。 */
export function parseBossJobText(raw: BossPageText): BossJobDraft {
  const meta = raw.meta.replace(/\s+/g, ' ').trim();

  // 选择器抓不到的字段，用现有规则解析兜底
  const fallback = parseManualJd(
    [raw.title, raw.company, raw.salary, meta, raw.jd].filter((part) => part.length > 0).join('\n'),
  );

  const city = CITIES.find((item) => meta.includes(item)) ?? fallback.city;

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
    company: raw.company || fallback.company,
    city,
    area: areaMatch?.[1] ?? '',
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
  if (url === 'about:blank') {
    throw upstreamError('页面被重置为 about:blank：可能触发风控，稍后重试');
  }
}

/**
 * 用采集浏览器打开 BOSS 岗位链接，抓取可核对的草稿（不落库）。
 *
 * 复用「项目打开岗位」的标签页：用户能直接看到页面，
 * 之后点「立即沟通」也不需要再开一个窗口。
 */
export async function fetchBossJobDraft(rawUrl: string): Promise<BossJobDraft> {
  const url = normalizeCrawlUrl(rawUrl);
  const client = await getBrowserClient();
  const { targetId, sessionId } = await ensureJobPage(client);

  await client.send('Page.enable', {}, sessionId).catch(() => undefined);
  await client.send('Runtime.enable', {}, sessionId).catch(() => undefined);

  await client.send('Page.navigate', { url }, sessionId, 20_000);
  await client.send('Target.activateTarget', { targetId }).catch(() => undefined);

  const deadline = Date.now() + WAIT_TIMEOUT_MS;
  let lastUrl = '';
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
    if (current && current !== lastUrl) {
      lastUrl = current;
      assertPageUsable(current);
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
}
