/**
 * 公司外包标记：人工判断优先于「外包/驻场」关键词启发式。
 *
 * 为什么需要人工：关键词只能看标题/JD，很多外包公司岗位描述里并不写「外包」；
 * 反过来，自研公司也可能因为「项目制」被误判。用户去网上查过之后，以他的标记为准。
 */

import type { Db } from '../../db/client';

export interface OutsourcingFlag {
  company: string;
  outsourcing: boolean;
  updatedAt: string;
}

/** 列出全部人工标记。 */
export function listOutsourcingFlags(db: Db): OutsourcingFlag[] {
  const rows = db
    .prepare('select company, is_outsourcing, updated_at from outsourcing_flags order by updated_at desc')
    .all() as Array<{ company: string; is_outsourcing: number; updated_at: string }>;

  return rows.map((row) => ({
    company: row.company,
    outsourcing: row.is_outsourcing === 1,
    updatedAt: row.updated_at,
  }));
}

/**
 * 设置/清除某公司的外包标记。
 *
 * `outsourcing` 传 null 表示删除标记、恢复关键词自动判断。
 */
export function setOutsourcingFlag(
  db: Db,
  company: string,
  outsourcing: boolean | null,
): OutsourcingFlag | null {
  const name = company.trim();

  if (outsourcing === null) {
    db.prepare('delete from outsourcing_flags where company = ?').run(name);
    return null;
  }

  const updatedAt = new Date().toISOString();
  db.prepare(
    `insert into outsourcing_flags (company, is_outsourcing, updated_at)
     values (@company, @flag, @updatedAt)
     on conflict (company) do update set
       is_outsourcing = excluded.is_outsourcing,
       updated_at = excluded.updated_at`,
  ).run({ company: name, flag: outsourcing ? 1 : 0, updatedAt });

  return { company: name, outsourcing, updatedAt };
}
