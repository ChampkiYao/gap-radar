/** 面试复盘接口。 */

import { Router } from 'express';
import { z } from 'zod';
import { getDb } from '../db/client';
import { badRequest, notFound } from '../lib/errors';
import {
  buildPracticeList,
  createInterviewNote,
  deleteInterviewNote,
  listInterviewNotes,
  updateInterviewNote,
} from '../services/interview/notes';

export const interviewsRouter: Router = Router();

const noteSchema = z.object({
  jobId: z.number().int().positive().nullable().optional(),
  company: z.string().trim().max(100).optional(),
  role: z.string().trim().max(100).optional(),
  round: z.string().trim().max(50).optional(),
  interviewedAt: z.string().trim().max(20).optional(),
  questions: z.array(z.string().max(300)).max(50).optional(),
  notes: z.string().max(5000).optional(),
  result: z.enum(['pending', 'pass', 'fail']).optional(),
});

/** GET /api/interviews */
interviewsRouter.get('/interviews', (_req, res) => {
  res.json({ ok: true, data: listInterviewNotes(getDb()) });
});

/** GET /api/interviews/practice-list —— 未通过面试的问题汇总（八股清单）。 */
interviewsRouter.get('/interviews/practice-list', (_req, res) => {
  res.json({ ok: true, data: buildPracticeList(getDb()) });
});

/** POST /api/interviews */
interviewsRouter.post('/interviews', (req, res) => {
  const parsed = noteSchema.safeParse(req.body);
  if (!parsed.success) throw badRequest('面试记录不合法', parsed.error.issues);

  res.status(201).json({ ok: true, data: createInterviewNote(getDb(), parsed.data) });
});

/** PATCH /api/interviews/:id */
interviewsRouter.patch('/interviews/:id', (req, res) => {
  const id = Number(req.params.id);
  if (!Number.isInteger(id) || id <= 0) throw badRequest('id 不合法');

  const parsed = noteSchema.safeParse(req.body);
  if (!parsed.success) throw badRequest('面试记录不合法', parsed.error.issues);

  res.json({ ok: true, data: updateInterviewNote(getDb(), id, parsed.data) });
});

/** DELETE /api/interviews/:id */
interviewsRouter.delete('/interviews/:id', (req, res) => {
  const id = Number(req.params.id);
  if (!Number.isInteger(id) || id <= 0) throw badRequest('id 不合法');

  if (!deleteInterviewNote(getDb(), id)) throw notFound(`面试记录 ${id} 不存在`);
  res.json({ ok: true, data: { deleted: true } });
});
