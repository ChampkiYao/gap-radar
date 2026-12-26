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

/** 支持的浏览器。 */
export type BrowserName = 'chrome' | 'edge';

interface BrowserSpec {
  paths: string[];
}

const BROWSERS: Record<BrowserName, BrowserSpec> = {
  chrome: {
    paths: [
      'C:/Program Files/Google/Chrome/Application/chrome.exe',
      'C:/Program Files (x86)/Google/Chrome/Application/chrome.exe',
      join(process.env['LOCALAPPDATA'] ?? '', 'Google/Chrome/Application/chrome.exe'),
    ],
  },
  edge: {
    paths: [
      'C:/Program Files (x86)/Microsoft/Edge/Application/msedge.exe',
      'C:/Program Files/Microsoft/Edge/Application/msedge.exe',
      join(process.env['LOCALAPPDATA'] ?? '', 'Microsoft/Edge/Application/msedge.exe'),
    ],
  },
};

/** 当前实际使用的浏览器。 */
export interface ActiveBrowser {
  name: BrowserName;
  path: string;
  /** 每个浏览器独立 profile，避免 cookie 库互踩。 */
  profileDir: string;
}

let cachedBrowser: ActiveBrowser | null = null;

/** 解析要用的浏览器：优先 .env 配置，没装就换成另一个。 */
export function resolveBrowser(): ActiveBrowser {
  if (cachedBrowser) return cachedBrowser;

  const preferred = env.CRAWL_BROWSER;
  const order: BrowserName[] = [preferred, preferred === 'edge' ? 'chrome' : 'edge'];

  for (const name of order) {
    const hit = BROWSERS[name].paths.find((candidate) => candidate.length > 0 && existsSync(candidate));
    if (hit) {
      cachedBrowser = {
        name,
        path: hit,
        profileDir:
          name === 'edge' ? `${env.CRAWL_PROFILE_DIR}-edge` : env.CRAWL_PROFILE_DIR,
      };
      return cachedBrowser;
    }
  }

  throw upstreamError('没找到 Edge 或 Chrome，请先安装其中一个');
}

/** 当前浏览器的 profile 目录。 */
export function browserProfileDir(): string {
  return resolveBrowser().profileDir;
}

/** 向后兼容：拿浏览器可执行文件。 */
export function chromePath(): string {
  return resolveBrowser().path;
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

/** 拉一台带调试口的浏览器（独立 profile，不动你日常浏览器）。 */
export function launchChrome(port = CDP_PORT): void {
  const browser = resolveBrowser();

  const child = spawn(
    browser.path,
    [
      `--remote-debugging-port=${port}`,
      '--remote-allow-origins=*',
      `--user-data-dir=${browser.profileDir}`,
      '--no-first-run',
      '--no-default-browser-check',
      '--window-size=1280,900',
      'about:blank',
    ],
    { detached: true, stdio: 'ignore' },
  );

  child.unref();
}

/** 只杀「命令行里带本 profile」的浏览器，绝不碰你日常开着的窗口。 */
export function killProfileChrome(): void {
  const browser = resolveBrowser();
  const exe = browser.name === 'edge' ? 'msedge.exe' : 'chrome.exe';
  // 用 String.Contains 而不是 -like：Windows 路径里的反斜杠在通配符里不是转义符，
  // 之前把 \ 写成 \\ 反而匹配不到，导致「关闭窗口」无效。
  const profile = browser.profileDir.replace(/'/g, "''");

  const script = [
    "$ErrorActionPreference='SilentlyContinue'",
    `Get-CimInstance Win32_Process -Filter "Name='${exe}'" | Where-Object { $_.CommandLine -and $_.CommandLine.Contains('${profile}') } | ForEach-Object { Stop-Process -Id $_.ProcessId -Force }`,
  ].join('; ');

  try {
    execFileSync('powershell.exe', ['-NoProfile', '-Command', script], { timeout: 15_000 });
  } catch {
    // 杀不到就交给后续流程报错
  }
}

/** CDP 响应。 */
interface CdpResponse {
  id?: number;
  result?: Record<string, unknown>;
  error?: { message?: string; code?: number };
}

/** 一条 CDP 连接。 */
export class CdpClient {
  private nextId = 0;
  private readonly pending = new Map<
    number,
    { resolve: (message: CdpResponse) => void; reject: (error: Error) => void }
  >();
  private closed = false;

  private constructor(private readonly ws: WebSocket) {
    ws.addEventListener('message', (event: MessageEvent) => {
      const message = JSON.parse(String(event.data)) as CdpResponse;
      if (typeof message.id === 'number') {
        this.pending.get(message.id)?.resolve(message);
        this.pending.delete(message.id);
      }
    });

    // 浏览器被关掉/重启时连接会断。必须监听：不清掉缓存的连接，
    // 下一次 getBrowserClient() 还会拿到这条死连接，createTarget 一直等到超时。
    ws.addEventListener('close', () => this.handleClosed('连接被关闭'));
    ws.addEventListener('error', () => this.handleClosed('连接出错'));
  }

  /** 连接还开着吗（下次发命令前先问这个）。 */
  isAlive(): boolean {
    return !this.closed && this.ws.readyState === 1;
  }

  private handleClosed(reason: string): void {
    if (this.closed) return;
    this.closed = true;

    for (const entry of this.pending.values()) {
      entry.reject(upstreamError(`调试连接已断开：${reason}，请重试`));
    }
    this.pending.clear();

    if (cached === this) cached = null;
  }

  /** 连上调试口。 */
  static async connect(port = CDP_PORT): Promise<CdpClient> {
    const url = await probeDebug(port);
    if (!url) throw upstreamError('浏览器调试口没就绪');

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
    if (!this.isAlive()) {
      resetClient();
      return Promise.reject(upstreamError('浏览器调试连接已断开，请重试'));
    }

    const id = ++this.nextId;

    return new Promise<T>((resolve, reject) => {
      // 页面崩溃/导航中时 CDP 可能永远不回包，必须自带超时，否则任务会挂死
      const timer = setTimeout(() => {
        this.pending.delete(id);
        reject(
          upstreamError(
            `${method} 超时（${timeoutMs}ms）：采集浏览器没有响应，已重置连接，请重试`,
          ),
        );
        // 浏览器可能已卡死/被关：丢掉缓存连接，下一次请求会重新连接或拉起浏览器
        resetClient();
      }, timeoutMs);

      this.pending.set(id, {
        resolve: (message) => {
          clearTimeout(timer);
          if (message.error) {
            reject(upstreamError(`${method} 失败：${message.error.message ?? 'unknown'}`));
            return;
          }
          resolve((message.result ?? {}) as T);
        },
        reject: (error) => {
          clearTimeout(timer);
          reject(error);
        },
      });

      try {
        this.ws.send(JSON.stringify({ id, method, params, sessionId }));
      } catch (error) {
        clearTimeout(timer);
        this.pending.delete(id);
        reject(
          upstreamError(
            `调试连接发送失败：${error instanceof Error ? error.message : String(error)}`,
          ),
        );
        resetClient();
      }
    });
  }

  /** 关连接（不关浏览器）。 */
  close(): void {
    this.ws.close();
  }
}

let cached: CdpClient | null = null;
/** 正在启动/连接中的那次调用；并发请求共用它，避免同时拉起多个浏览器。 */
let connecting: Promise<CdpClient> | null = null;

/** 拿全局连接；没启动就自己拉一台并等调试口。 */
export async function getBrowserClient(): Promise<CdpClient> {
  // 缓存的连接可能已经死了（用户手动关了采集窗口、浏览器崩了）。
  // 先用 /json/version 确认调试口还在，连不上就丢掉缓存重新来。
  if (cached && (!cached.isAlive() || !(await probeDebug()))) {
    resetClient();
  }
  if (cached) return cached;
  if (connecting) return connecting;

  const task = (async (): Promise<CdpClient> => {
    const waitForDebug = async (timeoutMs: number): Promise<boolean> => {
      const deadline = Date.now() + timeoutMs;
      while (Date.now() < deadline) {
        if (await probeDebug()) return true;
        await new Promise((resolve) => setTimeout(resolve, 400));
      }
      return false;
    };

    if (!(await probeDebug())) {
      launchChrome();
      if (!(await waitForDebug(20_000))) {
        // 常见原因：上次的浏览器进程还占着 profile。清掉再重试一次。
        killProfileChrome();
        resetClient();
        await new Promise((resolve) => setTimeout(resolve, 1000));
        launchChrome();

        if (!(await waitForDebug(20_000))) {
          throw upstreamError(
            '浏览器启动超时：可能上次的采集窗口还开着并占用 profile，请手动关掉采集窗口后重试',
          );
        }
      }
    }

    const client = await CdpClient.connect();
    cached = client;
    return client;
  })();

  connecting = task;
  try {
    return await task;
  } finally {
    if (connecting === task) connecting = null;
  }
}

/** 丢掉缓存的连接（浏览器被关掉后调用）。 */
export function resetClient(): void {
  cached?.close();
  cached = null;
}
