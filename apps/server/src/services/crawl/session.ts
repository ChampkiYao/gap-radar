/**
 * 登录会话：用裸 CDP 打开的 Chrome 完成登录（不走 Playwright）。
 *
 * 实测：Playwright 一接上，BOSS 几秒内把页面跳到 about:blank；
 * 裸 CDP 则稳定停留在登录页。所以登录与采集都走同一个 CdpClient。
 */

import { copyFileSync, existsSync, mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import Database from 'better-sqlite3';
import { badRequest } from '../../lib/errors';
import { hasAuthCookie } from './boss';
import {
  CDP_PORT,
  browserProfileDir,
  getBrowserClient,
  killProfileChrome,
  probeDebug,
  resetClient,
  resolveBrowser,
} from './cdp-client';
import type { CdpClient } from './cdp-client';

/** 登录状态。 */
export interface LoginStatus {
  browserOpen: boolean;
  loggedIn: boolean;
  finalUrl: string | null;
  profileDir: string;
  /** 实际使用的浏览器（chrome / edge）。 */
  browser: 'chrome' | 'edge';
}

interface CdpTarget {
  id: string;
  type: string;
  url?: string;
}

const LOGIN_URL = 'https://www.zhipin.com/web/user/?ka=header-login';
const HOME_URL = 'https://www.zhipin.com/web/geek/job';

/** 当前页是不是登录页（用来识别「cookie 还在但会话已失效」）。 */
function isLoginUrl(url: string): boolean {
  return /\/web\/user|\/login/i.test(url);
}

/** 从 profile 的 cookie 库读登录态（浏览器关闭时用）。 */
function readAuthCookiesFromDb(): boolean {
  const cookieFile = join(browserProfileDir(), 'Default', 'Network', 'Cookies');
  if (!existsSync(cookieFile)) return false;

  const tempDir = mkdtempSync(join(tmpdir(), 'gap-radar-cookies-'));
  const tempFile = join(tempDir, 'Cookies');

  try {
    copyFileSync(cookieFile, tempFile);
    for (const suffix of ['-wal', '-shm']) {
      const extra = `${cookieFile}${suffix}`;
      if (existsSync(extra)) copyFileSync(extra, `${tempFile}${suffix}`);
    }

    const db = new Database(tempFile, { readonly: true, fileMustExist: true });
    try {
      const placeholders = AUTH_NAMES.map(() => '?').join(',');
      const rows = db
        .prepare(
          `select name from cookies where host_key like '%zhipin%' and name in (${placeholders})`,
        )
        .all(...AUTH_NAMES) as Array<{ name: string }>;
      return rows.length > 0;
    } finally {
      db.close();
    }
  } catch {
    return false;
  } finally {
    rmSync(tempDir, { recursive: true, force: true });
  }
}

const AUTH_NAMES = ['bst', 'zp_token', 'wt2', 'zp_at', 'at'];

/** 列出当前打开的页面。 */
async function listTargets(): Promise<CdpTarget[]> {
  try {
    const response = await fetch(`http://127.0.0.1:${CDP_PORT}/json/list`, {
      signal: AbortSignal.timeout(1500),
    });
    if (!response.ok) return [];
    return (await response.json()) as CdpTarget[];
  } catch {
    return [];
  }
}

/** 查登录状态：浏览器开着就读实时 cookie，关着就读 profile 库。 */
export async function getLoginStatus(): Promise<LoginStatus> {
  const debug = await probeDebug();

  if (!debug) {
    return {
      browserOpen: false,
      loggedIn: readAuthCookiesFromDb(),
      finalUrl: null,
      profileDir: browserProfileDir(),
      browser: resolveBrowser().name,
    };
  }

  const client = await getBrowserClient();

  let cookies: Array<{ name: string; value: string }> = [];

  // 浏览器级会话用 Storage.getCookies 最稳（Network.getCookies 需要页面级会话）
  try {
    const result = await client.send<{ cookies: Array<{ name: string; value: string }> }>(
      'Storage.getCookies',
      {},
      undefined,
      4000,
    );
    cookies = result.cookies ?? [];
  } catch {
    cookies = [];
  }

  if (cookies.length === 0) {
    try {
      const result = await client.send<{ cookies: Array<{ name: string; value: string }> }>(
        'Network.getCookies',
        { urls: ['https://www.zhipin.com/'] },
      );
      cookies = result.cookies ?? [];
    } catch {
      cookies = [];
    }
  }

  const page = (await listTargets()).find(
    (target) =>
      target.type === 'page' &&
      typeof target.url === 'string' &&
      target.url.startsWith('https://www.zhipin.com'),
  );

  // 实时 cookie 读不到（Chrome 刚启动 / Network 域未就绪）时，回退读 profile，
  // 否则「浏览器开着」会被误判成未登录。
  const liveLoggedIn = hasAuthCookie(cookies);
  const pageLogin = page !== undefined && isLoginUrl(page.url ?? '');

  return {
    browserOpen: true,
    // 页面停在登录页 = 会话已失效：cookie 还在也不能算登录
    loggedIn: !pageLogin && (liveLoggedIn || readAuthCookiesFromDb()),
    finalUrl: page?.url ?? null,
    profileDir: browserProfileDir(),
    browser: resolveBrowser().name,
  };
}

/** 打开登录窗口；已登录则直接打开 BOSS 岗位页（避免误以为要登录）。 */
export async function openLoginPage(): Promise<LoginStatus> {
  // 先清掉「没有调试口」的旧窗口（比如上一版用普通 Chrome 开的），否则 profile 被占
  if (!(await probeDebug())) {
    killProfileChrome();
    await new Promise((resolve) => setTimeout(resolve, 800));
  }

  const client = await getBrowserClient();
  const status = await getLoginStatus();

  const existing = (await listTargets()).find(
    (target) => target.type === 'page' && (target.url ?? '').startsWith('https://www.zhipin.com'),
  );

  if (existing) {
    await client.send('Target.activateTarget', { targetId: existing.id });
    // 已经停在登录页但实际已登录：导航回岗位页
    if (status.loggedIn && isLoginUrl(existing.url ?? '')) {
      await client.send('Page.navigate', { url: HOME_URL });
    }
  } else {
    await client.send('Target.createTarget', { url: status.loggedIn ? HOME_URL : LOGIN_URL });
  }

  await new Promise((resolve) => setTimeout(resolve, 2000));
  return getLoginStatus();
}

/** 确认登录：读实时状态（登录窗口保持打开，方便你继续操作）。 */
export async function verifyLogin(): Promise<LoginStatus> {
  return getLoginStatus();
}

/** 只允许 zhipin.com 的链接（采集 profile 只对 BOSS 有登录态）。 */
export function normalizeCrawlUrl(raw: string): string {
  const trimmed = raw.trim();
  const withScheme = /^https?:\/\//i.test(trimmed) ? trimmed : `https://${trimmed}`;

  let parsed: URL;
  try {
    parsed = new URL(withScheme);
  } catch {
    throw badRequest('链接格式不对');
  }

  if (!/(^|\.)zhipin\.com$/i.test(parsed.hostname)) {
    throw badRequest('只支持 zhipin.com 的链接');
  }
  return parsed.toString();
}

/** 复用「项目打开岗位」的标签页，避免每点一次就多一个窗口。 */
let jobTabTargetId: string | null = null;

/**
 * 确保有一个「项目打开岗位」的标签页，返回可发页面级命令的会话。
 *
 * 抓 JD 与打开链接共用同一个标签页；没有就新建一个空白页，由调用方导航。
 */
export async function ensureJobPage(
  client: CdpClient,
): Promise<{ targetId: string; sessionId: string }> {
  const targets = await listTargets();

  const reusable = jobTabTargetId
    ? targets.find((target) => target.id === jobTabTargetId && target.type === 'page')
    : undefined;

  if (reusable) {
    const { sessionId } = await client.send<{ sessionId: string }>('Target.attachToTarget', {
      targetId: reusable.id,
      flatten: true,
    });
    return { targetId: reusable.id, sessionId };
  }

  const created = await client.send<{ targetId: string }>('Target.createTarget', {
    url: 'about:blank',
  });
  jobTabTargetId = created.targetId;

  const { sessionId } = await client.send<{ sessionId: string }>('Target.attachToTarget', {
    targetId: created.targetId,
    flatten: true,
  });
  return { targetId: created.targetId, sessionId };
}

/**
 * 用采集浏览器（带登录态）打开岗位链接。
 *
 * 复用上次打开的岗位标签页；不复用采集任务正在跑的标签页，避免打断采集。
 */
export async function openUrlInCrawlBrowser(
  rawUrl: string,
): Promise<{ url: string; loggedIn: boolean }> {
  const url = normalizeCrawlUrl(rawUrl);
  const client = await getBrowserClient();
  const { targetId, sessionId } = await ensureJobPage(client);

  await client.send('Page.navigate', { url }, sessionId, 15_000);
  await client.send('Target.activateTarget', { targetId }).catch(() => undefined);

  // 给页面一点时间跳转，再读登录态
  await new Promise((resolve) => setTimeout(resolve, 1500));
  const status = await getLoginStatus();
  return { url, loggedIn: status.loggedIn };
}

/** 退出登录：关掉本 profile 的 Chrome 并删本地登录态。 */
export async function logoutCrawlSession(): Promise<{ cleared: boolean; profileDir: string }> {
  killProfileChrome();
  resetClient();

  const dir = browserProfileDir();
  if (!/pw-profile(-edge)?$/.test(dir.replace(/\\/g, '/'))) {
    throw badRequest(`拒绝清理非预期目录：${dir}`);
  }

  rmSync(dir, { recursive: true, force: true });
  await new Promise((resolve) => setTimeout(resolve, 500));

  return { cleared: true, profileDir: dir };
}
