/** 结构化档案接口。 */

import { Router } from 'express';
import { getDb } from '../db/client';
import { generateProfile, latestProfile } from '../services/profile/analyze';

export const profileRouter: Router = Router();

profileRouter.get('/profile', (_req, res) => {
  res.json({ ok: true, data: latestProfile(getDb()) });
});

profileRouter.post('/profile/analyze', async (_req, res) => {
  res.status(201).json({ ok: true, data: await generateProfile(getDb()) });
});
