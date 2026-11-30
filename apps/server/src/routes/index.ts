/**
 * `/api` 路由总装。
 *
 * 每个业务域一个 Router（jobs / resumes / analyses / gap / crawl / stats），
 * 这里只负责挂载与统一前缀，方便后面按模块追加。
 */

import { Router } from 'express';
import { analysesRouter } from './analyses';
import { applicationsRouter } from './applications';
import { blacklistRouter } from './blacklist';
import { careerRouter } from './career';
import { companiesRouter } from './companies';
import { crawlRouter } from './crawl';
import { gapRouter } from './gap';
import { healthRouter } from './health';
import { chatRouter } from './chat';
import { starRouter } from './star';
import { materialsRouter } from './materials';
import { profileRouter } from './profile';
import { interviewsRouter } from './interviews';
import { jobsRouter } from './jobs';
import { overviewRouter } from './overview';
import { resumesRouter } from './resumes';
import { salaryRouter } from './salary';
import { settingsRouter } from './settings';
import { statsRouter } from './stats';
import { targetsRouter } from './targets';

export const apiRouter: Router = Router();

apiRouter.use(healthRouter);
apiRouter.use(overviewRouter);
apiRouter.use(settingsRouter);
apiRouter.use(blacklistRouter);
apiRouter.use(resumesRouter);
apiRouter.use(jobsRouter);
apiRouter.use(companiesRouter);
apiRouter.use(careerRouter);
apiRouter.use(salaryRouter);
apiRouter.use(interviewsRouter);
apiRouter.use(chatRouter);
apiRouter.use(starRouter);
apiRouter.use(materialsRouter);
apiRouter.use(profileRouter);
apiRouter.use(targetsRouter);
apiRouter.use(applicationsRouter);
apiRouter.use(analysesRouter);
apiRouter.use(gapRouter);
apiRouter.use(crawlRouter);
apiRouter.use(statsRouter);
