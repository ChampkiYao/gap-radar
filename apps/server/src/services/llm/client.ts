/**
 * OpenAI 兼容接口的最小客户端。
 *
 * 只做三件事：拼请求、按状态码决定重试、把响应收敛成 `{content, usage}`。
 * 不引 SDK：本地工具一个 fetch 就够，少一层依赖也少一层黑盒。
 */

import { z } from 'zod';
import { llmUnavailable, upstreamError } from '../../lib/errors';
import type { LlmSettings } from '../settings/store';

export interface ChatMessage {
  role: 'system' | 'user' | 'assistant';
  content: string;
}

export interface ChatUsage {
  promptTokens: number;
  completionTokens: number;
}

export interface ChatResult {
  content: string;
  usage: ChatUsage;
}

/** 只校验我们真正读取的字段，其余原样忽略。 */
const completionSchema = z.object({
  choices: z
    .array(z.object({ message: z.object({ content: z.string() }) }))
    .min(1),
  usage: z
    .object({
      prompt_tokens: z.number().nonnegative(),
      completion_tokens: z.number().nonnegative(),
    })
    .optional(),
});

const sleep = (ms: number): Promise<void> => new Promise((resolve) => setTimeout(resolve, ms));

/**
 * 调一次 chat/completions，强制 JSON 输出。
 *
 * 重试策略：429 / 5xx / 网络错误重试（指数退避 1s、3s）；4xx 直接抛，重试没意义。
 */
export async function chatJson(
  settings: LlmSettings,
  messages: ChatMessage[],
  options: { retries?: number; signal?: AbortSignal } = {},
): Promise<ChatResult> {
  if (settings.apiKey.trim().length === 0) {
    throw llmUnavailable('还没配置 LLM Key，去「设置」页填一个，或在 .env 里设 LLM_API_KEY');
  }

  const retries = options.retries ?? 2;
  const url = `${settings.baseUrl.replace(/\/+$/, '')}/chat/completions`;

  let lastError: unknown;
  // 有些 OpenAI 兼容服务不认 reasoning_effort：撞 400 就去掉参数重发一次
  let useEffort = settings.reasoningEffort !== '';

  for (let attempt = 0; attempt <= retries; attempt += 1) {
    const signals = [AbortSignal.timeout(settings.timeoutMs)];
    if (options.signal) signals.push(options.signal);

    try {
      const response = await fetch(url, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          Authorization: `Bearer ${settings.apiKey}`,
        },
        body: JSON.stringify({
          model: settings.model,
          messages,
          temperature: settings.temperature,
          response_format: { type: 'json_object' },
          ...(useEffort ? { reasoning_effort: settings.reasoningEffort } : {}),
        }),
        signal: AbortSignal.any(signals),
      });

      if (!response.ok) {
        const body = await response.text().catch(() => '');

        // 不支持推理强度的服务会回 400：去掉参数立刻重发
        if (response.status === 400 && useEffort && /reasoning|effort|unsupported/i.test(body)) {
          useEffort = false;
          attempt -= 1;
          continue;
        }

        const retryable = response.status === 429 || response.status >= 500;

        if (retryable && attempt < retries) {
          lastError = new Error(`HTTP ${response.status}`);
          await sleep(1000 * 2 ** attempt);
          continue;
        }

        throw upstreamError(
          `LLM 返回 ${response.status}：${body.slice(0, 300) || response.statusText}`,
          { status: response.status },
        );
      }

      const raw: unknown = await response.json();
      const parsed = completionSchema.safeParse(raw);

      if (!parsed.success) {
        throw upstreamError('LLM 响应结构异常（缺少 choices[0].message.content）', parsed.error.issues);
      }

      const content = parsed.data.choices[0]?.message.content ?? '';
      const usage = parsed.data.usage;

      return {
        content,
        usage: {
          promptTokens: usage?.prompt_tokens ?? 0,
          completionTokens: usage?.completion_tokens ?? 0,
        },
      };
    } catch (error) {
      lastError = error;

      // 业务错误（4xx / 结构异常）不重试
      if (error instanceof Error && error.name === 'ApiError') throw error;
      if (!(error instanceof TypeError || (error instanceof Error && error.name === 'TimeoutError'))) {
        throw error;
      }
      if (attempt >= retries) break;
      await sleep(1000 * 2 ** attempt);
    }
  }

  throw upstreamError(
    `LLM 调用失败（已重试 ${retries} 次）：${lastError instanceof Error ? lastError.message : String(lastError)}`,
  );
}
