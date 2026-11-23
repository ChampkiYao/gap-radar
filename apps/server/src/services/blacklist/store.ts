/**
 * 黑名单：按公司名或关键词排除岗位。
 *
 * 规则是「包含匹配」：公司名含「外包」、JD 含「996」都会被拦。
 * 不参与历史的匹配结果，只在岗位列表、筛选项与新建批次时生效。
 */

import type { BlacklistRule } from '@gap/shared';
import type { Db } from '../../db/client';
import { badRequest, notFound } from '../../lib/errors';

interface RuleRow {
  id: number;
  type: string;
  value: string;
  enabled: number;
  created_at: string;
}

function mapRow(row: RuleRow): BlacklistRule {
  return {
    id: row.id,
    type: row.type === 'company' ? 'company' : 'keyword',
    value: row.value,
    enabled: row.enabled === 1,
    createdAt: row.created_at,
  };
}

export function listRules(db: Db): BlacklistRule[] {
  const rows = db
    .prepare('select * from blacklist_rules order by created_at desc')
    .all() as unknown as RuleRow[];
  return rows.map(mapRow);
}

export function addRule(db: Db, type: 'company' | 'keyword', value: string): BlacklistRule {
  const trimmed = value.trim();
  if (trimmed.length === 0) throw badRequest('规则内容不能为空');

  const createdAt = new Date().toISOString();
  db.prepare(
    `insert into blacklist_rules (type, value, enabled, created_at) values (?, ?, 1, ?)
     on conflict (type, value) do update set enabled = 1`,
  ).run(type, trimmed, createdAt);

  const row = db
    .prepare('select * from blacklist_rules where type = ? and value = ?')
    .get(type, trimmed) as unknown as RuleRow;
  return mapRow(row);
}

export function toggleRule(db: Db, id: number): BlacklistRule {
  const row = db.prepare('select * from blacklist_rules where id = ?').get(id) as
    | RuleRow
    | undefined;
  if (!row) throw notFound(`规则 ${id} 不存在`);

  db.prepare('update blacklist_rules set enabled = ? where id = ?').run(row.enabled === 1 ? 0 : 1, id);
  const updated = db.prepare('select * from blacklist_rules where id = ?').get(id) as unknown as RuleRow;
  return mapRow(updated);
}

export function deleteRule(db: Db, id: number): void {
  const result = db.prepare('delete from blacklist_rules where id = ?').run(id);
  if (result.changes === 0) throw notFound(`规则 ${id} 不存在`);
}

/**
 * 生成排除条件（拼进 jobs 查询的 WHERE）。
 *
 * 用 `%||value||%` 拼通配符，占位符仍是命名参数之外的字面量——
 * 但 value 来自黑名单表而不是用户请求，且已做长度校验。
 */
export function blacklistSql(): string {
  return `not exists (
    select 1 from blacklist_rules r
    where r.enabled = 1 and (
      (r.type = 'company' and j.company like '%' || r.value || '%') or
      (r.type = 'keyword' and (j.title like '%' || r.value || '%' or j.jd_text like '%' || r.value || '%'))
    )
  )`;
}
