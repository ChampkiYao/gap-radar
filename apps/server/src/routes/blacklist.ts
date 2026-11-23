/**
 * 黑名单规则接口：公司名 / 关键词的增删改查。
 */

import { Router } from 'express';
import { z } from 'zod';
import { getDb } from '../db/client';
import { badRequest } from '../lib/errors';
import {
  addRule,
  deleteRule,
  listRules,
  toggleRule,
} from '../services/blacklist/store';

export const blacklistRouter: Router = Router();

blacklistRouter.get('/blacklist/rules', (_req, res) => {
  res.json({ ok: true, data: listRules(getDb()) });
});

const createSchema = z.object({
  type: z.enum(['company', 'keyword']),
  value: z.string().trim().min(1).max(50),
});

blacklistRouter.post('/blacklist/rules', (req, res) => {
  const parsed = createSchema.safeParse(req.body);
  if (!parsed.success) throw badRequest('需要 { type, value }', parsed.error.issues);

  res.status(201).json({ ok: true, data: addRule(getDb(), parsed.data.type, parsed.data.value) });
});

blacklistRouter.post('/blacklist/rules/:id/toggle', (req, res) => {
  const id = Number(req.params.id);
  if (!Number.isInteger(id) || id <= 0) throw badRequest('规则 id 不合法');
  res.json({ ok: true, data: toggleRule(getDb(), id) });
});

blacklistRouter.delete('/blacklist/rules/:id', (req, res) => {
  const id = Number(req.params.id);
  if (!Number.isInteger(id) || id <= 0) throw badRequest('规则 id 不合法');

  deleteRule(getDb(), id);
  res.json({ ok: true, data: { id, deleted: true } });
});
