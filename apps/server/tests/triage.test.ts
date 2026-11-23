/**
 * 岗位整理规则单测：分档顺序与「可转岗保护」是这套功能的核心。
 */

import { describe, expect, it } from 'vitest';
import { classifyJob } from '../src/services/jobs/triage';

const OPTIONS = { minScore: 45, minSalary: 12 };

describe('classifyJob', () => {
  it('分数高且薪资达标 → 推荐', () => {
    const result = classifyJob(
      { title: '前端开发工程师', salaryMax: 15, score: 72, missingSkills: [] },
      OPTIONS,
    );
    expect(result.bucket).toBe('recommended');
  });

  it('分数够但薪资低 → 低性价比', () => {
    const result = classifyJob(
      { title: '前端开发工程师', salaryMax: 9, score: 70, missingSkills: [] },
      OPTIONS,
    );
    expect(result.bucket).toBe('lowValue');
    expect(result.reason).toContain('9K');
  });

  it('分数低但岗位是相邻职能 → 可转岗', () => {
    const result = classifyJob(
      { title: 'Node.js 全栈工程师', salaryMax: 18, score: 32, missingSkills: ['Java'] },
      OPTIONS,
    );
    expect(result.bucket).toBe('transferable');
  });

  it('分数低但缺口多半一周能补 → 可转岗', () => {
    const result = classifyJob(
      {
        title: '前端开发工程师',
        salaryMax: 15,
        score: 38,
        missingSkills: ['Pinia', 'ECharts', 'Webpack'],
      },
      OPTIONS,
    );
    expect(result.bucket).toBe('transferable');
    expect(result.reason).toContain('一周内能补');
  });

  it('分数低、方向不相关 → 不匹配', () => {
    const result = classifyJob(
      { title: 'Java 后端工程师', salaryMax: 25, score: 22, missingSkills: ['Java', 'Spring'] },
      OPTIONS,
    );
    expect(result.bucket).toBe('mismatch');
  });

  it('未标薪资不判低性价比', () => {
    const result = classifyJob(
      { title: '前端开发工程师', salaryMax: null, score: 60, missingSkills: [] },
      OPTIONS,
    );
    expect(result.bucket).toBe('recommended');
  });

  it('可转岗的判断顺序优先于不匹配（保护性规则）', () => {
    const result = classifyJob(
      { title: '前端开发工程师', salaryMax: 14, score: 30, missingSkills: ['Pinia', 'Vite'] },
      OPTIONS,
    );
    expect(result.bucket).not.toBe('mismatch');
    expect(result.bucket).toBe('transferable');
  });
});
