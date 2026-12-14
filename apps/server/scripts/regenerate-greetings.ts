/**
 * 批量重新生成全部招呼语（改了招呼语 prompt 之后重跑用）。
 *
 * 用法（在仓库根目录）：
 *   pnpm --filter @gap/server exec tsx scripts/regenerate-greetings.ts --dry-run
 *   pnpm --filter @gap/server exec tsx scripts/regenerate-greetings.ts
 *   pnpm --filter @gap/server exec tsx scripts/regenerate-greetings.ts --limit 50 --concurrency 2
 *
 * 行为：
 * - 默认重生成所有「未归档岗位」的 matches.greeting（每条都是新口径）；
 * - 写入真实库，失败的那条不覆盖旧值；
 * - 每 20 条打印一次进度与累计花费；
 * - 并发默认 3（和匹配的默认并发一致），可按接口限流调整。
 */

import pLimit from 'p-limit';
import { getDb } from '../src/db/client';
import { generateGreeting } from '../src/services/analysis/greeting';
import { getLlmSettings } from '../src/services/settings/store';

interface Row {
  analysisId: string;
  jobId: number;
}

function flag(name: string): boolean {
  return process.argv.includes(name);
}

function option(name: string, fallback: number): number {
  const index = process.argv.indexOf(name);
  if (index < 0) return fallback;
  const raw = process.argv[index + 1];
  const value = Number(raw);
  if (!Number.isFinite(value) || value <= 0) {
    throw new Error(`参数 ${name} 需要是正数，收到 ${raw ?? '（空）'}`);
  }
  return Math.trunc(value);
}

const dryRun = flag('--dry-run');
const includeArchived = flag('--include-archived');
const limit = option('--limit', 0);
const concurrency = option('--concurrency', 3);

const db = getDb();

const rows = db
  .prepare(
    `select m.analysis_id as analysisId, m.job_id as jobId
       from matches m
       join jobs j on j.id = m.job_id
       join analysis a on a.id = m.analysis_id
      where (? = 1 or j.archived_at = '')
      order by m.score desc, m.created_at desc
      ${limit > 0 ? 'limit ?' : ''}`,
  )
  .all(...(limit > 0 ? [includeArchived ? 1 : 0, limit] : [includeArchived ? 1 : 0])) as Row[];

const distinctJobs = new Set(rows.map((row) => row.jobId)).size;

console.log(
  `待重生成：${rows.length} 条（${distinctJobs} 个岗位）${includeArchived ? '，含已归档岗位' : '，不含已归档岗位'}`,
);
console.log(`并发 ${concurrency}${limit > 0 ? `，本次最多 ${limit} 条` : ''}`);

if (dryRun) {
  console.log('--dry-run：不调用模型、不写库。');
  process.exit(0);
}

if (rows.length === 0) {
  console.log('没有需要重生成的记录。');
  process.exit(0);
}

const settings = getLlmSettings(db);
const run = pLimit(concurrency);

let done = 0;
let ok = 0;
let failed = 0;
let tokens = 0;
let costUsd = 0;
const failures: string[] = [];

await Promise.all(
  rows.map((row) =>
    run(async () => {
      try {
        const result = await generateGreeting({
          db,
          settings,
          analysisId: row.analysisId,
          jobId: row.jobId,
        });
        ok += 1;
        tokens += result.tokens;
        costUsd += result.costUsd;
      } catch (error) {
        failed += 1;
        const message = error instanceof Error ? error.message : String(error);
        failures.push(`${row.analysisId}#${row.jobId}: ${message}`);
      } finally {
        done += 1;
        if (done % 20 === 0 || done === rows.length) {
          console.log(
            `进度 ${done}/${rows.length} · 成功 ${ok} · 失败 ${failed} · 已花 $${costUsd.toFixed(4)}`,
          );
        }
      }
    }),
  ),
);

console.log(`\n完成：成功 ${ok}，失败 ${failed}，覆盖 ${ok} 条招呼语。`);
console.log(`花费：$${costUsd.toFixed(4)}，token ${tokens}`);
if (failures.length > 0) {
  console.log(`\n失败样例（前 10 条）：`);
  for (const item of failures.slice(0, 10)) console.log(`- ${item}`);
  process.exitCode = 1;
}
