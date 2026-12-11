#!/usr/bin/env node
/**
 * 生成一套隔离的演示数据：假简历 + 14 个假岗位 + 一个已完成批次。
 *
 * 安全约定：
 * - 默认写 data/demo/app.db，**绝不**写真实库 data/app.db；
 * - 目标库已存在时拒绝覆盖，除非加 --force；
 * - 演示数据全是虚构公司/人名，不包含任何真实求职信息。
 *
 * 用法：
 *   pnpm demo:seed            # 首次生成
 *   pnpm demo:seed -- --force # 重建
 */

import Database from 'better-sqlite3';
import { existsSync, mkdirSync, readFileSync, rmSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const REAL_DB = resolve(join(ROOT, 'data/app.db'));

const args = process.argv.slice(2);
const force = args.includes('--force');
const dbFlag = args.indexOf('--db');
const target = resolve(dbFlag >= 0 && args[dbFlag + 1] ? args[dbFlag + 1] : join(ROOT, 'data/demo/app.db'));

if (target === REAL_DB) {
  console.error('[demo] 拒绝写入真实库 data/app.db');
  process.exit(1);
}
if (existsSync(target) && !force) {
  console.error(`[demo] ${target} 已存在；如需重建请加 --force`);
  process.exit(1);
}

mkdirSync(dirname(target), { recursive: true });
if (existsSync(target)) rmSync(target, { force: true });
for (const suffix of ['-wal', '-shm']) {
  if (existsSync(`${target}${suffix}`)) rmSync(`${target}${suffix}`, { force: true });
}

const db = new Database(target);
db.pragma('journal_mode = WAL');
db.exec(readFileSync(join(ROOT, 'apps/server/src/db/schema.sql'), 'utf8'));

const now = new Date('2026-12-01T10:00:00+08:00').toISOString();
const iso = (daysAgo) =>
  new Date(Date.now() - daysAgo * 24 * 60 * 60 * 1000).toISOString();

/** 虚构简历。 */
const resume = {
  id: 'rs_demo',
  name: '林小满',
  years: 3,
  degree: '本科',
  city: '深圳',
  skills: ['Vue3', 'Vite', 'Pinia', 'Element Plus', 'ECharts', 'HTML', 'CSS', 'JavaScript'],
  summary: `# 林小满

3 年前端经验，主做 B 端投放中台与海外运营后台。

•熟练：Vue3、Vite、Pinia、Element Plus、ECharts、HTML / CSS / JavaScript
•了解：TypeScript、Node.js
`,
};

/** 虚构岗位（url 里的 id 也是假的，点开会 404，属预期）。 */
const jobs = [
  ['j01', '前端开发工程师（广告投放中台）', '星轨互娱', '深圳', '南山区', '18-28K·14薪', 3, '本科', ['Vue3', 'TypeScript', 'ECharts'], ['TypeScript', '广告投放 API', 'Node.js']],
  ['j02', '高级前端工程师', '蓝鲸科技', '深圳', '福田区', '20-35K', 3, '本科', ['React', 'TypeScript', 'Webpack'], ['React', 'TypeScript', 'Webpack']],
  ['j03', '前端开发（海外官网）', '云栖网络', '深圳', '南山区', '15-22K', 1, '本科', ['Vue3', 'i18n', 'SEO'], ['SEO', 'Nuxt']],
  ['j04', '游戏发行前端工程师', '光年游戏', '深圳', '宝安区', '16-26K', 3, '本科', ['Vue3', 'WebGL'], ['TypeScript', 'WebGL']],
  ['j05', '数据可视化前端', '墨白数据', '深圳', '南山区', '14-20K', 1, '本科', ['ECharts', 'Vue3'], ['数据可视化进阶']],
  ['j06', '中后台前端工程师', '青柠电商', '深圳', '龙岗区', '15-24K', 3, '本科', ['Vue3', 'TypeScript'], ['TypeScript', '数据分析']],
  ['j07', 'AI 应用前端', '深蓝智能', '深圳', '南山区', '20-30K', 3, '本科', ['React', 'TypeScript', 'LLM'], ['React', 'TypeScript', 'Node.js']],
  ['j08', '广告投放前端', '拾光传媒', '深圳', '福田区', '13-18K', 1, '大专', ['Vue3', '数据分析'], ['广告投放 API', '数据分析']],
  ['j09', '前端工程师（小程序）', '极昼网络', '深圳', '南山区', '12-18K', 1, '本科', ['uni-app', '小程序'], ['小程序']],
  ['j10', 'Web 前端（React 方向）', '北岸科技', '深圳', '南山区', '18-26K', 3, '本科', ['React', 'TypeScript'], ['React', 'TypeScript']],
  ['j11', '前端开发工程师', '木星互娱', '深圳', '宝安区', '15-22K', 3, '本科', ['Vue3', 'Webpack'], ['Webpack']],
  ['j12', '海外官网前端', '白帆出海', '深圳', '南山区', '14-20K', 3, '本科', ['Vue3', 'i18n', 'Nuxt'], ['SEO', 'Nuxt']],
  ['j13', '投放平台前端', '星河广告', '深圳', '福田区', '17-25K', 3, '本科', ['Vue3', '巨量', '报表'], ['TypeScript', '广告投放 API', 'Webpack', 'SEO', 'Node.js']],
  ['j14', '前端开发（外包）', '橙意软件', '深圳', '龙华区', '10-14K', 1, '大专', ['Vue3'], ['TypeScript']],
];

/** 每个岗位的匹配结果：分数 + 子分 + 优点/缺点。 */
const scores = [82, 68, 76, 61, 79, 74, 58, 71, 66, 64, 72, 70, 78, 55];

const insertResume = db.prepare(`
  insert into resume (id, name, summary_md, skills_json, projects_json, years, degree, city, is_active, updated_at)
  values (@id, @name, @summary, @skills, '[]', @years, @degree, @city, 1, @updatedAt)
`);

const insertJob = db.prepare(`
  insert into jobs (
    source, encrypt_job_id, title, company, city, area,
    salary_text, salary_min, salary_max, salary_months,
    experience, degree, skills_json, jd_text, url, fetched_at
  ) values (
    'boss', @encryptId, @title, @company, @city, @area,
    @salary, @salaryMin, @salaryMax, 12,
    @experience, @degree, @skills, @jd, @url, @fetchedAt
  )
`);

const insertAnalysis = db.prepare(`
  insert into analysis (id, resume_id, created_at, model, prompt_version, status,
    job_count, done_count, failed_count, top_score, cost_tokens, cost_usd)
  values ('an_demo', 'rs_demo', @createdAt, 'demo', 'v4', 'done', @jobCount, @jobCount, 0, @topScore, 0, 0.0123)
`);

const insertMatch = db.prepare(`
  insert into matches (
    analysis_id, job_id, score, sub_scores_json,
    matched_skills_json, missing_skills_json,
    verdict, pros_json, cons_json, advice, greeting, tokens, cached, created_at
  ) values (
    'an_demo', @jobId, @score, @subScores,
    @matched, @missing,
    @verdict, @pros, @cons, @advice, @greeting, 0, 0, @createdAt
  )
`);

const insertAnalysisJob = db.prepare(
  'insert into analysis_jobs (analysis_id, job_id) values (\'an_demo\', ?)',
);

db.transaction(() => {
  insertResume.run({
    id: resume.id,
    name: resume.name,
    summary: resume.summary,
    skills: JSON.stringify(resume.skills),
    years: resume.years,
    degree: resume.degree,
    city: resume.city,
    updatedAt: now,
  });

  // analysis 必须先于 analysis_jobs / matches 插入，否则外键失败
  insertAnalysis.run({
    createdAt: now,
    jobCount: jobs.length,
    topScore: Math.max(...scores),
  });

  const jobIds = jobs.map(([key, title, company, city, area, salary, years, degree, skills, missing], index) => {
    const [minText, maxText] = salary.replace('·14薪', '').replace('K', '').split('-');
    const info = insertJob.run({
      encryptId: `demo-${key}`,
      title,
      company,
      city,
      area,
      salary,
      salaryMin: Number(minText),
      salaryMax: Number(maxText),
      experience: `${years}-${years + 2}年`,
      degree,
      skills: JSON.stringify(skills),
      jd: `${company} 正在招聘 ${title}。\n\n岗位职责：负责 ${skills.join('、')} 相关业务的前端开发与交付。\n\n任职要求：${degree}，${years} 年以上前端经验；${missing.length > 0 ? `熟悉 ${missing.join('、')} 者优先。` : '有完整项目经验。'}`,
      url: `https://www.zhipin.com/job_detail/demo-${key}.html`,
      fetchedAt: iso(14 - index),
    });
    const jobId = Number(info.lastInsertRowid);
    insertAnalysisJob.run(jobId);
    return { jobId, index, missing, skills };
  });

  jobIds.forEach(({ jobId, index, missing, skills }) => {
    const score = scores[index] ?? 60;
    insertMatch.run({
      jobId,
      score,
      subScores: JSON.stringify({
        skill: Math.max(0, score - 8),
        experience: Math.min(100, score + 6),
        business: Math.max(0, score - 4),
        hard: 90,
      }),
      matched: JSON.stringify(skills.filter((skill) => !missing.includes(skill))),
      missing: JSON.stringify(missing),
      verdict: score >= 75 ? '主线可投，补一两个技能更稳' : score >= 65 ? '可试水，先补关键缺口' : '差距偏大，作为对照参考',
      pros: JSON.stringify([`${jobs[index]?.[1] ?? '岗位'}方向与过往经历相关`, `技术栈有 ${skills.slice(0, 3).join('、')} 重叠`]),
      cons: JSON.stringify(missing.length > 0 ? [`缺 ${missing.join('、')}`] : ['暂无明显硬伤']),
      advice: missing.length > 0 ? `优先补 ${missing[0]}，再做一个小项目佐证。` : '保持现有节奏，准备好项目细节。',
      greeting: `您好，我做过 3 年前端，主要做投放中台与海外运营后台，熟悉 ${skills.slice(0, 3).join('、')}，想了解一下这个岗位。`,
      createdAt: now,
    });
  });
})();

db.close();
console.log(`[demo] 已生成演示库：${target}`);
console.log('[demo] 下一步：pnpm build && pnpm demo（浏览器打开 http://127.0.0.1:8790）');
