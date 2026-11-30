/** STAR 案例库：可跨岗位复用的面试故事。 */

import type { StarStory } from '@gap/shared';
import type { Db } from '../../db/client';
import { notFound } from '../../lib/errors';

interface Row {
  id: number;
  title: string;
  situation: string;
  task: string;
  action: string;
  result: string;
  tags_json: string;
  created_at: string;
}

function mapRow(row: Row): StarStory {
  let tags: string[] = [];
  try {
    const parsed: unknown = JSON.parse(row.tags_json);
    if (Array.isArray(parsed)) tags = parsed.filter((item): item is string => typeof item === 'string');
  } catch {
    tags = [];
  }

  return {
    id: row.id,
    title: row.title,
    situation: row.situation,
    task: row.task,
    action: row.action,
    result: row.result,
    tags,
    createdAt: row.created_at,
  };
}

export function listStarStories(db: Db): StarStory[] {
  const rows = db
    .prepare('select * from star_stories order by created_at desc')
    .all() as unknown as Row[];
  return rows.map(mapRow);
}

export interface StarInput {
  title: string;
  situation: string;
  task: string;
  action: string;
  result: string;
  tags: string[];
}

export function createStarStory(db: Db, input: StarInput): StarStory {
  const result = db
    .prepare(
      `insert into star_stories (title, situation, task, action, result, tags_json, created_at)
       values (?, ?, ?, ?, ?, ?, ?)`,
    )
    .run(
      input.title,
      input.situation,
      input.task,
      input.action,
      input.result,
      JSON.stringify(input.tags),
      new Date().toISOString(),
    );

  const row = db
    .prepare('select * from star_stories where id = ?')
    .get(result.lastInsertRowid) as Row;
  return mapRow(row);
}

export function updateStarStory(db: Db, id: number, input: StarInput): StarStory {
  const exists = db.prepare('select id from star_stories where id = ?').get(id);
  if (!exists) throw notFound('案例不存在');

  db.prepare(
    `update star_stories set title = ?, situation = ?, task = ?, action = ?, result = ?, tags_json = ?
     where id = ?`,
  ).run(
    input.title,
    input.situation,
    input.task,
    input.action,
    input.result,
    JSON.stringify(input.tags),
    id,
  );

  const row = db.prepare('select * from star_stories where id = ?').get(id) as Row;
  return mapRow(row);
}

export function deleteStarStory(db: Db, id: number): boolean {
  return db.prepare('delete from star_stories where id = ?').run(id).changes > 0;
}
