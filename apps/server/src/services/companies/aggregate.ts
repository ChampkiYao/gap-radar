/**
 * 公司聚合 + 岗位真实性。
 *
 * 真实性是确定性规则，不调模型：
 * - 外包/人力公司、岗位重复发布、长期不更新、JD 过短、批量挂岗，都降低可信度；
 * - 目的是「提醒你别浪费时间」，不是给公司下判决。
 */

import type {
  AuthenticityFlag,
  CompanyDetail,
  CompanySummary,
  JobAuthenticity,
} from '@gap/shared';
import type { Db } from '../../db/client';

const AGENCY_PATTERN = /(外包|人力|劳务|派遣|猎头|人力资源|服务外包|信息技术服务)/;
const HIGH_VOLUME = 15;
const STALE_DAYS = 30;

interface JobRow {
  id: number;
  company: string;
  title: string;
  salary_text: string;
  salary_min: number | null;
  salary_max: number | null;
  jd_text: string;
  skills_json: string;
  fetched_at: string;
  archived_at: string;
}

function parseSkills(raw: string): string[] {
  try {
    const parsed: unknown = JSON.parse(raw);
    return Array.isArray(parsed) ? parsed.filter((item): item is string => typeof item === 'string') : [];
  } catch {
    return [];
  }
}

function daysSince(iso: string): number {
  const time = new Date(iso).getTime();
  if (!Number.isFinite(time)) return 0;
  return Math.floor((Date.now() - time) / 86_400_000);
}

function normalizeTitle(title: string): string {
  return title.replace(/\s+/g, '').toLowerCase();
}

/** 单个岗位的真实性评估（依赖同公司岗位分布）。 */
function assess(
  job: JobRow,
  duplicates: number,
  companyJobCount: number,
  companyAgency: boolean,
): JobAuthenticity {
  const flags: AuthenticityFlag[] = [];
  let score = 100;

  if (companyAgency) {
    flags.push({ code: 'agency', label: '外包/人力公司' });
    score -= 40;
  }

  if (duplicates > 1) {
    flags.push({ code: 'duplicate', label: `同岗位重复发布 ${duplicates} 次` });
    score -= 20;
  }

  if (job.salary_min === null) {
    flags.push({ code: 'no_salary', label: '未标薪资' });
    score -= 10;
  }

  if (job.jd_text.trim().length < 80) {
    flags.push({ code: 'short_jd', label: 'JD 过短' });
    score -= 15;
  }

  if (companyJobCount >= HIGH_VOLUME) {
    flags.push({ code: 'high_volume', label: `该公司在招 ${companyJobCount} 个岗位` });
    score -= 10;
  }

  const age = daysSince(job.fetched_at);
  if (age >= STALE_DAYS) {
    flags.push({ code: 'stale', label: `${age} 天未更新` });
    score -= 10;
  }

  return { jobId: job.id, score: Math.max(0, Math.min(100, score)), flags };
}

interface CompanyRow {
  company: string;
  job_count: number;
  salary_min: number | null;
  salary_max: number | null;
  last_fetched_at: string;
  skills_json: string;
}

function summarize(row: CompanyRow, topSkills: string[]): CompanySummary {
  return {
    name: row.company,
    jobCount: row.job_count,
    salaryMin: row.salary_min,
    salaryMax: row.salary_max,
    lastFetchedAt: row.last_fetched_at,
    agency: AGENCY_PATTERN.test(row.company),
    highVolume: row.job_count >= HIGH_VOLUME,
    topSkills,
  };
}

/** 公司列表（按在招岗位数倒序）。 */
export function listCompanies(db: Db, q = ''): CompanySummary[] {
  const rows = db
    .prepare(
      `select company,
              count(*) as job_count,
              min(salary_min) as salary_min,
              max(salary_max) as salary_max,
              max(fetched_at) as last_fetched_at,
              '' as skills_json
       from jobs
       where archived_at = '' and company <> '' ${q ? 'and company like @q' : ''}
       group by company
       order by job_count desc, last_fetched_at desc
       limit 200`,
    )
    .all(q ? { q: `%${q}%` } : {}) as unknown as CompanyRow[];

  return rows.map((row) => summarize(row, topSkillsOf(db, row.company)));
}

/** 技能 Top：单独查一次，避免 group_concat 里嵌套 JSON。 */
function topSkillsOf(db: Db, company: string): string[] {
  const rows = db
    .prepare("select skills_json from jobs where archived_at = '' and company = ?")
    .all(company) as unknown as Array<{ skills_json: string }>;

  const counter = new Map<string, number>();
  for (const row of rows) {
    for (const skill of parseSkills(row.skills_json)) {
      counter.set(skill, (counter.get(skill) ?? 0) + 1);
    }
  }

  return [...counter.entries()]
    .sort((a, b) => b[1] - a[1])
    .slice(0, 6)
    .map(([skill]) => skill);
}

/** 公司详情：岗位列表 + 每个岗位的真实性。 */
export function getCompanyDetail(db: Db, name: string): CompanyDetail | null {
  const jobs = db
    .prepare(
      `select id, company, title, salary_text, salary_min, salary_max, jd_text, skills_json, fetched_at, archived_at
       from jobs
       where company = ? and archived_at = ''
       order by fetched_at desc`,
    )
    .all(name) as unknown as JobRow[];

  if (jobs.length === 0) return null;

  const dupCounter = new Map<string, number>();
  for (const job of jobs) {
    const key = normalizeTitle(job.title);
    dupCounter.set(key, (dupCounter.get(key) ?? 0) + 1);
  }

  const agency = AGENCY_PATTERN.test(name);

  const summary: CompanySummary = {
    name,
    jobCount: jobs.length,
    salaryMin: Math.min(...jobs.map((job) => job.salary_min ?? Number.POSITIVE_INFINITY)),
    salaryMax: Math.max(...jobs.map((job) => job.salary_max ?? 0)),
    lastFetchedAt: jobs[0]?.fetched_at ?? '',
    agency,
    highVolume: jobs.length >= HIGH_VOLUME,
    topSkills: topSkillsOf(db, name),
  };

  if (!Number.isFinite(summary.salaryMin)) summary.salaryMin = null;
  if (summary.salaryMax === 0) summary.salaryMax = null;

  return {
    summary,
    jobs: jobs.map((job) => ({
      id: job.id,
      title: job.title,
      salaryText: job.salary_text,
      fetchedAt: job.fetched_at,
      archived: job.archived_at !== '',
      authenticity: assess(
        job,
        dupCounter.get(normalizeTitle(job.title)) ?? 1,
        jobs.length,
        agency,
      ),
    })),
  };
}

/** 单岗位真实性（供岗位详情调用）。 */
export function getJobAuthenticity(db: Db, jobId: number): JobAuthenticity | null {
  const job = db
    .prepare(
      `select id, company, title, salary_text, salary_min, salary_max, jd_text, skills_json, fetched_at, archived_at
       from jobs where id = ?`,
    )
    .get(jobId) as unknown as JobRow | undefined;

  if (!job) return null;

  const count = db
    .prepare("select count(*) as total from jobs where company = ? and archived_at = ''")
    .get(job.company) as { total: number } | undefined;

  const dup = db
    .prepare("select count(*) as total from jobs where company = ? and archived_at = '' and title = ?")
    .get(job.company, job.title) as { total: number } | undefined;

  return assess(
    job,
    dup?.total ?? 1,
    count?.total ?? 1,
    AGENCY_PATTERN.test(job.company),
  );
}
