/**
 * 把导出的 JSON 灌进运行中的 API。
 *
 * 用法：
 *   node scripts/import-jobs.mjs                        # 自动找 data/imports 下最新的文件
 *   node scripts/import-jobs.mjs --file path/to.json
 *   node scripts/import-jobs.mjs --url http://127.0.0.1:8788
 *
 * 为什么走 HTTP 而不是直接写库：导入逻辑（校验、UPSERT、薪资解析）只有服务端一份，
 * 脚本再写一遍就会分叉；顺带还能验证接口本身。
 */

import { readdirSync, readFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = resolve(fileURLToPath(new URL('..', import.meta.url)));

function readArg(name) {
  const index = process.argv.indexOf(`--${name}`);
  if (index === -1) return undefined;
  return process.argv[index + 1];
}

/** 找 data/imports 下最新的 json。 */
function latestExportFile() {
  const dir = join(ROOT, 'data', 'imports');
  const files = readdirSync(dir)
    .filter((name) => name.endsWith('.json'))
    .sort();
  const last = files.at(-1);
  if (!last) throw new Error(`目录里没有可导入的 JSON：${dir}`);
  return join(dir, last);
}

const file = readArg('file') ?? latestExportFile();
const baseUrl = readArg('url') ?? 'http://127.0.0.1:8788';

const payload = JSON.parse(readFileSync(file, 'utf8'));

if (!payload || !Array.isArray(payload.items)) {
  console.error('文件结构不对：需要 {source, items[]}');
  process.exit(1);
}

console.log(`导入 ${payload.items.length} 条 → ${baseUrl}/api/jobs/import`);

const response = await fetch(`${baseUrl}/api/jobs/import`, {
  method: 'POST',
  headers: { 'Content-Type': 'application/json' },
  body: JSON.stringify({ source: payload.source ?? 'boss', items: payload.items }),
});

const body = await response.json().catch(() => null);

if (!response.ok || !body || body.ok !== true) {
  console.error('导入失败：', JSON.stringify(body).slice(0, 500));
  process.exit(1);
}

const result = body.data;
console.log(
  `完成：收到 ${result.received}，新增 ${result.inserted}，更新 ${result.updated}，` +
    `跳过 ${result.skipped}，无效 ${result.invalid.length}`,
);

if (result.invalid.length > 0) {
  console.log('前 3 条无效原因：');
  for (const item of result.invalid.slice(0, 3)) {
    console.log(`  #${item.index} ${item.reason}`);
  }
}
