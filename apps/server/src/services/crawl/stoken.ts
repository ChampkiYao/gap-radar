/**
 * `__zp_stoken__` 生成：BOSS 安全网关令牌。
 *
 * 流程（和 jobpilot 一致）：
 * 1. 接口返回 code 37，body 里带 `{seed, name, ts}`；
 * 2. 下载 `/web/common/security-js/{name}.js`（服务端混淆的安全脚本）；
 * 3. 用 Node 跑 `run_abc.cjs`，执行 `new ABC().z(seed, ts + 时区)`；
 * 4. 得到 token，写回 cookie 后重试接口。
 *
 * runner 是从 jobpilot 搬来的，它补齐了 canvas/plugins 等浏览器指纹。
 */

import { execFileSync } from 'node:child_process';
import { existsSync, mkdirSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { z } from 'zod';
import { DATA_DIR } from '../../env';
import { upstreamError } from '../../lib/errors';
import type { CdpClient } from './cdp-client';

const sleep = (ms: number): Promise<void> => new Promise((resolve) => setTimeout(resolve, ms));

/** 读浏览器里的某个 cookie 值。 */
async function readCookie(client: CdpClient, name: string): Promise<string | null> {
  const raw = await client.send<unknown>('Storage.getCookies', {});
  const parsed = z
    .object({
      cookies: z
        .array(z.object({ name: z.string(), value: z.string(), domain: z.string().default('') }))
        .default([]),
    })
    .safeParse(raw);

  if (!parsed.success) return null;

  const hit = parsed.data.cookies.find(
    (cookie) => cookie.name === name && cookie.domain.includes('zhipin'),
  );
  return hit?.value ?? null;
}

/**
 * 让浏览器自己算一枚 `__zp_stoken__`（jobpilot 同款做法）。
 *
 * 清掉旧 cookie → 打开搜索页 → 等站点自己的安全脚本写回新 cookie。
 * 页面可能几秒后被重置为空白，但 token 在那之前已经写进 cookie 了。
 */
export async function refreshStokenFromPage(client: CdpClient): Promise<string> {
  const before = await readCookie(client, '__zp_stoken__');

  const target = await client.send<{ targetId: string }>('Target.createTarget', {
    url: 'about:blank',
  });

  try {
    const attached = await client.send<{ sessionId: string }>('Target.attachToTarget', {
      targetId: target.targetId,
      flatten: true,
    });
    const sessionId = attached.sessionId;

    // 清掉旧的，逼站点重算
    await client
      .send('Network.deleteCookies', { name: '__zp_stoken__', domain: '.zhipin.com' })
      .catch(() => undefined);

    await client.send('Page.enable', {}, sessionId).catch(() => undefined);
    await client
      .send(
        'Page.navigate',
        { url: 'https://www.zhipin.com/web/geek/job?query=%E5%89%8D%E7%AB%AF&city=101280600&page=1' },
        sessionId,
      )
      .catch(() => undefined);

    const deadline = Date.now() + 15_000;
    while (Date.now() < deadline) {
      await sleep(400);
      const token = await readCookie(client, '__zp_stoken__');
      if (token && token.length > 20 && token !== before) return token;
    }

    throw upstreamError('等待站点写回 __zp_stoken__ 超时（页面可能被风控重置）');
  } finally {
    await client.send('Target.closeTarget', { targetId: target.targetId }).catch(() => undefined);
  }
}

/** 挑战参数。 */
export interface StokenChallenge {
  seed: string;
  name: string;
  ts: number;
}

const challengeSchema = z.object({
  zpData: z
    .object({
      seed: z.string().optional(),
      name: z.string().optional(),
      ts: z.union([z.number(), z.string()]).optional(),
    })
    .optional(),
});

/** 从 code 37 的响应里抠出挑战。 */
export function parseChallenge(payload: unknown): StokenChallenge | null {
  const parsed = challengeSchema.safeParse(payload);
  if (!parsed.success) return null;

  const data = parsed.data.zpData;
  if (!data?.seed || !data.name || data.ts === undefined) return null;

  const ts = typeof data.ts === 'string' ? Number(data.ts) : data.ts;
  if (!Number.isFinite(ts)) return null;

  return { seed: data.seed, name: data.name, ts };
}

const JS_DIR = join(DATA_DIR, 'boss-security');
const RUNNER = join(dirname(fileURLToPath(import.meta.url)), 'assets', 'run_abc.cjs');

/** 下载并缓存安全脚本；同名脚本只下一次。 */
async function ensureSecurityJs(
  session: { cookieHeader: string; userAgent: string },
  name: string,
): Promise<string> {
  const file = join(JS_DIR, `${name}.js`);
  if (existsSync(file)) return file;

  mkdirSync(JS_DIR, { recursive: true });

  const url = `https://www.zhipin.com/web/common/security-js/${encodeURIComponent(name)}.js`;
  const response = await fetch(url, {
    headers: {
      cookie: session.cookieHeader,
      'user-agent': session.userAgent,
      referer: 'https://www.zhipin.com/web/geek/job',
      accept: '*/*',
    },
  });

  const code = await response.text();
  if (!response.ok || code.length < 200) {
    throw upstreamError(`安全脚本下载失败（HTTP ${response.status}，${code.length} 字节）`);
  }

  writeFileSync(file, code, 'utf8');
  return file;
}

/** 用已下载的脚本算 token（抽出来便于单测/复用）。 */
export function computeStokenFromFile(jsFile: string, challenge: StokenChallenge): string {
  try {
    const stdout = execFileSync(
      process.execPath,
      [RUNNER, jsFile, challenge.seed, String(challenge.ts)],
      { encoding: 'utf8', timeout: 60_000, maxBuffer: 1024 * 1024 },
    );

    const token = stdout.trim();
    if (token.length < 10) throw new Error(`token 过短：${token.slice(0, 20)}`);
    return token;
  } catch (error) {
    throw upstreamError(
      `计算 __zp_stoken__ 失败：${error instanceof Error ? error.message : String(error)}`,
    );
  }
}

/** 下载脚本 + 计算 token。 */
export async function obtainStoken(
  session: { cookieHeader: string; userAgent: string },
  challenge: StokenChallenge,
): Promise<string> {
  const file = await ensureSecurityJs(session, challenge.name);
  return computeStokenFromFile(file, challenge);
}
