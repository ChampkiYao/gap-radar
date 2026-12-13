/**
 * 业务标签判定：词边界、否定排除、分字段置信度、依据回填。
 *
 * 背景：老实现是 SQL 里 `like '%AI%'`，短词命中了 email / detail / maintain，
 * 480 个岗位里 AI 被判成 203 个。这套测试锁住新规则，防止再退回去。
 * 用内存 SQLite，不碰真实 data 目录。
 */

import Database from 'better-sqlite3';
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { beforeEach, describe, expect, it } from 'vitest';
import { classifyBusinessTags, computeBusinessTags, jobQuerySchema } from '@gap/shared';
import { mapJobRow } from '../src/services/jobs/mapper';
import { getJob, listJobs } from '../src/services/jobs/query';
import { refreshStaleTags, syncJobTags } from '../src/services/jobs/tags';

const SCHEMA = readFileSync(
  fileURLToPath(new URL('../src/db/schema.sql', import.meta.url)),
  'utf8',
);

describe('关键词判定规则', () => {
  it('AI 要求词边界：email / detail / maintain 不算 AI', () => {
    expect(computeBusinessTags({ title: '前端开发工程师', jdText: '请把简历发到 email，维护 detail' })).toEqual([]);
    expect(computeBusinessTags({ title: '前端开发工程师', jdText: '需要 maintain 代码质量' })).toEqual([]);
  });

  it('AI 命中独立词（标题 / 技能）', () => {
    expect(computeBusinessTags({ title: 'AI 产品前端', jdText: '' })).toContain('AI');
    expect(computeBusinessTags({ title: 'AI研发工程师', jdText: '' })).toContain('AI');
    expect(computeBusinessTags({ title: '前端开发', jdText: '', skills: ['大模型'] })).toContain('AI');
    // 技能里的「AI Coding」是工具能力，同样被工具语境排除
    expect(computeBusinessTags({ title: '前端开发', jdText: '', skills: ['AI Coding'] })).not.toContain('AI');
  });

  it('AI 只认标题/技能：JD 里的 AI 一律不算（业务能力 ≠ 公司行业）', () => {
    expect(computeBusinessTags({ title: '前端开发', jdText: '参与大模型应用建设' })).not.toContain('AI');
    expect(computeBusinessTags({ title: '前端开发', jdText: '负责公司 AI 产品的前端研发' })).not.toContain(
      'AI',
    );
    expect(
      computeBusinessTags({
        title: '前端开发工程师',
        jdText: '熟练使用 AI 编程工具提升研发效率，有 AI 编码工具经验优先',
      }),
    ).not.toContain('AI');
  });

  it('否定前缀排除：非游戏行业 / 不涉及 AI', () => {
    expect(computeBusinessTags({ title: '前端开发（非游戏行业）', jdText: '' })).not.toContain('游戏');
    expect(computeBusinessTags({ title: '前端开发', jdText: '本岗位不涉及 AI 算法' })).not.toContain('AI');
  });

  it('JD 里的弱关键词不算：订单 / 广告 单独出现不判行业', () => {
    expect(computeBusinessTags({ title: '前端开发', jdText: '对接订单接口与结算流程' })).not.toContain('电商');
    expect(computeBusinessTags({ title: '前端开发', jdText: '负责广告位展示组件' })).not.toContain('广告投放');
  });

  it('JD 里的强关键词算，标题里的弱关键词也算', () => {
    expect(computeBusinessTags({ title: '前端开发', jdText: '跨境电商独立站前端' })).toContain('电商');
    expect(computeBusinessTags({ title: '广告投放专员', jdText: '负责投放数据看板' })).toContain('广告投放');
  });

  it('依据带上命中词、字段与原句', () => {
    const { tags, evidence } = classifyBusinessTags({
      title: '前端开发',
      jdText: '我们做跨境电商，岗位负责独立站前端',
    });

    expect(tags).toContain('电商');
    const item = evidence.find((entry) => entry.tag === '电商');
    expect(item?.keyword).toBe('电商');
    expect(item?.field).toBe('jd');
    expect(item?.snippet).toContain('跨境电商');
  });
});

describe('标签派生列与筛选', () => {
  let db: Database.Database;

  const insertJob = (row: { key: string; title: string; jd?: string }) => {
    db.prepare(
      `insert into jobs (source, encrypt_job_id, title, company, jd_text, skills_json, fetched_at)
       values ('boss', @key, @title, '某公司', @jd, '[]', '2026-01-01T00:00:00Z')`,
    ).run({ key: row.key, title: row.title, jd: row.jd ?? '' });
  };

  beforeEach(() => {
    db = new Database(':memory:');
    db.exec(SCHEMA);
    insertJob({ key: 'ai', title: 'AI 产品前端' });
    insertJob({ key: 'plain', title: '前端开发工程师', jd: '把简历发到 email 即可' });
    insertJob({ key: 'game', title: '前端开发', jd: '负责手游发行平台' });
  });

  it('refreshStaleTags 回填派生列，并清空过期版本', () => {
    expect(refreshStaleTags(db)).toBe(3);

    const row = db
      .prepare("select business_tags, tag_rules_version from jobs where encrypt_job_id = 'ai'")
      .get() as { business_tags: string; tag_rules_version: number };
    expect(row.business_tags).toBe(',AI,');
    expect(row.tag_rules_version).toBeGreaterThan(0);

    // 已经是最新版本就不该重复写
    expect(refreshStaleTags(db)).toBe(0);
  });

  it('筛选走派生列：AI 只出 1 个岗位，email 那条不会混进来', () => {
    refreshStaleTags(db);
    const result = listJobs(db, jobQuerySchema.parse({ page: 1, pageSize: 50, tags: 'AI' }));
    expect(result.total).toBe(1);
    expect(result.items[0]?.title).toBe('AI 产品前端');
  });

  it('并存标签用 OR：游戏 与 AI 一起勾选时都命中', () => {
    refreshStaleTags(db);
    const result = listJobs(db, jobQuerySchema.parse({ page: 1, pageSize: 50, tags: 'AI,游戏' }));
    expect(result.items.map((item) => item.title).sort()).toEqual(['AI 产品前端', '前端开发']);
  });

  it('mapJobRow 优先用派生列，返回的依据与标签对应', () => {
    refreshStaleTags(db);
    const job = getJob(db, 1);
    expect(job?.tags).toEqual(['AI']);
    expect(job?.tagEvidence.map((item) => item.tag)).toEqual(['AI']);
  });

  it('人工标记外包时依据标为 manual', () => {
    db.prepare("update jobs set outsourcing_override = 1 where encrypt_job_id = 'plain'").run();
    syncJobTags(
      db,
      (db.prepare("select id from jobs where encrypt_job_id = 'plain'").get() as { id: number }).id,
    );

    const job = getJob(db, 2);
    expect(job?.tags).toContain('外包');
    expect(job?.tagEvidence.find((item) => item.tag === '外包')?.field).toBe('manual');
  });

  it('mapJobRow 对未回填的行走现算，页面不会空白', () => {
    const row = db.prepare("select * from jobs where encrypt_job_id = 'game'").get() as Parameters<
      typeof mapJobRow
    >[0];
    const job = mapJobRow(row);
    expect(job.tags).toContain('游戏');
    expect(job.tagEvidence.length).toBeGreaterThan(0);
  });
});
