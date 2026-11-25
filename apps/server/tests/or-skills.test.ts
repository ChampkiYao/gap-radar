/** 「或」技能解析单测：只处理同一句话里的并列要求。 */

import { describe, expect, it } from 'vitest';
import { resolveOrSkills } from '../src/services/analysis/or-skills';

describe('resolveOrSkills', () => {
  it('「React 或 Vue」且会 Vue → React 不算缺口', () => {
    const result = resolveOrSkills({
      jdText: '要求熟悉 React 或 Vue，了解工程化。',
      missingSkills: ['React', 'Webpack'],
      satisfiedSkills: ['Vue'],
    });
    expect(result.missingSkills).toEqual(['Webpack']);
    expect(result.resolved).toEqual([{ skill: 'React', by: 'Vue' }]);
  });

  it('斜杠写法同样生效', () => {
    const result = resolveOrSkills({
      jdText: '熟悉 React/Vue 任一框架。',
      missingSkills: ['React'],
      satisfiedSkills: ['Vue'],
    });
    expect(result.missingSkills).toEqual([]);
  });

  it('「和」不触发：两个都要会', () => {
    const result = resolveOrSkills({
      jdText: '要求熟悉 React 和 Vue。',
      missingSkills: ['React'],
      satisfiedSkills: ['Vue'],
    });
    expect(result.missingSkills).toEqual(['React']);
  });

  it('模型合成的并列词（Webpack/Vite）会判断其一', () => {
    const result = resolveOrSkills({
      jdText: '熟悉 Webpack/Vite 等构建工具。',
      missingSkills: ['Webpack/Vite'],
      satisfiedSkills: ['Vite'],
    });
    expect(result.missingSkills).toEqual([]);
  });

  it('java 不会误命中 javascript', () => {
    const result = resolveOrSkills({
      jdText: '要求 Java 或 Go。',
      missingSkills: ['Java'],
      satisfiedSkills: ['JavaScript'],
    });
    expect(result.missingSkills).toEqual(['Java']);
  });
});
