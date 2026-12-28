/**
 * 推荐页采集：列表结构和搜索接口同构，入库前复用 parseSearchPayload；
 * 任务层面多一个 mode 区分「搜索 / 推荐」（推荐不需要关键词）。
 */

import Database from 'better-sqlite3';
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';
import { CrawlBlockedError, parseSearchPayload } from '../src/services/crawl/boss';
import { createCrawlTask } from '../src/services/crawl/runner';

const SCHEMA = readFileSync(
  fileURLToPath(new URL('../src/db/schema.sql', import.meta.url)),
  'utf8',
);

describe('推荐页列表解析', () => {
  it('推荐接口（/pc/recommend/job/list.json）的 jobList 能按同一套字段解析', () => {
    const jobs = parseSearchPayload({
      code: 0,
      message: 'Success',
      zpData: {
        hasMore: true,
        jobList: [
          {
            securityId: 'sec-1',
            encryptJobId: 'enc-1',
            lid: 'lid-1',
            jobName: '前端开发工程师',
            brandName: '鼎森电子科技',
            salaryDesc: '10-14K',
            cityName: '深圳',
            areaDistrict: '福田区',
            jobExperience: '1-3年',
            jobDegree: '本科',
            skills: ['Vue', 'Webpack'],
          },
        ],
      },
    });

    expect(jobs).toHaveLength(1);
    expect(jobs[0]).toMatchObject({
      encryptJobId: 'enc-1',
      securityId: 'sec-1',
      title: '前端开发工程师',
      company: '鼎森电子科技',
      city: '深圳',
      area: '福田区',
      salaryDesc: '10-14K',
    });
  });

  it('code 37 仍然按风控阻断处理', () => {
    expect(() => parseSearchPayload({ code: 37, zpData: {} })).toThrow(CrawlBlockedError);
  });
});

describe('采集任务 mode', () => {
  it('推荐模式不需要关键词；搜索模式空关键词报错', () => {
    const db = new Database(':memory:');
    db.exec(SCHEMA);

    const recommend = createCrawlTask(db, {
      keyword: '',
      city: '深圳',
      maxPages: 5,
      mode: 'recommend',
    });
    expect(recommend.mode).toBe('recommend');
    expect(recommend.keyword).toBe('');

    expect(() =>
      createCrawlTask(db, { keyword: '  ', city: '深圳', maxPages: 5, mode: 'search' }),
    ).toThrow('关键词不能为空');
  });
});
