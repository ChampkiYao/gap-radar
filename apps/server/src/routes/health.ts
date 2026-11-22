/**
 * 健康检查：给前端 / 运维一个「服务和库都活着」的探针。
 *
 * 不查业务表，只查 sqlite_version()，避免库刚建好、表还没数据时误报。
 */

import { Router } from 'express';
import { getDb } from '../db/client';

export const healthRouter: Router = Router();

healthRouter.get('/health', (_req, res) => {
  const row = getDb().prepare('select sqlite_version() as version').get() as
    | { version: string }
    | undefined;

  res.json({
    ok: true,
    data: {
      status: 'ok',
      sqlite: row?.version ?? 'unknown',
      uptimeSec: Math.round(process.uptime()),
      time: new Date().toISOString(),
    },
  });
});
