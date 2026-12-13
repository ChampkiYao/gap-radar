/**
 * 外包判定：岗位级人工标记优先于关键词启发式。
 *
 * 同一家公司可能既有自研岗也有外包/驻场岗，所以标记必须落到岗位。
 * 用内存 SQLite，不碰真实 data 目录。
 */

import Database from 'better-sqlite3';
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';
import { jobQuerySchema } from '@gap/shared';
import { mapJobRow } from '../src/services/jobs/mapper';
import { getJob, listJobs } from '../src/services/jobs/query';
import { setJobOutsourcing } from '../src/services/jobs/outsourcing';

const SCHEMA = readFileSync(
  fileURLToPath(new URL('../src/db/schema.sql', import.meta.url)),
  'utf8',
);

function seed(): Database.Database {
  const db = new Database(':memory:');
  db.exec(SCHEMA);

  const insertJob = db.prepare(
    `insert into jobs (source, encrypt_job_id, title, company, jd_text, skills_json, fetched_at, outsourcing_override)
     values ('boss', @key, @title, @company, @jd, '[]', '2026-01-01T00:00:00Z', @override)`,
  );

  // A：标题含「外包」→ 启发式命中
  insertJob.run({ key: 'a', title: '前端开发（外包）', company: '甲公司', jd: '驻场开发', override: null });
  // B：干净 → 非外包
  insertJob.run({ key: 'b', title: '前端开发工程师', company: '乙公司', jd: '自研产品', override: null });
  // C：岗位被人工标记为外包（标题干净）
  insertJob.run({ key: 'c', title: '高级前端工程师', company: '丙公司', jd: '自研产品', override: 1 });
  // D：标题含「驻场」但岗位被人工标记为非外包
  insertJob.run({ key: 'd', title: '驻场前端工程师', company: '丁公司', jd: '驻场项目', override: 0 });

  return db;
}

function query(partial: Record<string, unknown> = {}) {
  return jobQuerySchema.parse({ page: 1, pageSize: 50, ...partial });
}

describe('外包判定与筛选', () => {
  it('排除外包：关键词命中与人工标记都排除，人工标记非外包的保留', () => {
    const db = seed();
    const result = listJobs(db, query({ excludeOutsourcing: 'true' }));

    expect(result.items.map((item) => item.company).sort()).toEqual(['丁公司', '乙公司']);
    expect(result.total).toBe(2);
  });

  it('只看外包：包含关键词命中与人工标记外包的岗位', () => {
    const db = seed();
    const result = listJobs(db, query({ tags: '外包' }));

    expect(result.items.map((item) => item.company).sort()).toEqual(['丙公司', '甲公司']);
  });

  it('同一家公司的不同岗位可以一个标外包、一个不标', () => {
    const db = seed();
    // 把「丁公司」另一个岗位改成和 C 同公司，验证公司不再是维度
    db.prepare("update jobs set company = '丙公司' where encrypt_job_id = 'd'").run();

    const result = listJobs(db, query({ excludeOutsourcing: 'true' }));
    const companies = result.items.map((item) => `${item.company}:${item.title}`);
    // D 的岗位级标记是「非外包」（保留），C 的标记是「外包」（排除）
    expect(companies).toContain('丙公司:驻场前端工程师');
    expect(companies).not.toContain('丙公司:高级前端工程师');
  });

  it('人工标记非外包会覆盖标题里的「驻场」', () => {
    const db = seed();
    const job = getJob(db, 4);
    expect(job?.outsourcing).toBe('no');
    expect(job?.tags).not.toContain('外包');
  });

  it('没有人工标记时才使用关键词启发式', () => {
    const db = seed();
    const job = getJob(db, 1);
    expect(job?.outsourcing).toBe('auto');
    expect(job?.tags).toContain('外包');
  });

  it('setJobOutsourcing 写入后立即生效，传 null 可清除', () => {
    const db = seed();

    const flagged = setJobOutsourcing(db, 2, true);
    expect(flagged?.outsourcing).toBe('yes');
    expect(flagged?.tags).toContain('外包');

    const cleared = setJobOutsourcing(db, 2, null);
    expect(cleared?.outsourcing).toBe('auto');
    expect(cleared?.tags).not.toContain('外包');
  });

  it('mapJobRow 对未知岗位（无标记）按 auto 处理', () => {
    const db = seed();
    const row = db
      .prepare("select * from jobs where encrypt_job_id = 'b'")
      .get() as Parameters<typeof mapJobRow>[0];

    const job = mapJobRow(row);
    expect(job.outsourcing).toBe('auto');
    expect(job.tags).not.toContain('外包');
  });
});
