/**
 * 薪资文案解析：把 BOSS 的 `10-15K·13薪` 这类字符串拆成可计算的数字。
 *
 * 为什么单独抽成纯函数：薪资是筛选与缺口分析的核心维度，但格式很脏
 * （`面议`、`15K以上`、`10-15K·13薪`、偶尔混入全角符号）。
 * 纯函数没有 IO，可以穷举测试；解析失败只返回 null，不影响导入。
 */

export interface ParsedSalary {
  /** 月薪下限（K）；`面议` 时为 null。 */
  min: number | null;
  /** 月薪上限（K）；`15K以上` 时只有 min。 */
  max: number | null;
  /** 年薪月数，默认 12，`·13薪` 记 13。 */
  months: number;
}

/** 默认年薪月数。 */
const DEFAULT_MONTHS = 12;

/** 允许的薪资格数上限，超过基本是脏数据（比如把 300000 当月薪）。 */
const MAX_MONTHS_SALARY_K = 1000;

/**
 * 解析一条薪资文案。
 *
 * 支持的写法：
 * - `10-15K` / `10~15K` / `10－15K`（含全角波浪、全角短横）
 * - `10-15K·13薪` / `10-15K·13薪`（中点可能是 `·` `•` ` `）
 * - `15K以上` / `15K起`
 * - `面议` / 空串 / 其他不可识别内容 → 全 null
 */
export function parseSalary(text: string): ParsedSalary {
  const raw = text.trim();
  if (raw.length === 0 || /面议|面谈/.test(raw)) {
    return { min: null, max: null, months: DEFAULT_MONTHS };
  }

  const months = extractMonths(raw);
  // 统一全角符号，再匹配「数字-数字K」
  const normalized = raw.replace(/[－—–~～]/g, '-').replace(/[０-９]/g, toHalfWidthDigit);

  const range = /(\d+(?:\.\d+)?)\s*-\s*(\d+(?:\.\d+)?)\s*[Kk千]/.exec(normalized);
  if (range) {
    const min = clampK(Number(range[1]));
    const max = clampK(Number(range[2]));
    if (min !== null && max !== null) {
      return { min: Math.min(min, max), max: Math.max(min, max), months };
    }
  }

  const single = /(\d+(?:\.\d+)?)\s*[Kk千]\s*(?:以上|起|\+)/.exec(normalized);
  if (single) {
    const min = clampK(Number(single[1]));
    if (min !== null) return { min, max: null, months };
  }

  // 兜底：只有一个「数字K」，既没区间也没「以上」——当成未知，不猜。
  return { min: null, max: null, months };
}

/** 提取 `·13薪` / `13薪` / `·14.5薪` 里的月数；取不到就 12。 */
function extractMonths(raw: string): number {
  const match = /(\d{2})\s*薪/.exec(raw);
  if (!match) return DEFAULT_MONTHS;
  const value = Number(match[1]);
  return Number.isFinite(value) && value >= 12 && value <= 24 ? value : DEFAULT_MONTHS;
}

/** 数字合法性检查：0 与超大值都视为解析失败。 */
function clampK(value: number): number | null {
  if (!Number.isFinite(value) || value <= 0 || value > MAX_MONTHS_SALARY_K) return null;
  return Math.round(value * 10) / 10;
}

/** 全角数字转半角，`１２` → `12`。 */
function toHalfWidthDigit(ch: string): string {
  return String.fromCharCode(ch.charCodeAt(0) - 0xfee0);
}

/** 把薪资区间格式化成展示文案（报告与表格复用）。 */
export function formatSalaryRange(min: number | null, max: number | null): string {
  if (min === null && max === null) return '未标薪资';
  if (min !== null && max === null) return `${min}K 以上`;
  if (min === null && max !== null) return `最高 ${max}K`;
  return `${min}-${max}K`;
}
