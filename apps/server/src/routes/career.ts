/** 转岗路径接口。 */

import { Router } from 'express';
import { z } from 'zod';
import { getDb } from '../db/client';
import { badRequest } from '../lib/errors';
import { buildCareerPath, listCareerRoles } from '../services/career/path';

export const careerRouter: Router = Router();

/** GET /api/career/roles —— 有在库岗位的转岗目标。 */
careerRouter.get('/career/roles', (_req, res) => {
  res.json({ ok: true, data: listCareerRoles(getDb()) });
});

/** GET /api/career/path?keyword=售前 —— 到目标角色的技能路径。 */
careerRouter.get('/career/path', (req, res) => {
  const parsed = z.object({ keyword: z.string().trim().min(1).max(50) }).safeParse(req.query);
  if (!parsed.success) throw badRequest('keyword 不能为空', parsed.error.issues);

  res.json({ ok: true, data: buildCareerPath(getDb(), parsed.data.keyword) });
});
