/**
 * 外包判定：人工标记优先于关键词启发式。
 *
 * 用内存 SQLite，不碰真实 data 目录。
 */

import Database from 'better-sqlite3';
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';
import { jobQuerySchema } from '@gap/shared';
import { mapJobRow } from '../src/services/jobs/mapper';
import { listJobs } from '../src/services/jobs/query';

const SCHEMA = readFileSync(
  fileURLToPath(new URL('../src/db/schema.sql', import.meta.url)),
  'utf8',
);

function seed(): Database.Database {
  const db = new Database(':memory:');
  db.exec(SCHEMA);

  const insertJob = db.prepare(
    `insert into jobs (source, encrypt_job_id, title, company, jd_text, skills_json, fetched_at)
     values ('boss', @key, @title, @company, @jd, '[]', '2026-01-01T00:00:00Z')`,
  );

  // A：标题含「外包」→ 启发式命中
  insertJob.run({ key: 'a', title: '前端开发（外包）', company: '甲公司', jd: '驻场开发' });
  // B：干净 → 非外包
  insertJob.run({ key: 'b', title: '前端开发工程师', company: '乙公司', jd: '自研产品' });
  // C：干净但公司被人工标记为外包
  insertJob.run({ key: 'c', title: '高级前端工程师', company: '丙公司', jd: '自研产品' });
  // D：标题含「驻场」但公司被人工标记为非外包（覆盖误判）
  insertJob.run({ key: 'd', title: '驻场前端工程师', company: '丁公司', jd: '驻场项目' });

  db.prepare(
    `insert into outsourcing_flags (company, is_outsourcing, updated_at)
     values ('丙公司', 1, '2026-01-01T00:00:00Z'), ('丁公司', 0, '2026-01-01T00:00:00Z')`,
  ).run();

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

  it('只看外包：包含关键词命中与人工标记外包的公司', () => {
    const db = seed();
    const result = listJobs(db, query({ tags: '外包' }));

    expect(result.items.map((item) => item.company).sort()).toEqual(['丙公司', '甲公司']);
  });

  it('人工标记非外包会覆盖标题里的「驻场」', () => {
    const db = seed();
    const row = db
      .prepare(
        `select j.*, f.is_outsourcing as outsourcing_flag from jobs j
         left join outsourcing_flags f on f.company = j.company
         where j.company = '丁公司'`,
      )
      .get() as Parameters<typeof mapJobRow>[0];

    const job = mapJobRow(row);
    expect(job.outsourcing).toBe('no');
    expect(job.tags).not.toContain('外包');
  });

  it('没有人工标记时才使用关键词启发式', () => {
    const db = seed();
    const row = db
      .prepare(
        `select j.*, f.is_outsourcing as outsourcing_flag from jobs j
         left join outsourcing_flags f on f.company = j.company
         where j.company = '甲公司'`,
      )
      .get() as Parameters<typeof mapJobRow>[0];

    const job = mapJobRow(row);
    expect(job.outsourcing).toBe('auto');
    expect(job.tags).toContain('外包');
  });
});
