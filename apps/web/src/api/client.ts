/**
 * HTTP 客户端：统一解包 `{ok,data|error}` 信封。
 *
 * 这样页面里只写 `const jobs = await request<PageResult<JobListItem>>('/jobs')`，
 * 不用每处都判断 res.ok；失败统一抛 ApiClientError，交给调用方 catch。
 */

import type { ApiFail } from '@gap/shared';

/** 业务请求失败。 */
export class ApiClientError extends Error {
  readonly status: number;
  readonly code: string;

  constructor(status: number, code: string, message: string) {
    super(message);
    this.name = 'ApiClientError';
    this.status = status;
    this.code = code;
  }
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null;
}

function isApiFail(value: unknown): value is ApiFail {
  return isRecord(value) && value['ok'] === false && isRecord(value['error']);
}

/** 把技术错误翻译成人话；认不出来的原样返回。 */
function friendlyMessage(message: string): string {
  if (/code 37|安全校验|风控/.test(message)) {
    return 'BOSS 要求安全验证：去「采集」页重新扫码登录后再试';
  }
  if (/符合 schema|校验失败|输出字段|不是合法 JSON/.test(message)) {
    return '数据格式异常：刷新后重试一次；还不行就删掉这条记录重来';
  }
  if (/fetch failed|Failed to fetch|ECONNREFUSED|EADDRINUSE|NetworkError/i.test(message)) {
    return '服务没连上：确认 Gap Radar 服务在运行（双击 start.bat 或 pnpm start）';
  }
  if (/401|403/.test(message)) {
    return '没有权限或登录已失效，请刷新页面重试';
  }
  return message;
}

/** 发请求并解包；`path` 不含 `/api` 前缀。 */
export async function request<T>(path: string, init?: RequestInit): Promise<T> {
  const response = await fetch(`/api${path}`, {
    ...init,
    headers: {
      'Content-Type': 'application/json',
      ...(init?.headers ?? {}),
    },
  });

  const payload: unknown = await response.json().catch(() => null);

  if (isApiFail(payload)) {
    throw new ApiClientError(
      response.status,
      payload.error.code,
      friendlyMessage(payload.error.message),
    );
  }

  if (!response.ok) {
    throw new ApiClientError(response.status, 'http_error', `请求失败（HTTP ${response.status}）`);
  }

  if (!isRecord(payload) || payload['ok'] !== true || !('data' in payload)) {
    throw new ApiClientError(response.status, 'bad_response', '响应不是合法的 {ok,data} 结构');
  }

  return payload['data'] as T;
}

/** GET 快捷方式。 */
export function get<T>(path: string): Promise<T> {
  return request<T>(path, { method: 'GET' });
}

/** POST 快捷方式（自动 JSON 序列化）。 */
export function post<T>(path: string, body: unknown): Promise<T> {
  return request<T>(path, { method: 'POST', body: JSON.stringify(body) });
}
