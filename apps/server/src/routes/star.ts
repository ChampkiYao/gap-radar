/** STAR 案例库接口。 */

import { Router } from 'express';
import { z } from 'zod';
import { getDb } from '../db/client';
import { badRequest, notFound } from '../lib/errors';
import {
  createStarStory,
  deleteStarStory,
  listStarStories,
  updateStarStory,
} from '../services/star/store';

export const starRouter: Router = Router();

const storySchema = z.object({
  title: z.string().trim().min(1).max(120),
  situation: z.string().max(1000).default(''),
  task: z.string().max(1000).default(''),
  action: z.string().max(2000).default(''),
  result: z.string().max(1000).default(''),
  tags: z.array(z.string().trim().min(1)).max(10).default([]),
});

starRouter.get('/star-stories', (_req, res) => {
  res.json({ ok: true, data: listStarStories(getDb()) });
});

starRouter.post('/star-stories', (req, res) => {
  const parsed = storySchema.safeParse(req.body);
  if (!parsed.success) throw badRequest('参数不合法', parsed.error.issues);
  res.status(201).json({ ok: true, data: createStarStory(getDb(), parsed.data) });
});

starRouter.put('/star-stories/:id', (req, res) => {
  const parsed = storySchema.safeParse(req.body);
  if (!parsed.success) throw badRequest('参数不合法', parsed.error.issues);
  const id = Number(req.params.id);
  if (!Number.isInteger(id) || id <= 0) throw badRequest('id 不合法');
  res.json({ ok: true, data: updateStarStory(getDb(), id, parsed.data) });
});

starRouter.delete('/star-stories/:id', (req, res) => {
  const id = Number(req.params.id);
  if (!Number.isInteger(id) || id <= 0) throw badRequest('id 不合法');
  if (!deleteStarStory(getDb(), id)) throw notFound('案例不存在');
  res.json({ ok: true, data: { deleted: true } });
});
