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
    throw new ApiClientError(response.status, payload.error.code, payload.error.message);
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
