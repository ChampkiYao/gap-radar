/** 结构化档案接口。 */

import { Router } from 'express';
import { applyProfileSummary, generateProfile, latestProfile } from '../services/profile/analyze';
import { getDb } from '../db/client';

export const profileRouter: Router = Router();

profileRouter.get('/profile', (_req, res) => {
  res.json({ ok: true, data: latestProfile(getDb()) });
});

profileRouter.post('/profile/analyze', async (_req, res) => {
  res.status(201).json({ ok: true, data: await generateProfile(getDb()) });
});

profileRouter.post('/profile/apply-summary', (_req, res) => {
  res.json({ ok: true, data: applyProfileSummary(getDb()) });
});
