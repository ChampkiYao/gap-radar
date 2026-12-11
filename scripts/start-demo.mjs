#!/usr/bin/env node
/**
 * 用隔离的演示库启动服务（端口 8790），不影响 data/app.db 里的真实数据。
 */

import { spawn } from 'node:child_process';
import { existsSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const demoDb = join(ROOT, 'data/demo/app.db');

if (!existsSync(demoDb)) {
  console.error('[demo] 没有演示库，先运行：pnpm demo:seed');
  process.exit(1);
}

if (!existsSync(join(ROOT, 'apps/web/dist/index.html'))) {
  console.warn('[demo] 还没构建前端，先运行一次 pnpm build');
}

const child = spawn('pnpm', ['--filter', '@gap/server', 'start'], {
  cwd: ROOT,
  stdio: 'inherit',
  shell: true,
  env: {
    ...process.env,
    DB_PATH: './data/demo/app.db',
    PORT: '8790',
  },
});

child.on('exit', (code) => process.exit(code ?? 0));
