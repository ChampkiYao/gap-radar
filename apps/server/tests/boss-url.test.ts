/**
 * 搜索 URL 构造单测：条件编码必须原样写进 query，空值不能带上去。
 */

import { describe, expect, it } from 'vitest';
import { buildSearchUrl } from '../src/services/crawl/boss';

describe('buildSearchUrl', () => {
  it('带上关键词、城市码与页码', () => {
    const url = new URL(buildSearchUrl('前端', '深圳', 2));
    expect(url.searchParams.get('query')).toBe('前端');
    expect(url.searchParams.get('city')).toBe('101280600');
    expect(url.searchParams.get('page')).toBe('2');
  });

  it('把采集条件编码写进 URL', () => {
    const url = new URL(
      buildSearchUrl('前端', '深圳', 1, {
        jobType: '1901',
        salary: '405',
        experience: '104',
        degree: '203',
        industry: '100020',
        scale: '304',
      }),
    );

    expect(url.searchParams.get('jobType')).toBe('1901');
    expect(url.searchParams.get('salary')).toBe('405');
    expect(url.searchParams.get('experience')).toBe('104');
    expect(url.searchParams.get('degree')).toBe('203');
    expect(url.searchParams.get('industry')).toBe('100020');
    expect(url.searchParams.get('scale')).toBe('304');
  });

  it('空值条件不写进 URL', () => {
    const url = new URL(buildSearchUrl('前端', '深圳', 1, { salary: '', degree: undefined }));
    expect(url.searchParams.has('salary')).toBe(false);
    expect(url.searchParams.has('degree')).toBe(false);
  });

  it('未知城市回退到深圳码', () => {
    const url = new URL(buildSearchUrl('前端', '火星', 1));
    expect(url.searchParams.get('city')).toBe('101280600');
  });
});
