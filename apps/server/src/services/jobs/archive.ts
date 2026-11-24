/**
 * 岗位归档（软删除）：过期清理与低性价比整理都走这里。
 *
 * 只打 `archived_at` 时间戳，不删数据——匹配记录、缺口报告都还引用得到；
 * 列表、筛选、批量匹配默认排除归档岗位（见 jobs/query.ts）。
 */

import type { StalePreview } from '@gap/shared';
import type { Db } from '../../db/client';

/** 归档指定岗位，返回实际归档数量。 */
export function archiveJobs(db: Db, ids: number[]): number {
  if (ids.length === 0) return 0;

  const now = new Date().toISOString();
  const statement = db.prepare(
    "update jobs set archived_at = ? where id = ? and archived_at = ''",
  );

  const run = db.transaction((list: number[]) => {
    let changed = 0;
    for (const id of list) {
      changed += Number(statement.run(now, id).changes > 0);
    }
    return changed;
  });

  return run(ids);
}

/** 从回收站恢复岗位，返回实际恢复数量。 */
export function restoreJobs(db: Db, ids: number[]): number {
  if (ids.length === 0) return 0;

  const statement = db.prepare("update jobs set archived_at = '' where id = ? and archived_at <> ''");

  const run = db.transaction((list: number[]) => {
    let changed = 0;
    for (const id of list) {
      changed += Number(statement.run(id).changes > 0);
    }
    return changed;
  });

  return run(ids);
}

/** 预览「多少天没更新过」的岗位。 */
export function stalePreview(db: Db, days: number): StalePreview {
  const cutoff = `-${days} days`;

  const countRow = db
    .prepare(
      "select count(*) as total from jobs where archived_at = '' and julianday(fetched_at) < julianday('now', ?)",
    )
    .get(cutoff) as { total: number } | undefined;

  const samples = db
    .prepare(
      `select id, title, company, fetched_at
       from jobs
       where archived_at = '' and julianday(fetched_at) < julianday('now', ?)
       order by fetched_at asc
       limit 10`,
    )
    .all(cutoff) as unknown as Array<{
    id: number;
    title: string;
    company: string;
    fetched_at: string;
  }>;

  return {
    days,
    count: countRow?.total ?? 0,
    samples: samples.map((row) => ({
      id: row.id,
      title: row.title,
      company: row.company,
      fetchedAt: row.fetched_at,
    })),
  };
}

/** 归档所有超过 N 天没更新的岗位，返回数量。 */
export function archiveStale(db: Db, days: number): number {
  const now = new Date().toISOString();
  const result = db
    .prepare(
      `update jobs set archived_at = ?
       where archived_at = '' and julianday(fetched_at) < julianday('now', ?)`,
    )
    .run(now, `-${days} days`);

  return Number(result.changes);
}
