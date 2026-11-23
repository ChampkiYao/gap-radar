/**
 * 技能归一化单测：这是缺口报告不变成「长尾大杂烩」的关键。
 */

import { describe, expect, it } from 'vitest';
import { canonicalizeSkill, skillKey } from '../src/services/gap/skill-canonical';

describe('canonicalizeSkill', () => {
  it('把 React 的各种写法收敛成 React', () => {
    expect(canonicalizeSkill('React')?.display).toBe('React');
    expect(canonicalizeSkill('React Hooks')?.display).toBe('React');
    expect(canonicalizeSkill('路由机制（React Router）')?.display).toBe('React');
    expect(canonicalizeSkill('react.js')?.display).toBe('React');
  });

  it('区分 React Native', () => {
    expect(canonicalizeSkill('React Native')?.display).toBe('React Native');
  });

  it('Vue 生态按规范名归并', () => {
    expect(canonicalizeSkill('Vue3')?.display).toBe('Vue');
    expect(canonicalizeSkill('vue.js')?.display).toBe('Vue');
    expect(canonicalizeSkill('Vue Router')?.display).toBe('Vue Router');
    expect(canonicalizeSkill('Element Plus')?.display).toBe('Element Plus');
  });

  it('后端与基础设施', () => {
    expect(canonicalizeSkill('Node.js')?.display).toBe('Node.js');
    expect(canonicalizeSkill('nodejs')?.display).toBe('Node.js');
    expect(canonicalizeSkill('Spring Boot')?.display).toBe('Spring');
    expect(canonicalizeSkill('K8s')?.display).toBe('Kubernetes');
    expect(canonicalizeSkill('MySQL 索引优化')?.display).toBe('MySQL');
  });

  it('丢掉整句描述，不占缺口坑位', () => {
    expect(canonicalizeSkill('移动端适配方案（rem/vw/vh）')).toBeNull();
    expect(canonicalizeSkill('具备良好的沟通能力')).toBeNull();
    expect(canonicalizeSkill('')).toBeNull();
  });

  it('未知但像技能的短词保留原文', () => {
    const unknown = canonicalizeSkill('TinyMCE');
    expect(unknown).toEqual({ display: 'TinyMCE', known: false });
  });

  it('Java 与 JavaScript 不混淆', () => {
    expect(canonicalizeSkill('Java')?.display).toBe('Java');
    expect(canonicalizeSkill('JavaScript')?.display).toBe('JavaScript');
  });
});

describe('skillKey', () => {
  it('忽略大小写与空格', () => {
    expect(skillKey('Node.js')).toBe(skillKey('node.js'));
    expect(skillKey('Element Plus')).toBe(skillKey('elementplus'));
  });
});
