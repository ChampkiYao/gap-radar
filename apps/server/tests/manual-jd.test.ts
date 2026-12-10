/**
 * 手动 JD 规则预填单测：粘贴后能不能把关键字段抠出来。
 */

import { describe, expect, it } from 'vitest';
import { extractBossJobIdFromUrl, parseManualJd } from '../src/services/jobs/manual';

describe('parseManualJd', () => {
  const text = `高级前端工程师
公司：深圳市某某科技有限公司
深圳 · 南山区 | 20-35K·14薪 | 3-5年 | 本科
岗位职责：
1. 负责 Vue3 与 TypeScript 项目开发；
2. 使用 ECharts 搭建数据可视化看板；
3. 参与微信小程序开发。`;

  it('抽出岗位名与公司', () => {
    const draft = parseManualJd(text);
    expect(draft.title).toBe('高级前端工程师');
    expect(draft.company).toContain('某某科技');
  });

  it('抽出薪资、经验、学历、城市', () => {
    const draft = parseManualJd(text);
    expect(draft.salaryText).toBe('20-35K·14薪');
    expect(draft.experience).toBe('3-5年');
    expect(draft.degree).toBe('本科');
    expect(draft.city).toBe('深圳');
  });

  it('从正文里认出技能并归一化', () => {
    const draft = parseManualJd(text);
    expect(draft.skills).toEqual(expect.arrayContaining(['Vue', 'TypeScript', 'ECharts']));
    expect(draft.skills).toContain('微信小程序');
  });

  it('解析不到就留空，不瞎猜', () => {
    const draft = parseManualJd('我们招人\n要求：靠谱、能加班。');
    expect(draft.salaryText).toBe('');
    expect(draft.degree).toBe('');
    expect(draft.city).toBe('');
  });
});

describe('extractBossJobIdFromUrl', () => {
  it('从 job_detail 链接里取出岗位 id', () => {
    expect(
      extractBossJobIdFromUrl('https://www.zhipin.com/job_detail/abc123XYZ.html?lid=1&securityId=x'),
    ).toBe('abc123XYZ');
  });

  it('不是岗位详情链接就返回 null', () => {
    expect(extractBossJobIdFromUrl('https://www.zhipin.com/web/geek/job?query=前端')).toBeNull();
    expect(extractBossJobIdFromUrl('')).toBeNull();
  });
});
