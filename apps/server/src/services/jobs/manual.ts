/**
 * 手动粘贴 JD：规则预填 + 落库（来源标 `manual`）。
 *
 * 为什么不直接上 LLM：粘贴是高频轻操作，等待 2 秒、花 token 不值；
 * 规则能把岗位名/公司/薪资/经验/学历/技能抽个八九不离十，剩下的用户改两下就好。
 */

import { randomUUID } from 'node:crypto';
import type { Job, JobSource, ManualDraft, ManualJobInput } from '@gap/shared';
import type { Db } from '../../db/client';
import { canonicalizeSkill } from '../gap/skill-canonical';
import { getJob } from './query';
import { parseSalary } from './salary';

/** 常见城市（按长度倒序匹配，避免「上海」被「海」之类的短词误伤）。 */
const CITIES = [
  '深圳', '广州', '上海', '北京', '杭州', '成都', '武汉', '南京', '西安', '苏州',
  '长沙', '厦门', '重庆', '天津', '合肥', '郑州', '青岛', '东莞', '佛山', '珠海',
];

/** 学历关键词。 */
const DEGREES = ['大专', '本科', '硕士', '博士'];

/** 抽取技能时要跳过的英文停用词，避免把 and/the/with 当技能。 */
const STOP_WORDS = new Set([
  'and', 'the', 'with', 'for', 'from', 'you', 'your', 'our', 'are', 'will', 'can',
  'team', 'work', 'years', 'year', 'job', 'role', 'plus', 'etc', 'api', 'sdk',
]);

/** 从一段文本里抽字段（纯函数，可单测）。 */
export function parseManualJd(text: string): ManualDraft {
  const lines = text
    .split(/\r?\n/)
    .map((line) => line.trim())
    .filter((line) => line.length > 0);

  return {
    title: extractTitle(lines),
    company: extractCompany(text),
    city: CITIES.find((city) => text.includes(city)) ?? '',
    salaryText: extractSalary(text),
    experience: extractExperience(text),
    degree: DEGREES.find((degree) => text.includes(degree)) ?? '',
    skills: extractSkills(text),
  };
}

/** 第一行当岗位名，去掉【】、序号、「岗位：」前缀等噪声。 */
function extractTitle(lines: string[]): string {
  const first = lines[0] ?? '';
  return first
    .replace(/^【[^】]*】\s*/, '')
    .replace(/^(岗位|职位|招聘)[:：]\s*/, '')
    .replace(/[|｜].*$/, '')
    .trim()
    .slice(0, 120);
}

/** 公司名：优先「公司：XX」，其次含「有限公司/集团/科技」等字样的短行。 */
function extractCompany(text: string): string {
  const explicit = /(?:公司|企业)[:：]\s*([^\n]{2,40})/.exec(text);
  if (explicit?.[1]) return explicit[1].trim();

  const candidates = text
    .split(/\r?\n/)
    .map((line) => line.trim())
    .filter((line) => line.length >= 4 && line.length <= 40)
    .filter((line) => /(有限公司|集团|科技|网络|信息|文化|传媒|智能|数据)/.test(line))
    .filter((line) => !/职责|要求|描述|福利|岗位/.test(line));

  return (
    candidates[0]
      ?.replace(/^【[^】]*】\s*/, '')
      .replace(/^\[.*?\]\s*/, '')
      .trim() ?? ''
  );
}

/** 薪资原文：抓第一个 `10-15K` / `10-15K·13薪`。 */
function extractSalary(text: string): string {
  const match = /(\d+(?:\.\d+)?)\s*[-~－—]\s*(\d+(?:\.\d+)?)\s*[Kk千](?:\s*[·•]\s*\d+\s*薪)?/.exec(
    text,
  );
  return match?.[0]?.replace(/\s+/g, '') ?? '';
}

/** 经验要求。 */
function extractExperience(text: string): string {
  const match = /(应届毕业生|应届|在校生|经验不限|\d+\s*[-~至]\s*\d+\s*年|\d+\s*年以上)/.exec(text);
  return match?.[0]?.replace(/\s+/g, '') ?? '';
}

/**
 * 技能抽取：英文 token + 内置表里的中文技能词，统一归一化后去重。
 *
 * 只收「看起来像技能」的：英文 2-20 字符、中文命中词表。
 */
function extractSkills(text: string): string[] {
  const found = new Map<string, string>();

  const latin = text.match(/[A-Za-z][A-Za-z0-9.+#_/-]{1,20}/g) ?? [];
  for (const raw of latin) {
    const token = raw.replace(/[.,;:]+$/, '');
    if (token.length < 2) continue;
    if (STOP_WORDS.has(token.toLowerCase())) continue;

    const canonical = canonicalizeSkill(token);
    if (canonical) found.set(canonical.display.toLowerCase(), canonical.display);
  }

  for (const rule of [
    '微信小程序', '小程序', '性能优化', '单元测试', '组件库', '数据可视化',
    '微服务', '分布式', '高并发', '设计模式',
  ]) {
    if (text.includes(rule)) {
      const canonical = canonicalizeSkill(rule);
      if (canonical) found.set(canonical.display.toLowerCase(), canonical.display);
    }
  }

  return [...found.values()].slice(0, 20);
}

/**
 * 从 BOSS 岗位链接里取 encrypt_job_id：`/job_detail/<id>.html`。
 *
 * 拿到 id 就能跟采集来的岗位对上（source=boss + 唯一键），
 * 不会因为「先手动导入、后采集到」出现两条。
 */
export function extractBossJobIdFromUrl(url: string): string | null {
  return /\/job_detail\/([A-Za-z0-9~_-]+)\.html/.exec(url)?.[1] ?? null;
}

/** 非 BOSS 来源：同「岗位 + 公司 + JD」复用原来的 encrypt_job_id，避免重复入库。 */
function manualEncryptId(db: Db, input: ManualJobInput): string {
  const existing = db
    .prepare(
      "select encrypt_job_id from jobs where source = 'manual' and title = ? and company = ? and jd_text = ? limit 1",
    )
    .get(input.title, input.company, input.jdText) as
    | { encrypt_job_id: string }
    | undefined;

  return existing?.encrypt_job_id ?? `manual-${randomUUID().replace(/-/g, '').slice(0, 12)}`;
}

/**
 * 落库。
 *
 * - 链接是 BOSS 岗位详情：按 `source=boss` 保存，同 id 的已采集岗位走 UPSERT 更新；
 * - 其他来源：同一个「岗位 + 公司 + JD 原文」再次粘贴时覆盖原记录，
 *   避免复制粘贴两遍出现两条。
 */
export function createManualJob(db: Db, input: ManualJobInput): Job {
  const salary = parseSalary(input.salaryText);
  const now = new Date().toISOString();

  const bossJobId = extractBossJobIdFromUrl(input.url);
  const source: JobSource = bossJobId ? 'boss' : 'manual';
  const encryptJobId = bossJobId ?? manualEncryptId(db, input);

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
    source,
    encryptJobId,
    title: input.title,
    company: input.company,
    city: input.city,
    area: input.area,
    salaryText: input.salaryText,
    salaryMin: salary.min,
    salaryMax: salary.max,
    salaryMonths: salary.months,
    experience: input.experience,
    degree: input.degree,
    skillsJson: JSON.stringify(input.skills),
    jdText: input.jdText,
    url: input.url,
    fetchedAt: now,
  });

  const saved = db
    .prepare('select id from jobs where source = ? and encrypt_job_id = ?')
    .get(source, encryptJobId) as { id: number } | undefined;

  const job = saved ? getJob(db, saved.id) : null;
  if (!job) throw new Error('手动岗位保存失败');
  return job;
}
