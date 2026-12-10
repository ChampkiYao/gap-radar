/**
 * 合并缺口口径：按「当前启用简历」过滤匹配，而不是把多份简历的分数混在一起。
 *
 * 用内存 SQLite，不碰真实 data 目录。
 */

import Database from 'better-sqlite3';
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';
import { collectGlobalGapInput } from '../src/services/gap/global';

const SCHEMA = readFileSync(
  fileURLToPath(new URL('../src/db/schema.sql', import.meta.url)),
  'utf8',
);

/** 两份简历各跑一个批次：同一岗位在 B 简历下分数明显更高。 */
function seed(): Database.Database {
  const db = new Database(':memory:');
  db.exec(SCHEMA);

  db.prepare(
    `insert into resume (id, name, summary_md, skills_json, projects_json, years, degree, city, is_active, updated_at)
     values ('rs_a', '简历 A', '', '[]', '[]', 3, '本科', '深圳', 1, '2026-01-01T00:00:00Z')`,
  ).run();
  db.prepare(
    `insert into resume (id, name, summary_md, skills_json, projects_json, years, degree, city, is_active, updated_at)
     values ('rs_b', '简历 B', '', '[]', '[]', 3, '本科', '深圳', 0, '2026-01-01T00:00:00Z')`,
  ).run();

  const insertJob = db.prepare(
    "insert into jobs (source, encrypt_job_id, title, company, fetched_at) values ('boss', ?, ?, '示例公司', '2026-01-01T00:00:00Z')",
  );
  insertJob.run('j1', '前端工程师');
  insertJob.run('j2', '全栈工程师');

  const insertAnalysis = db.prepare(
    `insert into analysis (id, resume_id, created_at, model, status, job_count, done_count)
     values (?, ?, '2026-01-01T00:00:00Z', 'deepseek', 'done', 2, 2)`,
  );
  insertAnalysis.run('an_a', 'rs_a');
  insertAnalysis.run('an_b', 'rs_b');

  const insertMatch = db.prepare(
    "insert into matches (analysis_id, job_id, score, created_at) values (?, ?, ?, '2026-01-01T00:00:00Z')",
  );
  insertMatch.run('an_a', 1, 60);
  insertMatch.run('an_a', 2, 50);
  insertMatch.run('an_b', 1, 95);
  insertMatch.run('an_b', 2, 80);

  return db;
}

function scores(input: { matches: Array<{ jobId: number; score: number }> }): number[] {
  return input.matches.map((match) => match.score).sort((a, b) => a - b);
}

describe('collectGlobalGapInput 的简历口径', () => {
  it('只取当前启用简历的匹配，混不到别的简历高分', () => {
    const db = seed();
    const input = collectGlobalGapInput(db, '', [], 'rs_a');

    expect(input.jobCount).toBe(2);
    expect(scores(input)).toEqual([50, 60]);
  });

  it('换一份简历，同一岗位的分数跟着变', () => {
    const db = seed();
    const input = collectGlobalGapInput(db, '', [], 'rs_b');

    expect(scores(input)).toEqual([80, 95]);
  });

  it('显式传 null 时退回旧口径（所有简历混算）', () => {
    const db = seed();
    const input = collectGlobalGapInput(db, '', [], null);

    expect(scores(input)).toEqual([80, 95]);
  });

  it('归档岗位不参与合并口径', () => {
    const db = seed();
    db.prepare("update jobs set archived_at = '2026-02-01T00:00:00Z' where id = 2").run();

    const input = collectGlobalGapInput(db, '', [], 'rs_a');
    expect(input.jobCount).toBe(1);
    expect(input.matches[0]?.jobId).toBe(1);
  });

  it('当前简历没有匹配时给出明确提示', () => {
    const db = seed();
    db.prepare("delete from matches where analysis_id = 'an_b'").run();

    expect(() => collectGlobalGapInput(db, '', [], 'rs_b')).toThrow(/还没有匹配结果/);
  });
});
