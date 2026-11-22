/**
 * SQLite 连接与建表。
 *
 * better-sqlite3 是同步 API：单机工具里它比异步驱动简单得多——没有连接池、
 * 没有 await，事务里想读就读。代价是长查询会阻塞事件循环，所以：
 * - 单条 SQL 都加索引、限制返回量；
 * - 批量写用事务包起来（几百条插入 10ms 级）；
 * - 真正的长任务（LLM、采集）在队列里跑，不占着请求线程不放。
 */

import Database from 'better-sqlite3';
import { mkdirSync, readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { env } from '../env';

/** better-sqlite3 的库实例类型别名，避免到处写 `Database.Database`。 */
export type Db = Database.Database;

/** 当前 schema 版本；每次改 schema.sql 都要 +1 并补迁移分支。 */
export const SCHEMA_VERSION = 1;

const HERE = dirname(fileURLToPath(import.meta.url));

let singleton: Db | null = null;

/** 建库、开 WAL、执行 DDL（幂等）。 */
export function openDatabase(dbPath: string = env.DB_PATH): Db {
  mkdirSync(dirname(dbPath), { recursive: true });
  const db = new Database(dbPath);

  // WAL：读写不互斥，匹配任务写日志时列表页照样能查。
  db.pragma('journal_mode = WAL');
  db.pragma('foreign_keys = ON');
  // 采集与匹配并发写时，先等 5 秒再报 SQLITE_BUSY。
  db.pragma('busy_timeout = 5000');

  migrate(db);
  return db;
}

/** 进程内单例；测试可以传自己的库路径。 */
export function getDb(): Db {
  singleton ??= openDatabase();
  return singleton;
}

/** 关闭连接（测试与优雅退出用）。 */
export function closeDb(): void {
  singleton?.close();
  singleton = null;
}

/**
 * 幂等迁移：先跑 schema.sql（全是 IF NOT EXISTS），再按 user_version 做增量。
 *
 * 现在只有 v1，增量分支留空；等 P1 加字段时往 `if (version < 2)` 里补 ALTER TABLE。
 */
function migrate(db: Db): void {
  const ddl = readFileSync(join(HERE, 'schema.sql'), 'utf8');
  db.exec(ddl);

  const row = db.pragma('user_version', { simple: true });
  const version = typeof row === 'number' ? row : 0;

  if (version < SCHEMA_VERSION) {
    // v1：初始结构，schema.sql 已经建好，只需记录版本号。
    db.pragma(`user_version = ${SCHEMA_VERSION}`);
  }
}
