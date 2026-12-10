/**
 * 手动导入落库的边界：链接带 BOSS 岗位 id 时按 source=boss 存，
 * 同 id 重复导入只更新、不新增；没链接的手动岗位仍按 manual 去重。
 *
 * 用内存 SQLite，不碰真实 data 目录。
 */

import Database from 'better-sqlite3';
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';
import type { ManualJobInput } from '@gap/shared';
import { createManualJob } from '../src/services/jobs/manual';

const SCHEMA = readFileSync(
  fileURLToPath(new URL('../src/db/schema.sql', import.meta.url)),
  'utf8',
);

function makeDb(): Database.Database {
  const db = new Database(':memory:');
  db.exec(SCHEMA);
  return db;
}

const base: ManualJobInput = {
  title: '前端开发工程师',
  company: '某某科技有限公司',
  city: '深圳',
  area: '',
  salaryText: '15-25K',
  experience: '3-5年',
  degree: '本科',
  skills: ['Vue', 'TypeScript'],
  jdText: '负责 Vue3 项目开发、组件库维护与性能优化。',
  url: '',
};

describe('createManualJob 的来源与去重', () => {
  it('链接是 BOSS 岗位详情时记为 boss，并复用链接里的 id', () => {
    const db = makeDb();
    const job = createManualJob(db, {
      ...base,
      url: 'https://www.zhipin.com/job_detail/abc123XYZ.html?lid=1',
    });

    expect(job.source).toBe('boss');
    expect(job.encryptJobId).toBe('abc123XYZ');
    expect(job.title).toBe(base.title);
  });

  it('同一 BOSS 岗位重复导入只更新，不新增第二条', () => {
    const db = makeDb();
    const url = 'https://www.zhipin.com/job_detail/abc123XYZ.html';
    const first = createManualJob(db, { ...base, url });

    const second = createManualJob(db, {
      ...base,
      title: '前端开发工程师（急招）',
      jdText: '第二版 JD：负责广告投放中后台与数据看板开发。',
      url,
    });

    expect(second.id).toBe(first.id);
    expect(second.title).toBe('前端开发工程师（急招）');

    const count = db.prepare('select count(*) as total from jobs').get() as { total: number };
    expect(count.total).toBe(1);
  });

  it('没有 BOSS 链接的手动岗位仍按 manual 去重', () => {
    const db = makeDb();
    const first = createManualJob(db, base);
    const second = createManualJob(db, base);

    expect(first.source).toBe('manual');
    expect(second.id).toBe(first.id);
  });
});
