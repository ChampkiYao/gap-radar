/**
 * 缺口聚合与优先级单测：这是报告的「算账」部分，必须可复现。
 */

import { describe, expect, it } from 'vitest';
import { buildGapPayload, computePriority, tierOf } from '../src/services/gap/aggregate';
import type { JobInput, MatchInput } from '../src/services/gap/aggregate';

function job(id: number, salaryMax: number | null): JobInput {
  return { id, title: `岗位${id}`, company: '某公司', salaryMax };
}

describe('computePriority', () => {
  it('出现率高、薪资高、成本低的技能排最前', () => {
    const hot = computePriority(0.5, 1.5, 1);
    const cold = computePriority(0.05, 1.0, 3);
    expect(hot).toBeGreaterThan(cold);
    expect(hot).toBeCloseTo(100, 0);
  });

  it('分数被夹在 0-100', () => {
    expect(computePriority(1, 3, 1)).toBeLessThanOrEqual(100);
    expect(computePriority(0, 0.5, 3)).toBeGreaterThanOrEqual(0);
  });

  it('无薪资数据时按中性处理，不炸', () => {
    expect(Number.isFinite(computePriority(0.2, null, 2))).toBe(true);
  });
});

describe('tierOf', () => {
  it('按阈值分 P0/P1/P2', () => {
    expect(tierOf(80)).toBe('P0');
    expect(tierOf(55)).toBe('P0');
    expect(tierOf(45)).toBe('P1');
    expect(tierOf(39)).toBe('P2');
  });
});

describe('computePriority 的置信度', () => {
  it('同样出现率下，覆盖数少的技能被降权', () => {
    const fewSamples = computePriority(0.4, 1.2, 2, 1);
    const enoughSamples = computePriority(0.4, 1.2, 2, 5);
    expect(fewSamples).toBeLessThan(enoughSamples);
    expect(fewSamples).toBeCloseTo(enoughSamples * 0.2, 1);
  });
});

describe('buildGapPayload', () => {
  const matches: MatchInput[] = [
    { jobId: 1, score: 80, missingSkills: ['Node.js', 'Docker'] },
    { jobId: 2, score: 70, missingSkills: ['Node.js'] },
    { jobId: 3, score: 60, missingSkills: ['Kubernetes'] },
    { jobId: 4, score: 90, missingSkills: [] },
  ];

  const jobs = new Map<number, JobInput>([
    [1, job(1, 20)],
    [2, job(2, 15)],
    [3, job(3, 30)],
    [4, job(4, 10)],
  ]);

  const report = buildGapPayload(matches, jobs, {
    jobCount: 4,
    costUsd: 0.01,
    learnCosts: new Map([
      ['node.js', 2],
      ['docker', 2],
      ['kubernetes', 3],
    ]),
  });

  it('出现率按成功匹配数算', () => {
    const node = report.gaps.find((gap) => gap.skill === 'Node.js');
    expect(node?.count).toBe(2);
    expect(node?.rate).toBeCloseTo(0.5, 3);
  });

  it('薪资溢价按「缺该技能的岗位均薪 / 全体均薪」算', () => {
    // 全体均薪上限 = (20+15+30+10)/4 = 18.75；Node.js 覆盖 (20+15)/2 = 17.5
    const node = report.gaps.find((gap) => gap.skill === 'Node.js');
    expect(node?.avgSalaryMax).toBeCloseTo(17.5, 1);
    expect(node?.salaryLift).toBeCloseTo(17.5 / 18.75, 2);
  });

  it('按优先级降序，且给出 Top 结论', () => {
    expect(report.gaps.length).toBe(3);
    const priorities = report.gaps.map((gap) => gap.priority);
    expect([...priorities].sort((a, b) => b - a)).toEqual(priorities);
    expect(report.summary.headline).toContain(report.gaps[0]?.skill ?? '');
  });

  it('摘要包含样本量与平均分', () => {
    expect(report.summary.matchedCount).toBe(4);
    expect(report.summary.avgScore).toBeCloseTo(75, 1);
  });

  it('空匹配不抛错', () => {
    const empty = buildGapPayload([], new Map(), { jobCount: 0, costUsd: 0, learnCosts: new Map() });
    expect(empty.gaps).toHaveLength(0);
    expect(empty.summary.headline).toContain('没有发现缺口');
  });
});

describe('buildGapPayload 的简历与长尾过滤', () => {
  const jobs = new Map<number, JobInput>([
    [1, job(1, 20)],
    [2, job(2, 20)],
    [3, job(3, 20)],
  ]);

  const matches: MatchInput[] = [
    { jobId: 1, score: 70, missingSkills: ['Vue', 'Vue Router', 'Babel'] },
    { jobId: 2, score: 70, missingSkills: ['Vue', 'Babel'] },
    { jobId: 3, score: 70, missingSkills: ['Babel'] },
  ];

  it('简历已熟练的技能（Vue3 归一化后是 Vue）不算缺口', () => {
    const report = buildGapPayload(matches, jobs, {
      jobCount: 3,
      costUsd: 0,
      learnCosts: new Map(),
      ownedSkills: new Set(['vue', 'vuerouter']),
    });

    const names = report.gaps.map((gap) => gap.skill);
    expect(names).not.toContain('Vue');
    expect(names).not.toContain('Vue Router');
  });

  it('未知长尾词覆盖不足 8 个岗位时不参与排名，够了才显示', () => {
    const few = buildGapPayload(matches, jobs, {
      jobCount: 3,
      costUsd: 0,
      learnCosts: new Map(),
    });
    expect(few.gaps.map((gap) => gap.skill)).not.toContain('Babel');

    const manyMatches: MatchInput[] = Array.from({ length: 8 }, (_item, index) => ({
      jobId: index + 1,
      score: 60,
      missingSkills: ['Babel'],
    }));
    const manyJobs = new Map(manyMatches.map((match) => [match.jobId, job(match.jobId, 20)]));
    const many = buildGapPayload(manyMatches, manyJobs, {
      jobCount: 8,
      costUsd: 0,
      learnCosts: new Map(),
    });

    expect(many.gaps.map((gap) => gap.skill)).toContain('Babel');
  });
});
