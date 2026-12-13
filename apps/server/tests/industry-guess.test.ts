/**
 * 行业判定：模型输出解析 + 并入标签的口径。
 *
 * 这里不真的调模型（classifyIndustries 需要网络），只锁住纯逻辑：
 * 解析容错、置信度门槛、以及「模型补的标签要能在筛选里搜到」。
 */

import Database from 'better-sqlite3';
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { beforeEach, describe, expect, it } from 'vitest';
import { jobQuerySchema } from '@gap/shared';
import { parseIndustryResponse, getIndustryProgress } from '../src/services/analysis/industry';
import { mapJobRow } from '../src/services/jobs/mapper';
import { listJobs } from '../src/services/jobs/query';
import { computeTagPayload, syncJobTags } from '../src/services/jobs/tags';

const SCHEMA = readFileSync(
  fileURLToPath(new URL('../src/db/schema.sql', import.meta.url)),
  'utf8',
);

describe('模型输出解析', () => {
  it('解析标准输出，只保留合法行业', () => {
    const items = parseIndustryResponse(
      JSON.stringify({
        items: [
          { id: 1, industry: '游戏', confidence: 0.9, reason: '手游发行平台' },
          { id: 2, industry: '不存在的行业', confidence: 0.8, reason: 'x' },
          { id: 3, industry: '电商', confidence: 1.7, reason: '跨境订单' },
          { industry: 'AI', confidence: 0.6, reason: '缺少 id' },
        ],
      }),
    );

    expect(items.map((item) => item.id)).toEqual([1, 3]);
    // 置信度会被夹到 0~1
    expect(items[1]?.confidence).toBe(1);
  });

  it('容忍 ```json 代码块包裹和裸数组', () => {
    const fenced = parseIndustryResponse(
      '```json\n{"items":[{"id":5,"industry":"中后台","confidence":0.7,"reason":"管理平台"}]}\n```',
    );
    expect(fenced[0]?.id).toBe(5);

    const bare = parseIndustryResponse('[{"id":6,"industry":"AI","confidence":0.9,"reason":"大模型"}]');
    expect(bare[0]?.industry).toBe('AI');
  });

  it('坏 JSON / 空输入返回空数组，不抛错', () => {
    expect(parseIndustryResponse('抱歉，我无法判断')).toEqual([]);
    expect(parseIndustryResponse('')).toEqual([]);
  });
});

describe('模型判定并入标签', () => {
  let db: Database.Database;

  beforeEach(() => {
    db = new Database(':memory:');
    db.exec(SCHEMA);
    db.prepare(
      `insert into jobs (source, encrypt_job_id, title, company, jd_text, skills_json, fetched_at)
       values ('boss', 'x1', '前端开发工程师', '某公司', '负责公司系统的前端开发', '[]', '2026-01-01T00:00:00Z')`,
    ).run();
  });

  it('置信度 ≥ 0.5 的行业补进 tags，能按标签筛出来', () => {
    db.prepare('update jobs set industry_json = ? where id = 1').run(
      JSON.stringify({ industry: '游戏', confidence: 0.86, reason: 'JD 写「手游发行平台」', source: 'llm' }),
    );
    syncJobTags(db, 1);

    const result = listJobs(db, jobQuerySchema.parse({ page: 1, pageSize: 10, tags: '游戏' }));
    expect(result.total).toBe(1);
  });

  it('置信度低于 0.5 只存行业、不进 tags', () => {
    db.prepare('update jobs set industry_json = ? where id = 1').run(
      JSON.stringify({ industry: '游戏', confidence: 0.3, reason: '只能猜', source: 'llm' }),
    );
    syncJobTags(db, 1);

    const payload = computeTagPayload({
      title: '前端开发工程师',
      jdText: '负责公司系统的前端开发',
      skillsJson: '[]',
      industryJson: JSON.stringify({ industry: '游戏', confidence: 0.3, reason: '猜的' }),
    });
    expect(payload.tags).not.toContain('游戏');
  });

  it('非标签行业（企业服务）不补标签，但 mapper 仍返回 industry', () => {
    db.prepare('update jobs set industry_json = ? where id = 1').run(
      JSON.stringify({ industry: '企业服务', confidence: 0.9, reason: '做 SaaS 工具', source: 'llm' }),
    );
    syncJobTags(db, 1);

    const row = db.prepare('select * from jobs where id = 1').get() as Parameters<typeof mapJobRow>[0];
    const job = mapJobRow(row);

    expect(job.tags).toEqual([]);
    expect(job.industry?.industry).toBe('企业服务');
    expect(job.industry?.confidence).toBe(0.9);
  });

  it('模型补的标签带 llm 依据，能看出是猜的不是判的', () => {
    db.prepare('update jobs set industry_json = ? where id = 1').run(
      JSON.stringify({ industry: 'AI', confidence: 0.8, reason: '公司做 AI 客服产品', source: 'llm' }),
    );
    syncJobTags(db, 1);

    const row = db.prepare('select * from jobs where id = 1').get() as Parameters<typeof mapJobRow>[0];
    const job = mapJobRow(row);

    expect(job.tags).toContain('AI');
    expect(job.tagEvidence.find((item) => item.tag === 'AI')?.field).toBe('llm');
  });
});

describe('补齐进度', () => {
  it('只统计「无标签 + 有 JD + 未判过」的岗位', () => {
    const db = new Database(':memory:');
    db.exec(SCHEMA);

    const insert = db.prepare(
      `insert into jobs (source, encrypt_job_id, title, company, jd_text, skills_json, fetched_at, business_tags, industry_json, archived_at)
       values ('boss', @key, '前端开发', '某公司', @jd, '[]', '2026-01-01T00:00:00Z', @tags, @industry, @archived)`,
    );
    insert.run({ key: 'a', jd: '有 JD', tags: '', industry: '', archived: '' }); // 待判
    insert.run({ key: 'b', jd: '有 JD', tags: ',游戏,', industry: '', archived: '' }); // 已判出标签
    insert.run({ key: 'c', jd: '有 JD', tags: '', industry: '{"industry":"游戏"}', archived: '' }); // 已判过
    insert.run({ key: 'd', jd: '', tags: '', industry: '', archived: '' }); // 没 JD
    insert.run({ key: 'e', jd: '有 JD', tags: '', industry: '', archived: '2026-01-02T00:00:00Z' }); // 已归档

    const progress = getIndustryProgress(db);
    expect(progress.pending).toBe(1);
    expect(progress.judged).toBe(1);
  });
});
