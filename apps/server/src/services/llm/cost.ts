/**
 * 花费估算：按 token 数 × 单价折算美元。
 *
 * 单价从 .env 读，不写死：不同服务商、不同时间的价格都在变。
 */

import { env } from '../../env';
import type { ChatUsage } from './client';

/** 输入/输出单价（美元 / 百万 token）。 */
export interface PriceTable {
  inputPerM: number;
  outputPerM: number;
}

/** 默认取 .env 的价格。 */
export function defaultPrices(): PriceTable {
  return {
    inputPerM: env.PRICE_INPUT_USD_PER_M,
    outputPerM: env.PRICE_OUTPUT_USD_PER_M,
  };
}

/** 单次调用花费（美元）。 */
export function costOf(usage: ChatUsage, prices: PriceTable = defaultPrices()): number {
  const input = (usage.promptTokens / 1_000_000) * prices.inputPerM;
  const output = (usage.completionTokens / 1_000_000) * prices.outputPerM;
  return input + output;
}

/** 总 token 数（成本统计里和花费一起展示）。 */
export function totalTokens(usage: ChatUsage): number {
  return usage.promptTokens + usage.completionTokens;
}
