/**
 * 技能同族迁移：同类的两个技能不必从零学。
 *
 * 只影响「学习成本」这一项，不合并技能本身——招聘方要求 React 时，
 * 会 Vue 不等于会 React，但学习成本确实更低。
 *
 * 打折规则（保守）：3 个月 → 2 个月；1 个月 → 1 周；1 周不变。
 */

import { normalizeSkillName } from '@gap/shared';
import type { LearnCost } from '@gap/shared';

/** 同族技能组（组内任意两个视为可迁移）。 */
const FAMILIES: readonly string[][] = [
  ['react', 'vue', 'angular', 'svelte'],
  ['webpack', 'vite', 'rollup', 'esbuild'],
  ['mysql', 'postgresql', 'postgres', 'sqlite', 'mariadb'],
  ['express', 'koa', 'nestjs', 'fastify'],
  ['node.js', 'nodejs', 'node', 'deno', 'bun'],
  ['java', 'c#', 'csharp', '.net'],
];

/**
 * 学习成本打折。
 *
 * 只跨一档打折：3 个月 → 2 个月；2 个月/一个月的框架不降档（会 Vue 学 React
 * 仍要一个月，不是一周）；一周内不变。
 */
const DISCOUNT: Record<LearnCost, LearnCost> = { 1: 1, 2: 2, 3: 2 };

export interface SkillTransfer {
  /** 简历里已有的那个同类技能（展示名）。 */
  from: string;
  /** 打折后的成本。 */
  cost: LearnCost;
}

/** 去掉尾部版本号：vue3 → vue、es2015 → es。 */
function baseName(normalized: string): string {
  return normalized.replace(/[\s._-]*\d+(\.\d+)*$/g, '');
}

/**
 * 给缺口技能计算迁移折扣。
 *
 * @param resumeSkillNames 简历里的技能展示名
 * @param gapSkills 缺口技能的展示名（已归一化）
 * @param learnCosts 原始学习成本
 */
export function buildSkillTransfers(input: {
  resumeSkillNames: string[];
  gapSkills: string[];
  learnCosts: ReadonlyMap<string, LearnCost>;
}): Map<string, SkillTransfer> {
  const resumeNorm = new Map<string, string>();
  for (const skill of input.resumeSkillNames) {
    resumeNorm.set(baseName(normalizeSkillName(skill)), skill);
  }

  const transfers = new Map<string, SkillTransfer>();

  for (const gap of input.gapSkills) {
    const gapNorm = normalizeSkillName(gap);
    const gapBase = baseName(gapNorm);
    const family = FAMILIES.find((group) => group.includes(gapBase));
    if (!family) continue;

    const from = family
      .filter((member) => member !== gapBase)
      .map((member) => resumeNorm.get(baseName(member)))
      .find((value): value is string => typeof value === 'string');

    if (!from) continue;

    const original = input.learnCosts.get(gapNorm) ?? 2;
    const discounted = DISCOUNT[original];
    if (discounted >= original) continue;

    transfers.set(gapNorm, { from, cost: discounted });
  }

  return transfers;
}
