/**
 * 按岗位定制的申请材料：贴岗摘要 + 要点 + 求职信，并渲染成可打印 HTML。
 *
 * 硬约束同简历改写：只能用简历里已有的事实，不编造经历/公司/数字。
 * PDF 不做服务端生成：打印页由浏览器「另存为 PDF」，零依赖、排版可控。
 */

import type { Job, Resume, ResumeVariant } from '@gap/shared';
import { z } from 'zod';
import type { Db } from '../../db/client';
import { badRequest, notFound } from '../../lib/errors';
import { chatJson } from '../llm/client';
import { getJob } from '../jobs/query';
import { getResume } from '../resume/store';
import { getLlmSettings } from '../settings/store';
import { latestProfile } from '../profile/analyze';

const kitSchema = z.object({
  summary: z.string().trim().min(10).max(800),
  bullets: z.array(z.string().trim().min(4).max(200)).min(2).max(8),
  coverLetter: z.string().trim().min(20).max(1500),
});

const SYSTEM_PROMPT = `你是资深前端面试官兼简历顾问。基于候选人的真实简历与目标岗位 JD，产出三样东西。

只输出 JSON：
{
  "summary": "3~4 句、150~300 字的自我介绍/摘要，第一句点明与岗位最匹配的方向和年限，中间用最强证据，最后一句表达意向",
  "bullets": ["3~5 条简历要点，格式：动作 + 对象 + 结果/价值，优先挑与 JD 最相关的经历"],
  "coverLetter": "200~350 字的中文求职信：为什么投这个岗位、最相关的两段经历、能带来什么；语气专业克制"
}

硬性规则：
- 只能使用简历里已经出现的事实、技能、项目、数字；绝对不能编造经历、公司、指标。
- 简历里没有量化数字时，用「负责/实现/优化」这类可验证的动作描述，不要虚构结果。
- 求职信不要复述整份简历，不要承诺薪资/到岗时间。
- 只输出 JSON，不要代码块。`;

function stripFence(raw: string): string {
  const trimmed = raw.trim();
  const fenced = /^```(?:json)?\s*([\s\S]*?)\s*```$/i.exec(trimmed);
  return fenced?.[1]?.trim() ?? trimmed;
}

function resumeText(resume: Resume): string {
  return [
    `姓名：${resume.name}`,
    `年限：${resume.years ?? '未知'} 年 | 学历：${resume.degree || '未填'} | 城市：${resume.city || '未填'}`,
    `技能：${resume.skills.join('、') || '未填'}`,
    ...resume.works.map(
      (work) =>
        `工作：${work.company} | ${work.role} | ${work.period}\n${work.highlights.map((item) => `- ${item}`).join('\n')}`,
    ),
    `简介：${resume.summaryMd || '未填'}`,
    ...resume.projects.map(
      (project) =>
        `项目：${project.name} | ${project.role} | ${project.period}\n${project.highlights.map((item) => `- ${item}`).join('\n')}`,
    ),
  ].join('\n');
}

function profileContext(db: Db): string {
  const profile = latestProfile(db);
  if (!profile) return '';

  return [
    `===== 我的结构化档案（写作时对齐） =====`,
    `定位：${profile.headline}`,
    profile.directions.length > 0 ? `推荐方向：${profile.directions.join('；')}` : '',
    profile.rewritePrinciples.length > 0
      ? `改写原则：\n${profile.rewritePrinciples.map((item) => `- ${item}`).join('\n')}`
      : '',
  ]
    .filter(Boolean)
    .join('\n');
}

/** 生成并保存一份岗位定制材料。 */
export async function generateResumeKit(
  db: Db,
  jobId: number,
  resumeId: string,
): Promise<ResumeVariant> {
  const job = getJob(db, jobId);
  if (!job) throw notFound(`岗位 ${jobId} 不存在`);
  const resume = getResume(db, resumeId);
  if (!resume) throw notFound(`简历 ${resumeId} 不存在`);

  const result = await chatJson(getLlmSettings(db), [
    { role: 'system', content: SYSTEM_PROMPT },
    {
      role: 'user',
      content: [
        `===== 目标岗位 =====\n${job.title} · ${job.company} · ${job.city} · ${job.salaryText || '薪资未标'}`,
        `===== JD =====\n${job.jdText.slice(0, 3000)}`,
        `===== 我的简历 =====\n${resumeText(resume).slice(0, 4000)}`,
        profileContext(db),
      ]
        .filter(Boolean)
        .join('\n\n'),
    },
  ]);

  let json: unknown;
  try {
    json = JSON.parse(stripFence(result.content));
  } catch {
    throw badRequest('模型输出不是合法 JSON，重试一次');
  }

  const parsed = kitSchema.safeParse(json);
  if (!parsed.success) throw badRequest('模型输出字段不符合要求，重试一次');

  db.prepare(
    `insert into resume_variants (job_id, resume_id, summary_md, bullets_json, cover_letter, created_at)
     values (?, ?, ?, ?, ?, ?)`,
  ).run(
    jobId,
    resumeId,
    parsed.data.summary,
    JSON.stringify(parsed.data.bullets),
    parsed.data.coverLetter,
    new Date().toISOString(),
  );

  const saved = latestResumeKit(db, jobId, resumeId);
  if (!saved) throw notFound('材料保存失败');
  return saved;
}

interface VariantRow {
  id: number;
  job_id: number;
  resume_id: string;
  summary_md: string;
  bullets_json: string;
  cover_letter: string;
  created_at: string;
}

function mapVariant(row: VariantRow): ResumeVariant {
  let bullets: string[] = [];
  try {
    const parsed: unknown = JSON.parse(row.bullets_json);
    if (Array.isArray(parsed)) bullets = parsed.filter((item): item is string => typeof item === 'string');
  } catch {
    bullets = [];
  }

  return {
    id: row.id,
    jobId: row.job_id,
    resumeId: row.resume_id,
    summaryMd: row.summary_md,
    bullets,
    coverLetter: row.cover_letter,
    createdAt: row.created_at,
  };
}

/** 最近一份定制材料（没有返回 null）。 */
export function latestResumeKit(
  db: Db,
  jobId: number,
  resumeId: string,
): ResumeVariant | null {
  const row = db
    .prepare(
      'select * from resume_variants where job_id = ? and resume_id = ? order by created_at desc, id desc limit 1',
    )
    .get(jobId, resumeId) as VariantRow | undefined;
  return row ? mapVariant(row) : null;
}

function escapeHtml(value: string): string {
  return value
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;');
}

/** 可打印的 HTML（A4，浏览器另存为 PDF）。 */
export function renderKitHtml(job: Job, resume: Resume, variant: ResumeVariant): string {
  const bullets = variant.bullets.map((item) => `<li>${escapeHtml(item)}</li>`).join('');
  // 技能按 JD 命中优先排序：招聘方一眼能看到相关技能，不改变技能本身。
  const jd = `${job.title} ${job.jdText}`.toLowerCase();
  const orderedSkills = [...resume.skills].sort(
    (a, b) => Number(jd.includes(b.toLowerCase())) - Number(jd.includes(a.toLowerCase())),
  );
  const skills = orderedSkills
    .map((skill) => `<span class="skill">${escapeHtml(skill)}</span>`)
    .join('');
  const works = resume.works
    .map(
      (work) => `
      <div class="entry">
        <div class="entry-head"><b>${escapeHtml(work.company)}</b><span>${escapeHtml(work.period)}</span></div>
        <div class="muted">${escapeHtml(work.role)}</div>
        <ul>${work.highlights.map((item) => `<li>${escapeHtml(item)}</li>`).join('')}</ul>
      </div>`,
    )
    .join('');
  const projects = resume.projects
    .map(
      (project) => `
      <div class="entry">
        <div class="entry-head"><b>${escapeHtml(project.name)}</b><span>${escapeHtml(project.period)}</span></div>
        <div class="muted">${escapeHtml(project.role)}</div>
        <ul>${project.highlights.map((item) => `<li>${escapeHtml(item)}</li>`).join('')}</ul>
      </div>`,
    )
    .join('');

  return `<!doctype html>
<html lang="zh-CN">
<head>
<meta charset="utf-8" />
<title>${escapeHtml(resume.name)} - ${escapeHtml(job.title)}</title>
<style>
  @page { size: A4; margin: 16mm; }
  * { box-sizing: border-box; }
  body { font-family: "Microsoft YaHei", "PingFang SC", sans-serif; color: #222; line-height: 1.6; font-size: 13px; margin: 0; }
  .toolbar { position: sticky; top: 0; background: #f5f7fa; padding: 10px 16px; border-bottom: 1px solid #ddd; display: flex; gap: 10px; align-items: center; }
  .toolbar button { padding: 6px 14px; border: 1px solid #409eff; background: #ecf5ff; color: #409eff; border-radius: 4px; cursor: pointer; }
  .page { max-width: 780px; margin: 0 auto; padding: 24px 20px 40px; }
  h1 { font-size: 22px; margin: 0 0 4px; }
  h2 { font-size: 15px; margin: 18px 0 8px; padding-bottom: 4px; border-bottom: 1px solid #ddd; }
  .contact { color: #555; font-size: 12px; }
  .muted { color: #666; font-size: 12px; }
  .entry { margin-bottom: 10px; }
  .entry-head { display: flex; justify-content: space-between; }
  ul { margin: 4px 0 0; padding-left: 18px; }
  .skills { display: flex; flex-wrap: wrap; gap: 6px; }
  .skill { background: #f0f2f5; padding: 1px 8px; border-radius: 10px; font-size: 12px; }
  .cover { page-break-before: always; }
  .cover p { white-space: pre-wrap; }
  @media print { .toolbar { display: none; } .page { padding: 0; } }
</style>
</head>
<body>
  <div class="toolbar">
    <button onclick="window.print()">打印 / 另存为 PDF</button>
    <span class="muted">在打印对话框里选择「另存为 PDF」，页边距建议默认。</span>
  </div>
  <div class="page">
    <h1>${escapeHtml(resume.name)}</h1>
    <div class="contact">
      ${[resume.phone, resume.email, resume.city, resume.expectedSalary ? `期望：${resume.expectedSalary}` : '']
        .filter(Boolean)
        .map((item) => escapeHtml(item as string))
        .join(' · ')}
    </div>

    <h2>个人摘要</h2>
    <p>${escapeHtml(variant.summaryMd)}</p>

    <h2>核心优势</h2>
    <ul>${bullets}</ul>

    <h2>技能</h2>
    <div class="skills">${skills}</div>

    <h2>工作经历</h2>
    ${works || '<div class="muted">未填写</div>'}

    <h2>项目经历</h2>
    ${projects || '<div class="muted">未填写</div>'}

    <h2>教育</h2>
    <div>${escapeHtml([resume.school, resume.major, resume.degree].filter(Boolean).join(' · ') || '未填写')}</div>

    ${resume.links.length > 0 ? `<h2>链接</h2><div class="muted">${resume.links.map((item) => escapeHtml(item)).join(' · ')}</div>` : ''}
    ${resume.certificates.length > 0 ? `<h2>证书</h2><div class="muted">${resume.certificates.map((item) => escapeHtml(item)).join(' · ')}</div>` : ''}

    <div class="cover">
      <h2>求职信 · ${escapeHtml(job.company)} · ${escapeHtml(job.title)}</h2>
      <p>${escapeHtml(variant.coverLetter)}</p>
      <p class="muted">— ${escapeHtml(resume.name)}</p>
    </div>
  </div>
</body>
</html>`;
}
