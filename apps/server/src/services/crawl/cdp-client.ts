/**
 * 极简 CDP 客户端：自己拉 Chrome、连上调试口、发命令。
 *
 * 为什么不用 Playwright：BOSS 会检测 Playwright 注入的 CDP 会话，几秒内把页面
 * 跳到 about:blank；换成裸 CDP 后页面稳定（实测 11 秒不跳）。jobpilot 也是这么做的。
 *
 * 只实现用得到的命令：Target / Page / Runtime / Network。
 */

import { execFileSync, spawn } from 'node:child_process';
import { existsSync } from 'node:fs';
import { join } from 'node:path';
import { env } from '../../env';
import { upstreamError } from '../../lib/errors';

/** 调试端口（可用环境变量覆盖）。 */
export const CDP_PORT = Number(process.env['CRAWL_CDP_PORT'] ?? 9444);

const CHROME_CANDIDATES = [
  'C:/Program Files/Google/Chrome/Application/chrome.exe',
  'C:/Program Files (x86)/Google/Chrome/Application/chrome.exe',
  join(process.env['LOCALAPPDATA'] ?? '', 'Google/Chrome/Application/chrome.exe'),
];

/** CDP 响应。 */
interface CdpResponse {
  id?: number;
  result?: Record<string, unknown>;
  error?: { message?: string; code?: number };
}

/** 找 Chrome 可执行文件。 */
export function chromePath(): string {
  const hit = CHROME_CANDIDATES.find((candidate) => candidate.length > 0 && existsSync(candidate));
  if (!hit) throw upstreamError('没找到本机 Chrome，请先安装 Chrome');
  return hit;
}

/** 探调试口；返回 browser 级 ws 地址，没有则 null。 */
export async function probeDebug(port = CDP_PORT): Promise<string | null> {
  try {
    const response = await fetch(`http://127.0.0.1:${port}/json/version`, {
      signal: AbortSignal.timeout(1500),
    });
    if (!response.ok) return null;
    const body = (await response.json()) as { webSocketDebuggerUrl?: string };
    return body.webSocketDebuggerUrl ?? null;
  } catch {
    return null;
  }
}

/** 拉一台带调试口的 Chrome（独立 profile，不动你日常浏览器）。 */
export function launchChrome(port = CDP_PORT): void {
  const child = spawn(
    chromePath(),
    [
      `--remote-debugging-port=${port}`,
      '--remote-allow-origins=*',
      `--user-data-dir=${env.CRAWL_PROFILE_DIR}`,
      '--no-first-run',
      '--no-default-browser-check',
      '--window-size=1280,900',
      'about:blank',
    ],
    { detached: true, stdio: 'ignore' },
  );

  child.unref();
}

/** 只杀「命令行里带本 profile」的 Chrome，绝不碰你日常开着的窗口。 */
export function killProfileChrome(): void {
  const profile = env.CRAWL_PROFILE_DIR.replace(/\\/g, '\\\\');
  const script = [
    "$ErrorActionPreference='SilentlyContinue'",
    `Get-CimInstance Win32_Process -Filter "Name='chrome.exe'" | Where-Object { $_.CommandLine -like '*${profile}*' } | ForEach-Object { Stop-Process -Id $_.ProcessId -Force }`,
  ].join('; ');

  try {
    execFileSync('powershell.exe', ['-NoProfile', '-Command', script], { timeout: 15_000 });
  } catch {
    // 杀不到就交给后续流程报错
  }
}

/** 一条 CDP 连接。 */
export class CdpClient {
  private nextId = 0;
  private readonly pending = new Map<number, (message: CdpResponse) => void>();

  private constructor(private readonly ws: WebSocket) {
    ws.addEventListener('message', (event: MessageEvent) => {
      const message = JSON.parse(String(event.data)) as CdpResponse;
      if (typeof message.id === 'number') {
        this.pending.get(message.id)?.(message);
        this.pending.delete(message.id);
      }
    });
  }

  /** 连上调试口。 */
  static async connect(port = CDP_PORT): Promise<CdpClient> {
    const url = await probeDebug(port);
    if (!url) throw upstreamError('Chrome 调试口没就绪');

    const ws = new WebSocket(url);
    await new Promise<void>((resolve, reject) => {
      ws.addEventListener('open', () => resolve(), { once: true });
      ws.addEventListener('error', () => reject(new Error('连接调试口失败')), { once: true });
    });

    return new CdpClient(ws);
  }

  /** 发一条命令；`sessionId` 用于页面级会话（flatten 模式）。 */
  send<T = Record<string, unknown>>(
    method: string,
    params: Record<string, unknown> = {},
    sessionId?: string,
    timeoutMs = 10_000,
  ): Promise<T> {
    const id = ++this.nextId;

    return new Promise<T>((resolve, reject) => {
      // 页面崩溃/导航中时 CDP 可能永远不回包，必须自带超时，否则任务会挂死
      const timer = setTimeout(() => {
        this.pending.delete(id);
        reject(new Error(`${method} 超时（${timeoutMs}ms）`));
      }, timeoutMs);

      this.pending.set(id, (message) => {
        clearTimeout(timer);
        if (message.error) {
          reject(new Error(`${method} 失败：${message.error.message ?? 'unknown'}`));
          return;
        }
        resolve((message.result ?? {}) as T);
      });

      this.ws.send(JSON.stringify({ id, method, params, sessionId }));
    });
  }

  /** 关连接（不关浏览器）。 */
  close(): void {
    this.ws.close();
  }
}

let cached: CdpClient | null = null;

/** 拿全局连接；没启动就自己拉一台并等调试口。 */
export async function getBrowserClient(): Promise<CdpClient> {
  if (cached) return cached;

  if (!(await probeDebug())) {
    launchChrome();
    const deadline = Date.now() + 20_000;
    while (Date.now() < deadline) {
      if (await probeDebug()) break;
      await new Promise((resolve) => setTimeout(resolve, 400));
    }
    if (!(await probeDebug())) throw upstreamError('Chrome 启动超时（调试口没起来）');
  }

  cached = await CdpClient.connect();
  return cached;
}

/** 丢掉缓存的连接（浏览器被关掉后调用）。 */
export function resetClient(): void {
  cached?.close();
  cached = null;
}
