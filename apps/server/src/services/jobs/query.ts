/**
 * 岗位查询：列表（筛选+分页+排序）、详情、筛选项。
 *
 * SQL 拼接用「条件数组 + 命名参数」，不把用户输入直接拼进字符串；
 * `onlyUnmatched` 依赖 `matches` 表的 `max(score)` 子查询。
 */

import type { Job, JobBusinessTag, JobFilters, JobListItem, JobQuery, PageResult } from '@gap/shared';
import { BUSINESS_TAG_KEYWORDS, jobQuerySchema } from '@gap/shared';
import type { Db } from '../../db/client';
import { blacklistSql } from '../blacklist/store';
import { mapJobRow } from './mapper';
import type { JobRow } from './mapper';

/** 列表行 = 岗位行 + 历史最高分。 */
type JobListRow = JobRow & { best_score: number | null };

interface WhereParts {
  clause: string;
  params: Record<string, unknown>;
}

/** 把筛选条件翻译成 WHERE 片段（命名参数防注入）。 */
function buildWhere(query: JobQuery): WhereParts {
  // 归档岗位默认不参与列表、筛选与匹配；archived=true 时反过来只看回收站
  const conditions: string[] = [
    query.archived ? "j.archived_at <> ''" : "j.archived_at = ''",
    ...(query.archived ? [] : [blacklistSql()]),
  ];
  const params: Record<string, unknown> = {};

  if (query.q) {
    conditions.push('(j.title like @keyword or j.company like @keyword)');
    params['keyword'] = `%${query.q}%`;
  }
  if (query.city) {
    conditions.push('j.city = @city');
    params['city'] = query.city;
  }
  if (query.exp) {
    conditions.push('j.experience = @exp');
    params['exp'] = query.exp;
  }
  if (query.source) {
    conditions.push('j.source = @source');
    params['source'] = query.source;
  }
  if (query.applyInProgress) {
    conditions.push(
      `exists (
         select 1 from applications a
         where a.job_id = j.id and a.status in ('todo','applied','read','interview','offer')
       )`,
    );
  }
  if (query.minScore !== undefined) {
    conditions.push(
      '(select max(m.score) from matches m where m.job_id = j.id) >= @minScore',
    );
    params['minScore'] = query.minScore;
  }

  if (query.freshDays) {
    conditions.push("j.fetched_at >= datetime('now', @fresh)");
    params['fresh'] = `-${query.freshDays} days`;
  }

  const selectedAreas = query.areas ?? [];
  if (selectedAreas.length > 0) {
    const placeholders = selectedAreas.map((_area, index) => `@area${index}`);
    conditions.push(`j.area in (${placeholders.join(', ')})`);
    selectedAreas.forEach((area, index) => {
      params[`area${index}`] = area;
    });
  }

  const selectedTags = query.tags ?? [];
  /** 外包标签单独处理：人工标记优先于关键词。 */
  const wantsOutsourcing = selectedTags.includes('外包');

  if (selectedTags.length > 0) {
    const groups: string[] = [];

    selectedTags.forEach((tag, tagIndex) => {
      if (tag === '外包') return;

      const keywords = BUSINESS_TAG_KEYWORDS[tag as JobBusinessTag];
      if (!keywords) return;

      const clauses = keywords.map(
        (_keyword, index) =>
          `(j.title like @tag${tagIndex}_${index} or j.jd_text like @tag${tagIndex}_${index})`,
      );
      groups.push(`(${clauses.join(' or ')})`);
      keywords.forEach((keyword, index) => {
        params[`tag${tagIndex}_${index}`] = `%${keyword}%`;
      });
    });

    if (groups.length > 0) conditions.push(`(${groups.join(' or ')})`);
  }

  if (wantsOutsourcing) {
    conditions.push(`(${OUTSOURCING_EXPR}) = 1`);
    Object.assign(params, OUTSOURCING_PARAMS);
  }

  // 「排除外包」：人工标记 (0) 或启发式判定为外包的都不要
  if (query.excludeOutsourcing) {
    conditions.push(`(${OUTSOURCING_EXPR}) = 0`);
    Object.assign(params, OUTSOURCING_PARAMS);
  }
  if (query.salaryMin !== undefined) {
    // 岗位上限 >= 期望下限，才算「够得着」
    conditions.push('j.salary_max is not null and j.salary_max >= @salaryMin');
    params['salaryMin'] = query.salaryMin;
  }
  if (query.salaryMax !== undefined) {
    conditions.push('j.salary_min is not null and j.salary_min <= @salaryMax');
    params['salaryMax'] = query.salaryMax;
  }
  if (query.onlyUnmatched) {
    conditions.push('bm.best_score is null');
  }

  return {
    clause: conditions.length > 0 ? `where ${conditions.join(' and ')}` : '',
    params,
  };
}

/** 排序白名单：字符串永远不直接进 SQL。 */
const ORDER_BY: Record<JobQuery['sort'], string> = {
  salary_desc: 'order by (j.salary_max is null) asc, j.salary_max desc, j.salary_min desc, j.id desc',
  fetched_desc: 'order by j.fetched_at desc, j.id desc',
  score_desc: 'order by (bm.best_score is null) asc, bm.best_score desc, j.fetched_at desc',
};

/** 每个岗位取历史最高分，供「已匹配」标记与按分数排序。 */
const BEST_SCORE_JOIN = `
  left join (
    select job_id, max(score) as best_score from matches group by job_id
  ) bm on bm.job_id = j.id
`;

/** 公司外包标记：人工标记优先，没标记才走关键词启发式。 */
const OUTSOURCING_JOIN = 'left join outsourcing_flags f on f.company = j.company';

const OUTSOURCING_KEYWORDS = BUSINESS_TAG_KEYWORDS['外包'];

const OUTSOURCING_PARAMS: Record<string, string> = Object.fromEntries(
  OUTSOURCING_KEYWORDS.map((keyword, index) => [`out${index}`, `%${keyword}%`]),
);

/** 外包判定：f.is_outsourcing（0/1）优先，null 时回退到关键词匹配。 */
const OUTSOURCING_EXPR = `coalesce(f.is_outsourcing, case when (${OUTSOURCING_KEYWORDS.map(
  (_keyword, index) =>
    `j.title like @out${index} or j.jd_text like @out${index} or j.skills_json like @out${index}`,
).join(' or ')}) then 1 else 0 end)`;

/** 分页查询岗位列表。 */
export function listJobs(db: Db, query: JobQuery): PageResult<JobListItem> {
  const where = buildWhere(query);

  const totalRow = db
    .prepare(
      `select count(*) as total from jobs j ${BEST_SCORE_JOIN} ${OUTSOURCING_JOIN} ${where.clause}`,
    )
    .get(where.params) as { total: number } | undefined;

  const offset = (query.page - 1) * query.pageSize;
  const rows = db
    .prepare(
      `select j.*, bm.best_score, f.is_outsourcing as outsourcing_flag
       from jobs j
       ${BEST_SCORE_JOIN}
       ${OUTSOURCING_JOIN}
       ${where.clause}
       ${ORDER_BY[query.sort]}
       limit @limit offset @offset`,
    )
    .all({ ...where.params, limit: query.pageSize, offset }) as unknown as JobListRow[];

  const items = rows.map<JobListItem>((row) => ({
    ...mapJobRow(row),
    matched: row.best_score !== null,
    bestScore: row.best_score,
  }));

  return { items, total: totalRow?.total ?? 0, page: query.page, pageSize: query.pageSize };
}

/** 单条详情（含 JD 全文）。 */
export function getJob(db: Db, id: number): Job | null {
  const row = db
    .prepare(
      `select j.*, f.is_outsourcing as outsourcing_flag
       from jobs j ${OUTSOURCING_JOIN}
       where j.id = ?`,
    )
    .get(id) as unknown as JobRow | undefined;
  return row ? mapJobRow(row) : null;
}

/** 筛选项：前端下拉框与薪资滑条的取值范围（类型见 @gap/shared）。 */
export function getJobFilters(db: Db): JobFilters {
  const pick = (sql: string): string[] =>
    (db.prepare(sql).all() as unknown as Array<{ value: string }>).map((row) => row.value);

  const cities = pick(
    "select distinct city as value from jobs where city <> '' and archived_at = '' order by city",
  );
  const experiences = pick(
    "select distinct experience as value from jobs where experience <> '' and archived_at = '' order by experience",
  );
  const areas = pick(
    `select area as value from jobs where area <> '' and archived_at = ''
     group by area order by count(*) desc limit 30`,
  );
  const degrees = pick(
    "select distinct degree as value from jobs where degree <> '' and archived_at = '' order by degree",
  );

  const range = db
    .prepare(
      "select min(salary_min) as min, max(salary_max) as max, count(*) as total from jobs where archived_at = ''",
    )
    .get() as { min: number | null; max: number | null; total: number } | undefined;

  // 技能频次：283 条岗位的 JSON 展开，内存里数一遍就够；数据量再大才需要建关联表。
  const skillRows = db
    .prepare("select skills_json from jobs where archived_at = ''")
    .all() as unknown as Array<{
    skills_json: string;
  }>;
  const counter = new Map<string, number>();
  for (const row of skillRows) {
    const skills = parseSkillsQuietly(row.skills_json);
    for (const skill of skills) {
      counter.set(skill, (counter.get(skill) ?? 0) + 1);
    }
  }
  const topSkills = [...counter.entries()]
    .map(([skill, count]) => ({ skill, count }))
    .sort((a, b) => b.count - a.count)
    .slice(0, 20);

  return {
    cities,
    areas,
    experiences,
    degrees,
    salaryRange: { min: range?.min ?? null, max: range?.max ?? null },
    topSkills,
    total: range?.total ?? 0,
  };
}

/** 这里不依赖 mapper，避免循环引用；坏 JSON 按空数组。 */
function parseSkillsQuietly(raw: string): string[] {
  try {
    const parsed: unknown = JSON.parse(raw);
    return Array.isArray(parsed) ? parsed.filter((v): v is string => typeof v === 'string') : [];
  } catch {
    return [];
  }
}

/**
 * 只取 id：创建匹配批次时，把「此刻的筛选结果」固化成岗位清单。
 *
 * 为什么要固化：跑到一半你再改筛选，不应影响这一批的成员，
 * 否则进度条分母会变，结果也说不清是按什么条件跑的。
 */
export function selectJobIds(db: Db, filter: Partial<JobQuery>, onlyUnmatched: boolean): number[] {
  const base = jobQuerySchema.parse({});
  const merged: JobQuery = { ...base, onlyUnmatched };

  if (filter.q !== undefined) merged.q = filter.q;
  if (filter.city !== undefined) merged.city = filter.city;
  if (filter.exp !== undefined) merged.exp = filter.exp;
  if (filter.salaryMin !== undefined) merged.salaryMin = filter.salaryMin;
  if (filter.salaryMax !== undefined) merged.salaryMax = filter.salaryMax;

  const where = buildWhere(merged);
  const rows = db
    .prepare(`select j.id from jobs j ${BEST_SCORE_JOIN} ${where.clause} order by j.id`)
    .all(where.params) as unknown as Array<{ id: number }>;

  return rows.map((row) => row.id);
}
