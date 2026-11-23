/**
 * 从 jobpilot 导出的 JSON 导入岗位。
 *
 * 三条原则：
 * 1. 坏行不中断整批：逐行 zod 校验，失败记进 `invalid` 并继续。
 * 2. 幂等：`(source, encrypt_job_id)` 唯一键 + UPSERT，重复导入只更新内容。
 * 3. 导入与解析分离：原始 `salary_desc` 先落库，解析值另存；解析器以后升级可重算。
 */

import type { Db } from '../../db/client';
import type { ImportSummary } from '@gap/shared';
import { jobpilotRowSchema } from '@gap/shared';
import { parseSalary } from './salary';

/** 单行的插入/更新语句（语句对象复用，循环里不再编译）。 */
function prepareStatements(db: Db) {
  const findExisting = db.prepare(
    'select id from jobs where source = ? and encrypt_job_id = ?',
  );

  const upsert = db.prepare(`
    insert into jobs (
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
      fetched_at = excluded.fetched_at
  `);

  return { findExisting, upsert };
}

/**
 * 批量导入。
 *
 * 整个循环包在一个事务里：1000 行大约 20ms；中途抛错会整体回滚，
 * 但「校验失败」不算错误，只记 invalid。
 */
export function importJobpilotRows(db: Db, items: unknown[]): ImportSummary {
  const statements = prepareStatements(db);

  const summary: ImportSummary = {
    received: items.length,
    inserted: 0,
    updated: 0,
    skipped: 0,
    invalid: [],
  };

  const run = db.transaction((rows: unknown[]) => {
    rows.forEach((raw, index) => {
      const parsed = jobpilotRowSchema.safeParse(raw);
      if (!parsed.success) {
        const first = parsed.error.issues[0];
        summary.invalid.push({
          index,
          reason: first ? `${first.path.join('.') || '(root)'}: ${first.message}` : '未知格式',
        });
        return;
      }

      const row = parsed.data;
      if (row.site !== 'boss') {
        // 目前只支持 BOSS；其他站点先跳过，等适配器就位再放开。
        summary.skipped += 1;
        return;
      }

      const salary = parseSalary(row.salary_desc);
      const skills = safeSkills(row.skills);

      const existed = statements.findExisting.get(row.site, row.encrypt_job_id) !== undefined;

      statements.upsert.run({
        source: row.site,
        encryptJobId: row.encrypt_job_id,
        title: row.job_name,
        company: row.brand_name,
        city: row.city_name,
        area: row.area_district,
        salaryText: row.salary_desc,
        salaryMin: salary.min,
        salaryMax: salary.max,
        salaryMonths: salary.months,
        experience: row.job_experience,
        degree: row.job_degree,
        skillsJson: JSON.stringify(skills),
        jdText: row.job_desc,
        url: `https://www.zhipin.com/job_detail/${row.encrypt_job_id}.html`,
        fetchedAt: normalizeTimestamp(row.fetched_at),
      });

      if (existed) summary.updated += 1;
      else summary.inserted += 1;
    });
  });

  run(items);
  return summary;
}

/** jobpilot 的 `skills` 列是 JSON 字符串；解析失败按空数组处理。 */
function safeSkills(raw: string): string[] {
  try {
    const parsed: unknown = JSON.parse(raw);
    if (Array.isArray(parsed)) {
      return parsed.filter((item): item is string => typeof item === 'string');
    }
    return [];
  } catch {
    return [];
  }
}

/**
 * 时间统一成 ISO8601（带 +08:00）。
 *
 * jobpilot 存的是 `2026-11-20 21:56:00`（本地时间），直接当 UTC 展示会差 8 小时；
 * 这里补上时区偏移，前端 `new Date()` 就能正确格式化。
 */
export function normalizeTimestamp(raw: string): string {
  const trimmed = raw.trim();
  if (/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}/.test(trimmed)) {
    return trimmed;
  }
  const match = /^(\d{4}-\d{2}-\d{2})[ T](\d{2}:\d{2}:\d{2})$/.exec(trimmed);
  if (match && match[1] && match[2]) {
    return `${match[1]}T${match[2]}+08:00`;
  }
  return trimmed;
}
