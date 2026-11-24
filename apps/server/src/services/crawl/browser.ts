/**
 * 采集用的浏览器：Playwright + 本机 Chrome + 持久化 profile。
 *
 * 为什么用 `channel: 'chrome'`：复用你机器上已装的 Chrome，不用再下 100MB Chromium；
 * 也因为是真实 Chrome，登录态、指纹都更接近日常浏览器。
 *
 * profile 存在 `data/pw-profile`：第一次扫码登录之后，cookie 留在里面，下次免登。
 */

import { chromium } from 'playwright';
import type { BrowserContext } from 'playwright';
import { env } from '../../env';

let context: BrowserContext | null = null;

/** 拿全局单例 context（懒启动）。 */
export async function getBrowserContext(): Promise<BrowserContext> {
  if (context) return context;

  context = await chromium.launchPersistentContext(env.CRAWL_PROFILE_DIR, {
    channel: 'chrome',
    headless: env.CRAWL_HEADLESS,
    viewport: { width: 1360, height: 900 },
    locale: 'zh-CN',
    // 去掉最明显的「自动化」标记；这不是为了对抗风控，只是让页面少弹干扰
    args: ['--disable-blink-features=AutomationControlled'],
  });

  return context;
}

/** 关掉浏览器（优雅退出或采集中断时调用）。 */
export async function closeBrowserContext(): Promise<void> {
  if (!context) return;
  await context.close().catch(() => undefined);
  context = null;
}

/** 是否已有窗口开着（前端提示用）。 */
export function hasBrowserContext(): boolean {
  return context !== null;
}

/** 拿已存在的 context（不启动）；登录状态检查用。 */
export function existingContext(): BrowserContext | null {
  return context;
}
