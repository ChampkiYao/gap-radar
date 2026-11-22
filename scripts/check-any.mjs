/**
 * 校验源码里没有 `: any` / `as any`。
 *
 * 这是验收标准之一（`grep -r ": any" src` 为空），用脚本固化下来，
 * 免得靠人肉 grep 时才想起来。退出码 1 表示发现违规。
 */

import { readdirSync, readFileSync, statSync } from 'node:fs';
import { join, relative } from 'node:path';

const ROOT = new URL('..', import.meta.url).pathname;
const SCAN_DIRS = ['apps/server/src', 'apps/web/src', 'packages/shared/src'];
const EXTENSIONS = ['.ts', '.vue', '.mts', '.cts'];
const PATTERN = /(?::\s*any\b|\bas\s+any\b)/;

/** 递归收集要扫描的文件。 */
function walk(dir, acc = []) {
  for (const name of readdirSync(dir)) {
    const full = join(dir, name);
    const stat = statSync(full);
    if (stat.isDirectory()) {
      if (name === 'node_modules' || name === 'dist') continue;
      walk(full, acc);
    } else if (EXTENSIONS.some((ext) => name.endsWith(ext))) {
      acc.push(full);
    }
  }
  return acc;
}

const hits = [];

for (const rel of SCAN_DIRS) {
  const dir = join(ROOT, rel);
  let files;
  try {
    files = walk(dir);
  } catch {
    continue; // 目录还没建（例如新克隆的仓库）
  }

  for (const file of files) {
    const lines = readFileSync(file, 'utf8').split('\n');
    lines.forEach((line, index) => {
      if (PATTERN.test(line)) {
        hits.push(`${relative(ROOT, file)}:${index + 1}: ${line.trim()}`);
      }
    });
  }
}

if (hits.length > 0) {
  console.error('发现显式 any：');
  for (const hit of hits) console.error(`  ${hit}`);
  process.exit(1);
}

console.log('check:any 通过：源码中没有显式 any');
