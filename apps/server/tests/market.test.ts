/**
 * 时代技能性价比榜：纯计算，校验排序与分数区间。
 */

import { describe, expect, it } from 'vitest';
import { buildMarketRanking } from '../src/services/gap/market';

describe('buildMarketRanking', () => {
  const ranking = buildMarketRanking();

  it('至少 10 条，按性价比分降序', () => {
    expect(ranking.items.length).toBeGreaterThanOrEqual(10);
    const scores = ranking.items.map((item) => item.score);
    expect([...scores].sort((a, b) => b - a)).toEqual(scores);
  });

  it('分数在 0-100 之间，需求/趋势在 1-5', () => {
    for (const item of ranking.items) {
      expect(item.score).toBeGreaterThanOrEqual(0);
      expect(item.score).toBeLessThanOrEqual(100);
      expect(item.demand).toBeGreaterThanOrEqual(1);
      expect(item.demand).toBeLessThanOrEqual(5);
      expect(item.trend).toBeGreaterThanOrEqual(1);
      expect(item.trend).toBeLessThanOrEqual(5);
      expect([1, 2, 3]).toContain(item.learnCost);
      expect(item.note.length).toBeGreaterThan(0);
    }
  });

  it('带版本与口径说明', () => {
    expect(ranking.version).toMatch(/^\d{4}-\d{2}$/);
    expect(ranking.note).toContain('人工评级');
  });
});
