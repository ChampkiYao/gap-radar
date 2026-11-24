/**
 * 岗位整理规则单测：分档顺序与「可转岗保护」是这套功能的核心。
 *
 * 语义约定：「转岗成本高」= 方向能转，但要补太多技能 / 降级 / 降薪超过 20%，
 * 不是单纯「薪资低」。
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

  it('分数够但降薪超过 20% → 转岗成本高', () => {
    const result = classifyJob(
      { title: '前端开发工程师', salaryMax: 9, score: 70, missingSkills: [] },
      OPTIONS,
    );
    expect(result.bucket).toBe('lowValue');
    expect(result.reason).toContain('9K');
  });

  it('方向相邻、分数不高 → 可转岗', () => {
    const result = classifyJob(
      { title: 'Node.js 全栈工程师', salaryMax: 18, score: 32, missingSkills: ['Java'] },
      OPTIONS,
    );
    expect(result.bucket).toBe('transferable');
  });

  it('缺口大多一周能补 → 可转岗', () => {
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

  it('未标薪资不判降薪', () => {
    const result = classifyJob(
      { title: '前端开发工程师', salaryMax: null, score: 60, missingSkills: [] },
      OPTIONS,
    );
    expect(result.bucket).toBe('recommended');
  });

  it('可转岗判断优先于不匹配（保护性规则）', () => {
    const result = classifyJob(
      { title: '前端开发工程师', salaryMax: 14, score: 30, missingSkills: ['Pinia', 'Vite'] },
      OPTIONS,
    );
    expect(result.bucket).not.toBe('mismatch');
    expect(result.bucket).toBe('transferable');
  });

  it('换方向且要补太多技能 → 转岗成本高（不是因为薪资）', () => {
    const result = classifyJob(
      {
        title: 'Node.js 全栈工程师',
        salaryMax: 15,
        score: 55,
        missingSkills: ['Java', 'Spring', 'MySQL'],
      },
      OPTIONS,
    );
    expect(result.bucket).toBe('lowValue');
    expect(result.reason).toContain('换方向要补');
    expect(result.reason).not.toContain('比目标');
  });

  it('同方向缺很多技能 → 可转岗/保留，不算转岗成本', () => {
    const result = classifyJob(
      {
        title: '前端开发工程师',
        salaryMax: 16,
        score: 40,
        missingSkills: ['Java', 'Spring', 'MySQL', 'Docker', 'K8s'],
      },
      OPTIONS,
    );
    expect(result.bucket).toBe('transferable');
  });

  it('经验要求明显更高 → 转岗成本高（降级代价）', () => {
    const result = classifyJob(
      {
        title: '前端开发工程师',
        salaryMax: 16,
        score: 60,
        missingSkills: [],
        experienceScore: 30,
      },
      OPTIONS,
    );
    expect(result.bucket).toBe('lowValue');
    expect(result.reason).toContain('降级');
  });
});
