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
export const SCHEMA_VERSION = 19;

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

  // 幂等补列：不只看 user_version——版本号可能先涨、列后加，
  // 那样已升级的库就永远补不上。pragma table_info 判断一次很便宜。
  ensureColumn(db, 'resume', 'degree', "TEXT NOT NULL DEFAULT ''");
  ensureColumn(db, 'resume', 'city', "TEXT NOT NULL DEFAULT ''");
  ensureColumn(db, 'matches', 'greeting', "TEXT NOT NULL DEFAULT ''");
  ensureColumn(db, 'jobs', 'archived_at', "TEXT NOT NULL DEFAULT ''");
  // 岗位级外包人工标记：1=外包，0=非外包，NULL=按关键词自动判断
  ensureColumn(db, 'jobs', 'outsourcing_override', 'INTEGER');
  // 业务标签派生列：判定搬到 JS（词边界/否定排除），SQL 只做 ',标签,' 精确匹配
  ensureColumn(db, 'jobs', 'business_tags', "TEXT NOT NULL DEFAULT ''");
  ensureColumn(db, 'jobs', 'tag_evidence_json', "TEXT NOT NULL DEFAULT '[]'");
  ensureColumn(db, 'jobs', 'tag_rules_version', 'INTEGER NOT NULL DEFAULT 0');
  // 模型行业判定（批量补齐）：与 business_tags 分列，能区分「规则判的」和「模型猜的」
  ensureColumn(db, 'jobs', 'industry_json', "TEXT NOT NULL DEFAULT ''");
  // 公司级标记已改为岗位级（v0.1 试行版未产生真实数据），直接清掉旧表
  db.exec('drop table if exists outsourcing_flags');
  // 采集条件先补列，再做重建（重建 SQL 会带上这一列）
  ensureColumn(db, 'crawl_tasks', 'filters_json', "TEXT NOT NULL DEFAULT '{}'");
  ensureColumn(db, 'crawl_tasks', 'current_page', 'INTEGER NOT NULL DEFAULT 0');
  ensureColumn(db, 'crawl_tasks', 'current_index', 'INTEGER NOT NULL DEFAULT 0');
  ensureColumn(db, 'crawl_tasks', 'current_total', 'INTEGER NOT NULL DEFAULT 0');
  // 抓取条数里「新增」之外的「已存在、仅更新」数量
  ensureColumn(db, 'crawl_tasks', 'updated', 'INTEGER NOT NULL DEFAULT 0');
  // 采集方式：search=关键词搜索，recommend=BOSS 推荐页
  ensureColumn(db, 'crawl_tasks', 'mode', "TEXT NOT NULL DEFAULT 'search'");
  // 推荐模式按某条求职期望推荐（BOSS 的 encryptExpectId）
  ensureColumn(db, 'crawl_tasks', 'expect_id', "TEXT NOT NULL DEFAULT ''");
  ensureColumn(db, 'crawl_tasks', 'expect_name', "TEXT NOT NULL DEFAULT ''");
  // 投递分层：侦察 / 试水 / 正式
  ensureColumn(db, 'applications', 'tier', "TEXT NOT NULL DEFAULT 'formal'");
  // 内推记录
  ensureColumn(db, 'applications', 'referral_contact', "TEXT NOT NULL DEFAULT ''");
  ensureColumn(db, 'applications', 'referral_status', "TEXT NOT NULL DEFAULT ''");
  ensureColumn(db, 'applications', 'referral_note', "TEXT NOT NULL DEFAULT ''");
  // 出发前确认清单（JSON 数组，存已问清的 key）
  ensureColumn(db, 'applications', 'prep_checklist_json', "TEXT NOT NULL DEFAULT '[]'");
  // 简历扩展：联系方式 / 教育 / 工作经历 / 链接
  ensureColumn(db, 'resume', 'phone', "TEXT NOT NULL DEFAULT ''");
  ensureColumn(db, 'resume', 'email', "TEXT NOT NULL DEFAULT ''");
  ensureColumn(db, 'resume', 'expected_salary', "TEXT NOT NULL DEFAULT ''");
  ensureColumn(db, 'resume', 'school', "TEXT NOT NULL DEFAULT ''");
  ensureColumn(db, 'resume', 'major', "TEXT NOT NULL DEFAULT ''");
  ensureColumn(db, 'resume', 'works_json', "TEXT NOT NULL DEFAULT '[]'");
  ensureColumn(db, 'resume', 'links_json', "TEXT NOT NULL DEFAULT '[]'");
  ensureColumn(db, 'resume', 'certificates_json', "TEXT NOT NULL DEFAULT '[]'");
  // 原始简历文件：上传的 PDF/DOCX 存 data/uploads，便于下载与后续生成
  ensureColumn(db, 'resume', 'source_path', "TEXT NOT NULL DEFAULT ''");
  ensureColumn(db, 'resume', 'source_name', "TEXT NOT NULL DEFAULT ''");
  ensureColumn(db, 'resume', 'source_size', 'INTEGER NOT NULL DEFAULT 0');

  // 状态枚举加过值（waiting_login），SQLite 的 CHECK 约束改不了，只能重建表
  ensureCrawlStatusConstraint(db);

  const row = db.pragma('user_version', { simple: true });
  const version = typeof row === 'number' ? row : 0;

  if (version < SCHEMA_VERSION) {
    db.pragma(`user_version = ${SCHEMA_VERSION}`);
  }
}

/** 幂等补列：CREATE TABLE IF NOT EXISTS 不会给老表加字段。 */
function ensureColumn(db: Db, table: string, column: string, definition: string): void {
  const columns = db.pragma(`table_info(${table})`) as Array<{ name: string }>;
  if (columns.some((item) => item.name === column)) return;
  db.exec(`alter table ${table} add column ${column} ${definition}`);
}

/**
 * 老库的 `crawl_tasks.status` CHECK 里没有 `waiting_login`，写入会被约束拒绝。
 *
 * SQLite 不能 ALTER CHECK，只能「建新表 → 搬数据 → 删旧表 → 改名」。
 * 期间关掉外键，避免 DROP 时把 crawl_logs 的级联删掉。
 */
function ensureCrawlStatusConstraint(db: Db): void {
  const row = db
    .prepare("select sql from sqlite_master where type = 'table' and name = 'crawl_tasks'")
    .get() as { sql: string } | undefined;

  if (!row || row.sql.includes('waiting_login')) return;

  db.pragma('foreign_keys = OFF');
  try {
    db.exec(`
      CREATE TABLE crawl_tasks_new (
        id          TEXT PRIMARY KEY,
        keyword     TEXT NOT NULL,
        mode        TEXT NOT NULL DEFAULT 'search',
        expect_id   TEXT NOT NULL DEFAULT '',
        expect_name TEXT NOT NULL DEFAULT '',
        city        TEXT NOT NULL DEFAULT '深圳',
        max_pages   INTEGER NOT NULL DEFAULT 5,
        pages_done  INTEGER NOT NULL DEFAULT 0,
        status      TEXT NOT NULL CHECK (status IN
                      ('idle','waiting_login','running','paused','done','failed','blocked')),
        fetched     INTEGER NOT NULL DEFAULT 0,
        inserted    INTEGER NOT NULL DEFAULT 0,
        updated     INTEGER NOT NULL DEFAULT 0,
        failed      INTEGER NOT NULL DEFAULT 0,
        cursor_json TEXT NOT NULL DEFAULT '{}',
        last_error  TEXT NOT NULL DEFAULT '',
        filters_json TEXT NOT NULL DEFAULT '{}',
        created_at  TEXT NOT NULL,
        updated_at  TEXT NOT NULL
      );
      INSERT INTO crawl_tasks_new
        (id, keyword, mode, expect_id, expect_name, city, max_pages, pages_done, status, fetched, inserted, updated, failed, cursor_json, last_error, filters_json, created_at, updated_at)
      SELECT
        id, keyword, mode, expect_id, expect_name, city, max_pages, pages_done, status, fetched, inserted, updated, failed, cursor_json, last_error, filters_json, created_at, updated_at
      FROM crawl_tasks;
      DROP TABLE crawl_tasks;
      ALTER TABLE crawl_tasks_new RENAME TO crawl_tasks;
    `);
  } finally {
    db.pragma('foreign_keys = ON');
  }
}
