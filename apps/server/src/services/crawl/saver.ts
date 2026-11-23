/**
 * 采集落库：把 BOSS 的列表项 + JD 正文写进 `jobs`。
 *
 * 复用与导入相同的 UPSERT 语义：重复抓同一岗位只更新内容，不会产生重复行。
 */

import type { Db } from '../../db/client';
import { parseSalary } from '../jobs/salary';
import type { BossJobSummary } from './boss';

/** 写一条采集结果，返回是新增还是更新。 */
export function saveBossJob(
  db: Db,
  job: BossJobSummary,
  jdText: string,
): 'inserted' | 'updated' {
  const salary = parseSalary(job.salaryDesc);

  const existing = db
    .prepare('select id from jobs where source = ? and encrypt_job_id = ?')
    .get('boss', job.encryptJobId) as { id: number } | undefined;

  db.prepare(
    `insert into jobs (
       source, encrypt_job_id, title, company, city, area,
       salary_text, salary_min, salary_max, salary_months,
       experience, degree, skills_json, jd_text, url, fetched_at
     ) values (
       @source, @encryptJobId, @title, @company, @city, @area,
       @salaryText, @salaryMin, @salaryMax, @salaryMonths,
       @experience, @degree, @skillsJson, @jdText, @url, @fetchedAt
     )
     on conflict (source, encrypt_job_id) do update set
       title = excluded.title,
       company = excluded.company,
       city = excluded.city,
       area = excluded.area,
       salary_text = excluded.salary_text,
       salary_min = excluded.salary_min,
       salary_max = excluded.salary_max,
       salary_months = excluded.salary_months,
       experience = excluded.experience,
       degree = excluded.degree,
       skills_json = excluded.skills_json,
       jd_text = excluded.jd_text,
       url = excluded.url,
       fetched_at = excluded.fetched_at`,
  ).run({
    source: 'boss',
    encryptJobId: job.encryptJobId,
    title: job.title,
    company: job.company,
    city: job.city,
    area: job.area,
    salaryText: job.salaryDesc,
    salaryMin: salary.min,
    salaryMax: salary.max,
    salaryMonths: salary.months,
    experience: job.experience,
    degree: job.degree,
    skillsJson: JSON.stringify(job.skills),
    jdText,
    url: `https://www.zhipin.com/job_detail/${job.encryptJobId}.html`,
    fetchedAt: new Date().toISOString(),
  });

  return existing ? 'updated' : 'inserted';
}
