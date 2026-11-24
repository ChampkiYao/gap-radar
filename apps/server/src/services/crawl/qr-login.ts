/**
 * 页面内扫码登录：拿二维码 → 轮询扫码/确认 → dispatcher 换 cookie → 灌进浏览器。
 *
 * 协议参考 jobpilot：
 * 1. POST captcha/randkey → qrId（二维码内容就是这个字符串）
 * 2. GET qrcode/scan?uuid=qrId 直到 scaned
 * 3. GET qrcode/scanLogin?qrId=qrId 直到 scaned && login
 * 4. GET qrcode/dispatcher?qrId=qrId&pk=cpc_user_sign_up → Set-Cookie 登录态
 * 5. 把 cookie 写进 Edge/Chrome 的 profile，采集直接复用
 */

import QRCode from 'qrcode';
import { z } from 'zod';
import { upstreamError } from '../../lib/errors';
import { getBrowserClient } from './cdp-client';

const BASE = 'https://www.zhipin.com';
const UA =
  'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/126.0.0.0 Safari/537.36';
const PK = 'cpc_user_sign_up';
const EXPIRE_MS = 180_000;

const HEADERS: Record<string, string> = {
  'user-agent': UA,
  accept: 'application/json, text/plain, */*',
  'accept-language': 'zh-CN,zh;q=0.9',
  referer: 'https://www.zhipin.com/web/user/',
};

/** 扫码状态。 */
export type QrStatus = 'waiting' | 'scanned' | 'confirmed' | 'expired' | 'failed';

interface QrState {
  qrId: string;
  createdAt: number;
  scanned: boolean;
}

let state: QrState | null = null;
const cookieJar = new Map<string, string>();

/** 收集 Set-Cookie（名字 → 值）。 */
function captureCookies(response: Response): void {
  const lines = response.headers.getSetCookie?.() ?? [];
  for (const line of lines) {
    const pair = line.split(';')[0] ?? '';
    const index = pair.indexOf('=');
    if (index > 0) {
      cookieJar.set(pair.slice(0, index).trim(), pair.slice(index + 1).trim());
    }
  }
}

const randSchema = z.object({
  code: z.number().optional(),
  message: z.string().optional(),
  zpData: z.object({ qrId: z.string() }).optional(),
});

/** 生成二维码（返回可直接放进 img 的 dataURL）。 */
export async function startQrLogin(): Promise<{ qrId: string; imageDataUrl: string; expiresIn: number }> {
  cookieJar.clear();

  const response = await fetch(`${BASE}/wapi/zppassport/captcha/randkey`, {
    method: 'POST',
    headers: { ...HEADERS, 'content-type': 'application/json' },
    body: '{}',
  });
  captureCookies(response);

  const payload: unknown = await response.json().catch(() => null);
  const parsed = randSchema.safeParse(payload);
  const qrId = parsed.success ? parsed.data.zpData?.qrId : undefined;

  if (!qrId) {
    throw upstreamError(
      `获取二维码失败：${parsed.success ? (parsed.data.message ?? '响应没带 qrId') : '响应不是合法 JSON'}`,
    );
  }

  state = { qrId, createdAt: Date.now(), scanned: false };

  const imageDataUrl = await QRCode.toDataURL(qrId, { margin: 1, width: 260 });

  return { qrId, imageDataUrl, expiresIn: Math.round(EXPIRE_MS / 1000) };
}

/** 把扫码拿到的 cookie 灌进浏览器 profile。 */
async function injectCookies(): Promise<void> {
  const client = await getBrowserClient();
  const cookies = [...cookieJar.entries()].map(([name, value]) => ({
    name,
    value,
    domain: '.zhipin.com',
    path: '/',
    secure: true,
  }));

  await client.send('Storage.setCookies', { cookies });
}

/** 轮询：扫码 → 确认 → 换 cookie → 写入浏览器。 */
export async function pollQrLogin(): Promise<{ status: QrStatus; message?: string }> {
  const current = state;
  if (!current) return { status: 'expired', message: '请重新生成二维码' };

  if (Date.now() - current.createdAt > EXPIRE_MS) {
    state = null;
    return { status: 'expired', message: '二维码已过期，请刷新' };
  }

  // 第一步：等手机扫
  if (!current.scanned) {
    const response = await fetch(
      `${BASE}/wapi/zppassport/qrcode/scan?uuid=${encodeURIComponent(current.qrId)}`,
      { headers: HEADERS },
    );
    captureCookies(response);

    const payload: unknown = await response.json().catch(() => null);
    const scaned =
      typeof payload === 'object' && payload !== null && (payload as Record<string, unknown>)['scaned'] === true;

    if (!scaned) return { status: 'waiting' };

    current.scanned = true;

    // 换第二把钥匙（只用于刷新展示，失败不阻断）
    await fetch(`${BASE}/wapi/zppassport/captcha/getSecondKey?uuid=${encodeURIComponent(current.qrId)}`, {
      headers: HEADERS,
    })
      .then((res) => captureCookies(res))
      .catch(() => undefined);

    return { status: 'scanned' };
  }

  // 第二步：等 App 确认
  const response = await fetch(
    `${BASE}/wapi/zppassport/qrcode/scanLogin?qrId=${encodeURIComponent(current.qrId)}`,
    { headers: HEADERS },
  );
  captureCookies(response);

  const payload: unknown = await response.json().catch(() => null);
  const body = typeof payload === 'object' && payload !== null ? (payload as Record<string, unknown>) : null;

  if (!body || body['scaned'] !== true) return { status: 'scanned' };

  if (body['login'] !== true) {
    state = null;
    return { status: 'failed', message: '手机端取消了登录' };
  }

  // 第三步：dispatcher 换登录态
  const dispatch = await fetch(
    `${BASE}/wapi/zppassport/qrcode/dispatcher?qrId=${encodeURIComponent(current.qrId)}&pk=${PK}`,
    { headers: HEADERS },
  );
  captureCookies(dispatch);

  if (cookieJar.size === 0) {
    state = null;
    return { status: 'failed', message: '登录成功但没拿到 cookie，请改用窗口登录' };
  }

  try {
    await injectCookies();
  } catch (error) {
    state = null;
    return {
      status: 'failed',
      message: `cookie 写入浏览器失败：${error instanceof Error ? error.message : String(error)}`,
    };
  }

  state = null;
  return { status: 'confirmed' };
}
