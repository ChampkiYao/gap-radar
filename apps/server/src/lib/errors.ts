/**
 * 统一错误：业务代码只抛 `ApiError`，HTTP 层翻译成 `{ok:false,error}`。
 *
 * 好处：路由里不用手写 res.status(...).json(...)，也不会出现「有的接口返回字符串、
 * 有的返回数组」这种前端没法统一处理的情况。
 */

/** 业务错误码（前端可据此做不同提示）。 */
export type ErrorCode =
  | 'bad_request'
  | 'not_found'
  | 'conflict'
  | 'rate_limited'
  | 'llm_unavailable'
  | 'upstream_error'
  | 'internal';

/** 带 HTTP 语义的业务异常。 */
export class ApiError extends Error {
  readonly status: number;
  readonly code: ErrorCode;
  readonly details?: unknown;

  constructor(status: number, code: ErrorCode, message: string, details?: unknown) {
    super(message);
    this.name = 'ApiError';
    this.status = status;
    this.code = code;
    this.details = details;
  }
}

/** 400：参数不对。 */
export function badRequest(message: string, details?: unknown): ApiError {
  return new ApiError(400, 'bad_request', message, details);
}

/** 404：资源不存在。 */
export function notFound(message: string): ApiError {
  return new ApiError(404, 'not_found', message);
}

/** 409：状态冲突（重复导入、批次已在跑等）。 */
export function conflict(message: string): ApiError {
  return new ApiError(409, 'conflict', message);
}

/** 502：上游（LLM / BOSS）出错。 */
export function upstreamError(message: string, details?: unknown): ApiError {
  return new ApiError(502, 'upstream_error', message, details);
}

/** 503：依赖没配好（例如没填 LLM key）。 */
export function llmUnavailable(message: string): ApiError {
  return new ApiError(503, 'llm_unavailable', message);
}
