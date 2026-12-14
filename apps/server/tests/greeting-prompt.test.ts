/**
 * 招呼语 prompt 口径：开头硬信息、禁套话、带岗位标签。
 *
 * 不调模型，只锁住拼出来的 messages 和套话检测——这两处是文案质量的确定性部分。
 */

import { describe, expect, it } from 'vitest';
import { buildGreetingMessages, findGreetingCliche } from '../src/services/analysis/greeting';

const INPUT = {
  title: '前端开发工程师',
  company: '某跨境电商公司',
  salaryText: '15-25K',
  jdText: '负责跨境电商独立站的前端开发，要求熟悉 Vue3。',
  tags: ['电商', '出海'],
  skills: ['Vue3', 'TypeScript'],
  summaryMd: '3 年前端，做过中后台和海外官网。',
  preference: '',
};

describe('招呼语 prompt', () => {
  it('system 里明确要求开头 13 字内是硬信息，并禁止套话', () => {
    const system = buildGreetingMessages(INPUT)[0];
    const text = String(system?.content ?? '');

    expect(text).toContain('开头前 13 个字内');
    expect(text).toContain('禁止套话');
    expect(text).toContain('很感兴趣');
    expect(text).toContain('只输出 JSON');
  });

  it('user 里带上岗位标签、JD、技能和简介', () => {
    const user = buildGreetingMessages(INPUT)[1];
    const text = String(user?.content ?? '');

    expect(text).toContain('岗位标签：电商、出海');
    expect(text).toContain('负责跨境电商独立站');
    expect(text).toContain('Vue3');
    expect(text).toContain('3 年前端');
  });

  it('额外偏好会追加到 system；没填就不出现那一行', () => {
    const withPref = String(buildGreetingMessages({ ...INPUT, preference: '口语化一点' })[0]?.content ?? '');
    const without = String(buildGreetingMessages(INPUT)[0]?.content ?? '');

    expect(withPref).toContain('额外偏好：口语化一点');
    expect(without).not.toContain('额外偏好');
  });
});

describe('套话检测', () => {
  it('常见的空话句式都能抓到', () => {
    expect(findGreetingCliche('您好，我对这个岗位很感兴趣')).toBeTruthy();
    expect(findGreetingCliche('期待进一步沟通')).toBeTruthy();
    expect(findGreetingCliche('非常荣幸有机会')).toBeTruthy();
  });

  it('硬信息开头的句子放行', () => {
    expect(
      findGreetingCliche('3年前端，Vue3+Vite，做过跨境电商多语言官网，和贵司独立站方向一致，想聊聊。'),
    ).toBeNull();
  });

  it('prompt 里的好例子不会自己撞上黑名单', () => {
    const system = buildGreetingMessages(INPUT)[0];
    const goodExample = (String(system?.content ?? '').match(/好例子：「(.+?)」/) ?? [])[1] ?? '';
    expect(goodExample.length).toBeGreaterThan(10);
    expect(findGreetingCliche(goodExample)).toBeNull();
  });
});
