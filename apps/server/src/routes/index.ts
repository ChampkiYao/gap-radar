/**
 * `/api` 路由总装。
 *
 * 每个业务域一个 Router（jobs / resumes / analyses / gap / crawl / stats），
 * 这里只负责挂载与统一前缀，方便后面按模块追加。
 */

import { Router } from 'express';
import { analysesRouter } from './analyses';
import { crawlRouter } from './crawl';
import { gapRouter } from './gap';
import { healthRouter } from './health';
import { jobsRouter } from './jobs';
import { resumesRouter } from './resumes';
import { settingsRouter } from './settings';

export const apiRouter: Router = Router();

apiRouter.use(healthRouter);
apiRouter.use(settingsRouter);
apiRouter.use(resumesRouter);
apiRouter.use(jobsRouter);
apiRouter.use(analysesRouter);
apiRouter.use(gapRouter);
apiRouter.use(crawlRouter);
