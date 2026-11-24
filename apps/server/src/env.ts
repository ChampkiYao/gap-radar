/**
 * 环境变量：启动即校验，缺关键项直接退出，不把错误拖到第一次调用 LLM 时。
 *
 * 全部从 `.env` 读（不提交仓库），`.env.example` 是清单。
 * 数值一律用 `z.coerce`，因为环境变量天生是字符串。
 */

import { config as loadDotenv } from 'dotenv';
import { existsSync } from 'node:fs';
import { dirname, isAbsolute, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { z } from 'zod';

/** 仓库根目录（apps/server/src/env.ts 往上三层）。 */
export const REPO_ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '../../..');

/** 环境变量文件固定在仓库根：`pnpm --filter` 启动时 cwd 是 apps/server，不能依赖 cwd。 */
export const ENV_FILE = resolve(REPO_ROOT, '.env');

loadDotenv({ path: ENV_FILE, quiet: true });

const envSchema = z.object({
  PORT: z.coerce.number().int().min(1).max(65535).default(8788),
  DB_PATH: z.string().min(1).default('./data/app.db'),

  LLM_BASE_URL: z.string().min(1).default('https://api.deepseek.com/v1'),
  LLM_API_KEY: z.string().default(''),
  LLM_MODEL: z.string().min(1).default('deepseek-chat'),
  LLM_TEMPERATURE: z.coerce.number().min(0).max(2).default(0.2),
  /** 招呼语单独的温度：文案比打分更需要自然措辞。 */
  LLM_GREETING_TEMPERATURE: z.coerce.number().min(0).max(2).default(0.6),
  /** 推理强度：部分 OpenAI 兼容服务支持 low/medium/high/max；空 = 不发送。 */
  LLM_REASONING_EFFORT: z.enum(['', 'low', 'medium', 'high', 'max']).default(''),
  LLM_TIMEOUT_MS: z.coerce.number().int().min(1000).max(600000).default(60000),
  LLM_CONCURRENCY: z.coerce.number().int().min(1).max(3).default(3),
  LLM_MAX_RETRIES: z.coerce.number().int().min(0).max(5).default(2),

  PRICE_INPUT_USD_PER_M: z.coerce.number().min(0).default(0.28),
  PRICE_OUTPUT_USD_PER_M: z.coerce.number().min(0).default(0.42),

  CRAWL_HEADLESS: z
    .enum(['true', 'false'])
    .default('false')
    .transform((v) => v === 'true'),
  /** 采集用的浏览器：Edge 与 Chrome 走同一套 CDP。 */
  CRAWL_BROWSER: z.enum(['chrome', 'edge']).default('edge'),
  CRAWL_PROFILE_DIR: z.string().default('./data/pw-profile'),
  CRAWL_PAGE_DELAY_MIN_MS: z.coerce.number().int().min(500).default(2000),
  CRAWL_PAGE_DELAY_MAX_MS: z.coerce.number().int().min(500).default(4000),
  CRAWL_DETAIL_DELAY_MIN_MS: z.coerce.number().int().min(200).default(800),
  CRAWL_DETAIL_DELAY_MAX_MS: z.coerce.number().int().min(200).default(1500),
  CRAWL_MAX_PAGES: z.coerce.number().int().min(1).max(50).default(10),
  /** 等待人工登录的最长时间（毫秒）：扫码 + 短信可能花几分钟。 */
  CRAWL_LOGIN_TIMEOUT_MS: z.coerce.number().int().min(10_000).max(1_800_000).default(300_000),
});

const parsed = envSchema.safeParse(process.env);

if (!parsed.success) {
  const lines = parsed.error.issues.map((i) => `  - ${i.path.join('.') || '(root)'}: ${i.message}`);
  console.error(['环境变量校验失败，请对照 .env.example 修正：', ...lines].join('\n'));
  process.exit(1);
}

/** 把相对路径统一钉到仓库根，避免「在哪个目录启动」影响数据落点。 */
export function resolveFromRoot(p: string): string {
  return isAbsolute(p) ? p : resolve(REPO_ROOT, p);
}

/** 校验过的环境变量快照。 */
export const env = {
  ...parsed.data,
  DB_PATH: resolveFromRoot(parsed.data.DB_PATH),
  CRAWL_PROFILE_DIR: resolveFromRoot(parsed.data.CRAWL_PROFILE_DIR),
};

/** 数据目录（`data/`），首次启动自动创建。 */
export const DATA_DIR = resolve(REPO_ROOT, 'data');

/** 提醒：没配 key 时服务照常起，只是匹配接口会明确报错。 */
export const hasLlmKey = env.LLM_API_KEY.trim().length > 0;

/** 便于启动时一眼确认文件加载成功。 */
export const hasEnvFile = existsSync(ENV_FILE);
