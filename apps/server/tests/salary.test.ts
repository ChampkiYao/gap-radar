/**
 * 薪资解析单测：把线上见过的脏格式固化下来，改解析逻辑时先看这里红不红。
 */

import { describe, expect, it } from 'vitest';
import { formatSalaryRange, parseSalary } from '../src/services/jobs/salary';

describe('parseSalary', () => {
  it('解析标准区间', () => {
    expect(parseSalary('10-15K')).toEqual({ min: 10, max: 15, months: 12 });
  });

  it('解析带 13 薪的区间', () => {
    expect(parseSalary('10-15K·13薪')).toEqual({ min: 10, max: 15, months: 13 });
  });

  it('兼容全角波浪号与全角短横', () => {
    expect(parseSalary('8～13K')).toEqual({ min: 8, max: 13, months: 12 });
    expect(parseSalary('8－13K')).toEqual({ min: 8, max: 13, months: 12 });
  });

  it('解析「以上」写法', () => {
    expect(parseSalary('15K以上')).toEqual({ min: 15, max: null, months: 12 });
  });

  it('面议与空串返回 null 但不丢月数默认值', () => {
    expect(parseSalary('面议')).toEqual({ min: null, max: null, months: 12 });
    expect(parseSalary('')).toEqual({ min: null, max: null, months: 12 });
  });

  it('上下限写反时自动纠正', () => {
    expect(parseSalary('15-10K')).toEqual({ min: 10, max: 15, months: 12 });
  });

  it('月数超出合理范围回退到 12', () => {
    expect(parseSalary('10-15K·99薪').months).toBe(12);
  });

  it('无法识别的文案不猜测', () => {
    expect(parseSalary('薪资面谈，具体看能力')).toEqual({
      min: null,
      max: null,
      months: 12,
    });
  });
});

describe('formatSalaryRange', () => {
  it('按四种组合给出文案', () => {
    expect(formatSalaryRange(10, 15)).toBe('10-15K');
    expect(formatSalaryRange(15, null)).toBe('15K 以上');
    expect(formatSalaryRange(null, 12)).toBe('最高 12K');
    expect(formatSalaryRange(null, null)).toBe('未标薪资');
  });
});
