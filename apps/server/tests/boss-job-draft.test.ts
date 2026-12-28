/**
 * BOSS 链接抓取的单测：页面文本 → 可核对的岗位草稿。
 *
 * 只测纯函数解析，不碰浏览器；CDP 抓取部分靠手动验证。
 */

import { describe, expect, it } from 'vitest';
import type { BossPageText } from '../src/services/crawl/job-detail';
import {
  cleanCompanyName,
  parseAreaFromAddress,
  parseBossJobText,
} from '../src/services/crawl/job-detail';

/** 模拟页面选择器抓到的原始文本。 */
const page: BossPageText = {
  url: 'https://www.zhipin.com/job_detail/abcdef.html?lid=1',
  title: '高级前端工程师 - BOSS直聘',
  company: '深圳市某某科技有限公司',
  salary: '20-35K·14薪',
  meta: '深圳 · 南山区 3-5年 本科',
  jd: '岗位职责：\n1. 负责 Vue3 与 TypeScript 项目开发；\n2. 使用 ECharts 搭建数据可视化看板。',
  skills: ['Vue3', 'TypeScript', 'ECharts', 'Vue3'],
};

describe('parseBossJobText', () => {
  it('剥掉 BOSS直聘 后缀，保留岗位名与公司', () => {
    const draft = parseBossJobText(page);
    expect(draft.title).toBe('高级前端工程师');
    expect(draft.company).toBe('深圳市某某科技有限公司');
  });

  it('从城市行里拆出城市、区域、经验、学历', () => {
    const draft = parseBossJobText(page);
    expect(draft.city).toBe('深圳');
    expect(draft.area).toBe('南山区');
    expect(draft.experience).toBe('3-5年');
    expect(draft.degree).toBe('本科');
  });

  it('薪资与 JD 原样保留，技能去重', () => {
    const draft = parseBossJobText(page);
    expect(draft.salaryText).toBe('20-35K·14薪');
    expect(draft.jdText).toContain('Vue3 与 TypeScript');
    expect(draft.skills).toEqual(['Vue3', 'TypeScript', 'ECharts']);
    expect(draft.url).toBe(page.url);
  });

  it('选择器抓不到时，退回规则解析', () => {
    const draft = parseBossJobText({
      url: 'https://www.zhipin.com/job_detail/xyz.html',
      title: '前端开发工程师',
      company: '',
      salary: '',
      meta: '',
      jd: '公司：深圳市某某网络科技有限公司\n薪资 10-15K\n深圳 3-5年 本科\n工作内容：Vue3 项目开发',
      skills: [],
    });

    expect(draft.company).toContain('某某网络');
    expect(draft.salaryText).toBe('10-15K');
    expect(draft.city).toBe('深圳');
    expect(draft.experience).toBe('3-5年');
    expect(draft.degree).toBe('本科');
    expect(draft.skills).toContain('Vue');
    expect(draft.area).toBe('');
  });

  it('BOSS 新模板：区域从工作地址取，公司名不再串到「相似职位」卡片', () => {
    const draft = parseBossJobText({
      url: 'https://www.zhipin.com/job_detail/d54ffea14733f0d80n193Ni9FlZR.html',
      title: '全栈开发工程师',
      company: '微创软件',
      salary: '7-10K',
      meta: '最新 全栈开发工程师 7-10K 深圳 3-5年 本科',
      address: '深圳宝安区云海大厦-5栋1',
      jd: '岗位职责：\n负责IEGG团队发行相关系统和平台开发',
      skills: ['Golang', 'Java'],
    });

    expect(draft.title).toBe('全栈开发工程师');
    expect(draft.company).toBe('微创软件');
    expect(draft.city).toBe('深圳');
    expect(draft.area).toBe('宝安区');
    expect(draft.experience).toBe('3-5年');
    expect(draft.degree).toBe('本科');
  });

  it('公司名带「公司名称」标签时清理掉', () => {
    expect(cleanCompanyName('公司名称 上海微创软件股份有限公司')).toBe('上海微创软件股份有限公司');
    expect(cleanCompanyName(' 微创软件 ')).toBe('微创软件');
  });

  it('parseAreaFromAddress：兼容带/不带分隔符、带市字、直辖市新区', () => {
    expect(parseAreaFromAddress('深圳宝安区云海大厦-5栋1', '深圳')).toBe('宝安区');
    expect(parseAreaFromAddress('深圳市南山区科技园', '深圳')).toBe('南山区');
    expect(parseAreaFromAddress('深圳 · 南山区 3-5年', '深圳')).toBe('南山区');
    expect(parseAreaFromAddress('上海浦东新区张江路', '上海')).toBe('浦东新区');
    expect(parseAreaFromAddress('广东省深圳市福田区深南大道', '深圳')).toBe('福田区');
    expect(parseAreaFromAddress('云海大厦-5栋1', '深圳')).toBe('');
    expect(parseAreaFromAddress('', '深圳')).toBe('');
  });
});
