/**
 * 概览接口：给首页一张「全局快照」。
 */

import { Router } from 'express';
import { getDb } from '../db/client';
import { buildOverview } from '../services/overview';

export const overviewRouter: Router = Router();

overviewRouter.get('/overview', (_req, res) => {
  res.json({ ok: true, data: buildOverview(getDb()) });
});
