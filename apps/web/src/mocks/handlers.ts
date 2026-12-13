/**
 * MSW handlers：前端脱离后端也能开发。
 *
 * 约定：mock 的响应必须和真实接口同构（同一个 `ApiOk` 信封、同样字段），
 * 否则等后端接上时会集中爆类型错误——那就失去 mock 的意义了。
 */

import { http, HttpResponse } from 'msw';
import type { ApiOk, JobListItem, PageResult } from '@gap/shared';

const MOCK_JOBS: JobListItem[] = [
  {
    id: 1,
    source: 'boss',
    encryptJobId: 'mock-001',
    title: '前端开发工程师(J10298)',
    company: '乐播科技',
    city: '深圳',
    area: '南山区',
    salaryText: '10-15K',
    salaryMin: 10,
    salaryMax: 15,
    salaryMonths: 12,
    experience: '1-3年',
    degree: '本科',
    skills: ['HTML5', 'Vue', 'CSS', 'React', 'Node.js'],
    outsourcing: 'auto',
    tags: ['AI'],
    tagEvidence: [
      {
        tag: 'AI',
        keyword: 'AI',
        field: 'jd',
        snippet: '…使用 AI 辅助开发…',
      },
    ],
    jdText: '岗位职责：负责 H5、小程序、Electron 等多端功能开发；使用 AI 辅助开发……',
    url: 'https://www.zhipin.com/job_detail/mock-001.html',
    industry: null,
    fetchedAt: '2026-11-20T21:56:00+08:00',
    matched: true,
    bestScore: 78.5,
  },
  {
    id: 2,
    source: 'boss',
    encryptJobId: 'mock-002',
    title: 'Vue 前端工程师',
    company: '泛睿企服',
    city: '深圳',
    area: '福田区',
    salaryText: '8-12K·13薪',
    salaryMin: 8,
    salaryMax: 12,
    salaryMonths: 13,
    experience: '1-3年',
    degree: '本科',
    skills: ['Vue3', 'Vite', 'Pinia', 'TypeScript'],
    outsourcing: 'auto',
    tags: ['中后台'],
    tagEvidence: [
      {
        tag: '中后台',
        keyword: '中后台',
        field: 'jd',
        snippet: '负责中后台系统开发…',
      },
    ],
    jdText: '负责中后台系统开发，要求熟悉 Vue3 生态与工程化。',
    url: 'https://www.zhipin.com/job_detail/mock-002.html',
    industry: null,
    fetchedAt: '2026-11-20T21:57:00+08:00',
    matched: false,
    bestScore: null,
  },
  {
    id: 3,
    source: 'boss',
    encryptJobId: 'mock-003',
    title: 'Node.js 全栈工程师',
    company: '某跨境电商',
    city: '深圳',
    area: '龙岗区',
    salaryText: '15-25K',
    salaryMin: 15,
    salaryMax: 25,
    salaryMonths: 12,
    experience: '3-5年',
    degree: '本科',
    skills: ['Node.js', 'Express', 'MySQL', 'Redis'],
    outsourcing: 'auto',
    tags: ['电商'],
    tagEvidence: [
      {
        tag: '电商',
        keyword: '电商',
        field: 'jd',
        snippet: '负责跨境电商订单与结算服务…',
      },
    ],
    jdText: '负责跨境电商订单与结算服务，要求熟悉 Node.js、MySQL 索引优化与 Redis 缓存。',
    url: 'https://www.zhipin.com/job_detail/mock-003.html',
    industry: null,
    fetchedAt: '2026-11-20T21:58:00+08:00',
    matched: false,
    bestScore: null,
  },
];

export const handlers = [
  http.get('/api/health', () =>
    HttpResponse.json<ApiOk<{ status: string; sqlite: string; uptimeSec: number; time: string }>>({
      ok: true,
      data: {
        status: 'ok (mock)',
        sqlite: '3.x',
        uptimeSec: 0,
        time: new Date().toISOString(),
      },
    }),
  ),

  http.get('/api/jobs', ({ request }) => {
    const url = new URL(request.url);
    const keyword = (url.searchParams.get('q') ?? '').trim().toLowerCase();
    const page = Number(url.searchParams.get('page') ?? '1');
    const pageSize = Number(url.searchParams.get('pageSize') ?? '20');

    const filtered = keyword
      ? MOCK_JOBS.filter(
          (job) =>
            job.title.toLowerCase().includes(keyword) ||
            job.company.toLowerCase().includes(keyword),
        )
      : MOCK_JOBS;

    const start = (page - 1) * pageSize;
    const data: PageResult<JobListItem> = {
      items: filtered.slice(start, start + pageSize),
      total: filtered.length,
      page,
      pageSize,
    };

    return HttpResponse.json<ApiOk<PageResult<JobListItem>>>({ ok: true, data });
  }),
];
