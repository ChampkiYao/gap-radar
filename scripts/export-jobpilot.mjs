/**
 * 把 jobpilot 的 SQLite 库导出成可导入的 JSON。
 *
 * 用法：
 *   node scripts/export-jobpilot.mjs --db "E:/software_projects/jobpilot/data/jobpilot.db"
 *   node scripts/export-jobpilot.mjs            # 读 JOBPILOT_DB 环境变量
 *
 * 输出：data/imports/jobpilot-<时间戳>.json，结构即 POST /api/jobs/import 的请求体。
 */

import Database from 'better-sqlite3';
import { mkdirSync, writeFileSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '..');

/** 解析 --key value 形式的参数。 */
function readArg(name) {
  const index = process.argv.indexOf(`--${name}`);
  if (index === -1) return undefined;
  return process.argv[index + 1];
}

const dbPath = readArg('db') ?? process.env['JOBPILOT_DB'];

if (!dbPath) {
  console.error('缺少 --db 参数（或设置 JOBPILOT_DB 环境变量）');
  console.error('示例：node scripts/export-jobpilot.mjs --db "E:/software_projects/jobpilot/data/jobpilot.db"');
  process.exit(1);
}

const absoluteDb = resolve(dbPath);
let db;

try {
  // readonly：绝不写别人的库
  db = new Database(absoluteDb, { readonly: true, fileMustExist: true });
} catch (error) {
  console.error(`打不开库：${absoluteDb}`);
  console.error(String(error));
  process.exit(1);
}

const rows = db
  .prepare(
    `select encrypt_job_id, site, job_name, brand_name, city_name, area_district,
            salary_desc, job_experience, job_degree, brand_industry, skills,
            job_desc, fetched_at, lid
     from jobs
     where length(encrypt_job_id) > 0 and length(job_name) > 0
     order by fetched_at desc`,
  )
  .all();

db.close();

const payload = {
  source: 'boss',
  exportedAt: new Date().toISOString(),
  sourceDb: absoluteDb,
  count: rows.length,
  items: rows,
};

const outDir = join(ROOT, 'data', 'imports');
mkdirSync(outDir, { recursive: true });

const stamp = new Date().toISOString().replace(/[:.]/g, '-').slice(0, 19);
const outFile = join(outDir, `jobpilot-${stamp}.json`);
writeFileSync(outFile, JSON.stringify(payload), 'utf8');

const withJd = rows.filter((row) => typeof row.job_desc === 'string' && row.job_desc.length > 0).length;
console.log(`已导出 ${rows.length} 条岗位（有 JD 的 ${withJd} 条）`);
console.log(`文件：${outFile}`);
