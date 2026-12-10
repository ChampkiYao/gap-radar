/**
 * 采集的 CDP 实现：导航、截获 joblist、补详情。
 *
 * 思路和 jobpilot 一致：不解析 DOM，也不让 Playwright 接管浏览器；
 * 用裸 CDP 开页面 + 注入一段 fetch/XHR 钩子，把页面自己发的接口数据捞出来。
 */

import { z } from 'zod';
import { upstreamError } from '../../lib/errors';
import type { CdpClient } from './cdp-client';
import { parseSearchPayload } from './boss';
import type { BossJobSummary } from './boss';

/** 截获脚本：挂在页面脚本之前，抓 joblist 的响应。 */
const CAPTURE_HOOK = `(() => {
  const store = (data) => { try { window.__gapJoblist = data; } catch (e) {} };
  if (!window.fetch) return;
  const origFetch = window.fetch;
  window.fetch = async function (...args) {
    const res = await origFetch.apply(this, args);
    try {
      const url = typeof args[0] === 'string' ? args[0] : (args[0] && args[0].url) || '';
      if (url.includes('/wapi/zpgeek/search/joblist.json')) {
        res.clone().json().then(store).catch(() => {});
      }
    } catch (e) {}
    return res;
  };
  const OrigXHR = window.XMLHttpRequest;
  if (!OrigXHR) return;
  const open = OrigXHR.prototype.open;
  const send = OrigXHR.prototype.send;
  OrigXHR.prototype.open = function (method, url, ...rest) {
    this.__gapUrl = url;
    return open.call(this, method, url, ...rest);
  };
  OrigXHR.prototype.send = function (...args) {
    this.addEventListener('load', () => {
      try {
        if (String(this.__gapUrl || '').includes('/wapi/zpgeek/search/joblist.json')) {
          store(JSON.parse(this.responseText));
        }
      } catch (e) {}
    });
    return send.apply(this, args);
  };
})();`;

/** 一个页面会话。 */
export interface SearchSession {
  targetId: string;
  sessionId: string;
}

/** 发一条页面级命令。 */
function sendToPage<T>(
  client: CdpClient,
  sessionId: string,
  method: string,
  params: Record<string, unknown> = {},
): Promise<T> {
  return client.send<T>(method, params, sessionId);
}

/** 在页面里执行表达式并取值。 */
export async function evaluate<T>(
  client: CdpClient,
  sessionId: string,
  expression: string,
  awaitPromise = false,
): Promise<T | null> {
  const result = await sendToPage<{
    result?: { value?: T; description?: string };
    exceptionDetails?: { text?: string };
  }>(client, sessionId, 'Runtime.evaluate', {
    expression,
    returnByValue: true,
    awaitPromise,
  });

  if (result.exceptionDetails) return null;
  return result.result?.value ?? null;
}

/**
 * 开一个「空白页」并挂好钩子。
 *
 * 整个任务复用这一个标签页：每页只做 Page.navigate。
 * 每页新开标签会明显提高被判定为自动化的概率。
 */
export async function createSearchSession(client: CdpClient): Promise<SearchSession> {
  const target = await client.send<{ targetId: string }>('Target.createTarget', {
    url: 'about:blank',
  });
  const attached = await client.send<{ sessionId: string }>('Target.attachToTarget', {
    targetId: target.targetId,
    flatten: true,
  });

  const sessionId = attached.sessionId;

  await sendToPage(client, sessionId, 'Page.enable');
  await sendToPage(client, sessionId, 'Runtime.enable');
  await sendToPage(client, sessionId, 'Page.addScriptToEvaluateOnNewDocument', {
    source: CAPTURE_HOOK,
  });

  return { targetId: target.targetId, sessionId };
}

/** 在已有标签页里导航并等 joblist。 */
export async function navigateSearch(
  client: CdpClient,
  session: SearchSession,
  url: string,
): Promise<BossJobSummary[]> {
  await sendToPage(client, session.sessionId, 'Page.navigate', { url });
  return waitForJoblist(client, session);
}

/** 打开搜索页并截获 joblist（一次性：建页 + 导航）。 */
export async function openSearchPage(
  client: CdpClient,
  url: string,
): Promise<SearchSession> {
  const session = await createSearchSession(client);
  await sendToPage(client, session.sessionId, 'Page.navigate', { url });
  return session;
}

/** 轮询等页面拿到 joblist（最多 30 秒）；中途识别登录页/安全页直接报错。 */
export async function waitForJoblist(
  client: CdpClient,
  session: SearchSession,
  timeoutMs = 30_000,
): Promise<BossJobSummary[]> {
  const deadline = Date.now() + timeoutMs;
  let lastUrl = '';

  while (Date.now() < deadline) {
    const text = await evaluate<string>(
      client,
      session.sessionId,
      'window.__gapJoblist ? JSON.stringify(window.__gapJoblist) : ""',
    ).catch(() => null);

    if (text && text.length > 2) {
      let payload: unknown;
      try {
        payload = JSON.parse(text);
      } catch {
        throw upstreamError('joblist 截获到的不是合法 JSON');
      }
      return parseSearchPayload(payload);
    }

    // 页面被踢回登录页 / 安全校验页 / 空白页时，不用等满 30 秒
    const url = await evaluate<string>(client, session.sessionId, 'location.href').catch(
      () => null,
    );

    if (url && url !== lastUrl) {
      lastUrl = url;

      if (url.includes('/web/user/') || url.includes('passport')) {
        throw upstreamError(`页面跳到了登录页（${url}）：登录态失效，请重新登录`);
      }
      if (url.includes('security.html')) {
        throw upstreamError(`页面进入安全校验（${url}）：需要人工过验证，过完点「续爬」`);
      }
      if (url === 'about:blank') {
        throw upstreamError('页面被重置为 about:blank：可能触发风控或浏览器被关闭');
      }
    }

    await new Promise((resolve) => setTimeout(resolve, 800));
  }

  throw upstreamError(
    `30 秒内没截到职位列表（当前地址：${lastUrl || '未知'}）。可能是未登录、验证码，或页面结构变化`,
  );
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

/** 在页面上下文里请求详情接口拿 JD。 */
export async function fetchJobDetail(
  client: CdpClient,
  session: SearchSession,
  job: BossJobSummary,
): Promise<string> {
  if (!job.securityId) return '';

  const expression = `(async () => {
    try {
      const url = '/wapi/zpgeek/job/detail.json?securityId=' + encodeURIComponent(${JSON.stringify(job.securityId)}) + '&lid=' + encodeURIComponent(${JSON.stringify(job.lid)});
      const res = await fetch(url, { headers: { accept: 'application/json' } });
      return await res.text();
    } catch (e) { return ''; }
  })()`;

  const text = await evaluate<string>(client, session.sessionId, expression, true);
  if (!text) return '';

  let payload: unknown;
  try {
    payload = JSON.parse(text);
  } catch {
    return '';
  }

  const parsed = detailSchema.safeParse(payload);
  if (!parsed.success) return '';

  const info = parsed.data.zpData?.jobInfo;
  return info?.jobDescription ?? info?.jobDesc ?? info?.postDescription ?? '';
}

/** 关掉页面。 */
export async function closeSearchPage(client: CdpClient, session: SearchSession): Promise<void> {
  await client
    .send('Target.closeTarget', { targetId: session.targetId })
    .catch(() => undefined);
}
