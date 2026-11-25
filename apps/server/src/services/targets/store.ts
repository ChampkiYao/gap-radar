/** 目标公司：一次性资源，收藏后正式阶段再投。 */

import type { TargetCompany } from '@gap/shared';
import type { Db } from '../../db/client';

interface Row {
  name: string;
  note: string;
  created_at: string;
}

function mapRow(row: Row): TargetCompany {
  return { name: row.name, note: row.note, createdAt: row.created_at };
}

export function listTargetCompanies(db: Db): TargetCompany[] {
  const rows = db
    .prepare('select * from target_companies order by created_at desc')
    .all() as unknown as Row[];
  return rows.map(mapRow);
}

export function addTargetCompany(db: Db, name: string, note = ''): TargetCompany {
  const trimmed = name.trim();
  if (!trimmed) throw new Error('公司名不能为空');

  db.prepare(
    `insert into target_companies (name, note, created_at) values (?, ?, ?)
     on conflict (name) do update set note = excluded.note`,
  ).run(trimmed, note.trim(), new Date().toISOString());

  const row = db.prepare('select * from target_companies where name = ?').get(trimmed) as Row;
  return mapRow(row);
}

export function removeTargetCompany(db: Db, name: string): boolean {
  return db.prepare('delete from target_companies where name = ?').run(name).changes > 0;
}

/** 岗位是否属于目标公司（按公司名精确匹配）。 */
export function isTargetCompany(db: Db, company: string): boolean {
  const row = db.prepare('select 1 from target_companies where name = ?').get(company);
  return row !== undefined;
}
