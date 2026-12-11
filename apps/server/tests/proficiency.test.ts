/**
 * 熟练度解析：简历里「了解：」行的技能不能当已会。
 */

import { describe, expect, it } from 'vitest';
import type { Resume } from '@gap/shared';
import {
  correctMissingSkills,
  isBasicSkill,
  parseResumeProficiency,
} from '../src/services/resume/proficiency';

function makeResume(summaryMd: string, skills: string[] = []): Resume {
  return {
    id: 'rs_test',
    name: '测试',
    summaryMd,
    skills,
    projects: [],
    works: [],
    years: 3,
    degree: '本科',
    school: '',
    major: '',
    city: '深圳',
    phone: '',
    email: '',
    expectedSalary: '',
    links: [],
    certificates: [],
    sourceName: '',
    sourceSize: 0,
    sourceUrl: '',
    isActive: true,
    updatedAt: '2026-01-01T00:00:00Z',
  };
}

const summary = `前端开发经验。
•熟练：Vue3、Vite
•了解：TypeScript、Python 爬虫、Node.js`;

describe('parseResumeProficiency', () => {
  it('拆出「熟练」和「仅了解」两组', () => {
    const result = parseResumeProficiency(makeResume(summary, ['Pinia']));

    expect(result.proficient).toEqual(expect.arrayContaining(['Vue3', 'Vite', 'Pinia']));
    expect(result.basic).toEqual(['TypeScript', 'Python 爬虫', 'Node.js']);
  });

  it('同一技能既写熟练又写了解时，按仅了解算', () => {
    const result = parseResumeProficiency(makeResume('了解：TypeScript', ['TypeScript']));

    expect(result.proficient).not.toContain('TypeScript');
    expect(result.basic).toContain('TypeScript');
  });

  it('没有熟练度标注时，结构化技能都按熟练算', () => {
    const result = parseResumeProficiency(makeResume('只写了自我介绍。', ['Vue3', 'Pinia']));

    expect(result.proficient).toEqual(['Vue3', 'Pinia']);
    expect(result.basic).toEqual([]);
  });
});

describe('isBasicSkill', () => {
  it('英文技能按 token 匹配，不误伤同前缀技能', () => {
    expect(isBasicSkill('TypeScript', ['typescript'])).toBe(true);
    expect(isBasicSkill('Node', ['node.js'])).toBe(true);
    expect(isBasicSkill('JavaScript', ['java'])).toBe(false);
  });
});

describe('correctMissingSkills', () => {
  it('把「仅了解」但被当成已具备的技能移回缺口', () => {
    const result = correctMissingSkills({
      missing: ['React'],
      matched: ['TypeScript', 'Vue3'],
      basicKeys: ['typescript'],
    });

    expect(result).toEqual(['React', 'TypeScript']);
  });

  it('旧数据兜底：JD 没提到该技能时不动，避免把模型瞎写的词算成缺口', () => {
    const unchanged = correctMissingSkills({
      missing: ['React'],
      matched: ['TypeScript'],
      basicKeys: ['typescript'],
      jdText: '要求 React 与 Vue3。',
    });
    expect(unchanged).toEqual(['React']);

    const corrected = correctMissingSkills({
      missing: ['React'],
      matched: ['TypeScript'],
      basicKeys: ['typescript'],
      jdText: '要求 React，熟悉 TypeScript 优先。',
    });
    expect(corrected).toEqual(['React', 'TypeScript']);
  });

  it('已经在缺口里的技能不重复添加', () => {
    const result = correctMissingSkills({
      missing: ['TypeScript'],
      matched: ['TypeScript'],
      basicKeys: ['typescript'],
    });

    expect(result).toEqual(['TypeScript']);
  });
});
