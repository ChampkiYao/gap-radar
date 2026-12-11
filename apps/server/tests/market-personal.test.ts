/**
 * 市场榜的「对我而言」排序：权重只调整，不隐藏原始市场分；
 * 盲区要能抓到「市场分高、用户完全没沾到」的技能。
 */

import { describe, expect, it } from 'vitest';
import type { MarketSkill } from '@gap/shared';
import { personalizeMarket } from '@gap/shared';

function item(partial: Partial<MarketSkill> & { skill: string; score: number }): MarketSkill {
  return {
    skill: partial.skill,
    directions: partial.directions ?? ['前端'],
    aliases: partial.aliases ?? [partial.skill.toLowerCase()],
    demand: partial.demand ?? 4,
    trend: partial.trend ?? 3,
    learnCost: partial.learnCost ?? 2,
    score: partial.score,
    note: partial.note ?? '',
  };
}

const items: MarketSkill[] = [
  item({ skill: 'TypeScript', score: 80, aliases: ['typescript'] }),
  item({ skill: 'React', score: 74, aliases: ['react'] }),
  item({ skill: 'AI 应用开发', score: 88, aliases: ['llm', 'rag'], directions: ['中后台'] }),
  item({ skill: 'Vue 进阶', score: 60, aliases: ['vue'], directions: ['前端'] }),
];

describe('personalizeMarket', () => {
  it('已熟练的技能降权，并打「已具备」', () => {
    const view = personalizeMarket({
      items,
      proficient: ['Vue3', 'TypeScript'],
      basic: [],
      gapSkills: [],
      directions: [],
    });

    const ts = view.items.find((row) => row.skill === 'TypeScript');
    const vue = view.items.find((row) => row.skill === 'Vue 进阶');

    expect(ts?.tags).toContain('owned');
    expect(ts?.personalScore).toBeLessThan(80);
    expect(vue?.tags).toContain('owned');
  });

  it('「仅了解」和「当前缺口」会加权', () => {
    const view = personalizeMarket({
      items,
      proficient: [],
      basic: ['TypeScript'],
      gapSkills: ['React'],
      directions: [],
    });

    const ts = view.items.find((row) => row.skill === 'TypeScript');
    const react = view.items.find((row) => row.skill === 'React');

    expect(ts?.tags).toContain('basic');
    expect(ts?.personalScore).toBeGreaterThan(80);
    expect(react?.tags).toContain('gap');
    expect(react?.personalScore).toBeGreaterThan(74);
  });

  it('目标方向命中会加权', () => {
    const view = personalizeMarket({
      items,
      proficient: [],
      basic: [],
      gapSkills: [],
      directions: ['前端'],
    });

    const vue = view.items.find((row) => row.skill === 'Vue 进阶');
    expect(vue?.tags).toContain('direction');
    expect(vue?.personalScore).toBeGreaterThan(60);
  });

  it('市场分高、简历/缺口/方向/正文都没沾到的，进盲区', () => {
    const view = personalizeMarket({
      items,
      proficient: ['Vue3'],
      basic: [],
      gapSkills: [],
      directions: ['前端'],
      resumeText: '会用 Vue3 做中后台，偶尔写点 Node 脚本。',
    });

    expect(view.blindSpots.map((row) => row.skill)).toContain('AI 应用开发');
    expect(view.blindSpots.map((row) => row.skill)).not.toContain('TypeScript');
  });

  it('结果按个性化分数降序', () => {
    const view = personalizeMarket({
      items,
      proficient: ['Vue3'],
      basic: ['TypeScript'],
      gapSkills: ['React'],
      directions: ['前端'],
    });

    const scores = view.items.map((row) => row.personalScore);
    expect([...scores].sort((a, b) => b - a)).toEqual(scores);
  });
});
