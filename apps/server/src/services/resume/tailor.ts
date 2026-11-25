/**
 * 针对单个岗位的简历改写：关键词覆盖 + 一岗一版摘要 + 项目要点。
 *
 * 硬约束：**只能用简历里已有的事实**，不允许编造经历或数字。
 * 关键词覆盖是确定性计算（不花 token），LLM 只负责组织措辞。
 */

import { z } from 'zod';
import type { Resume, ResumeTailorResult } from '@gap/shared';
import type { Db } from '../../db/client';
import { notFound, upstreamError } from '../../lib/errors';
import { chatJson } from '../llm/client';
import type { ChatMessage } from '../llm/client';
import { getResume } from '../resume/store';
import type { LlmSettings } from '../settings/store';

const tailorSchema = z.object({
  summary: z.string().trim().min(10).max(600),
  bullets: z.array(z.string().trim().min(4).max(200)).min(2).max(6),
  tips: z.array(z.string().trim().min(4).max(200)).min(1).max(6),
});

const SYSTEM_PROMPT = `你是资深前端技术面试官兼简历顾问。你要基于候选人的真实简历，为目标岗位做针对性改写。

硬性规则：
1. 只能使用简历里已经出现过的事实、技能、项目、数字；绝对不能编造经历、公司、指标。
2. 简历里没有数字时，用「负责/实现/优化」这类可验证的动作描述，不要虚构量化结果。
3. 摘要 3-4 句、150-250 字：第一句点明与岗位最匹配的方向和年限，中间两句用最强证据，最后一句表达意向。
4. bullets 给 3-5 条：每条「动作 + 对象 + 结果/价值」，优先挑选与 JD 最相关的项目点。
5. tips 给 2-4 条：针对简历里缺失的岗位关键词，说明怎么补（不要建议造假）。

只输出 JSON：{"summary":"...","bullets":["..."],"tips":["..."]}`;

function resumeText(resume: Resume): string {
  return [
    `姓名：${resume.name}`,
    `年限：${resume.years} 年`,
    `学历：${resume.degree || '未填'}${resume.school ? `（${resume.school}${resume.major ? ` · ${resume.major}` : ''}）` : ''} · 城市：${resume.city || '未填'}`,
    `期望薪资：${resume.expectedSalary || '未填'}`,
    `技能：${resume.skills.join('、') || '（未填）'}`,
    ...resume.works.map(
      (work) =>
        `工作：${work.company}｜${work.role}｜${work.period}\n${work.highlights.map((item) => `- ${item}`).join('\n')}`,
    ),
    `简介：${resume.summaryMd || '（未填）'}`,
    ...resume.projects.map(
      (project) =>
        `项目：${project.name}｜角色：${project.role}｜时间：${project.period}\n${project.highlights.map((item) => `- ${item}`).join('\n')}`,
    ),
    ...(resume.certificates.length > 0 ? [`证书：${resume.certificates.join('、')}`] : []),
    ...(resume.links.length > 0 ? [`链接：${resume.links.join(' ')}`] : []),
  ].join('\n');
}

function parseSkills(raw: string): string[] {
  try {
    const parsed: unknown = JSON.parse(raw);
    return Array.isArray(parsed) ? parsed.filter((item): item is string => typeof item === 'string') : [];
  } catch {
    return [];
  }
}

/** 关键词覆盖：岗位技能在简历文本里是否出现。 */
function coverageOf(resume: Resume, keywords: string[]): {
  matched: string[];
  missing: string[];
  coverage: number;
} {
  const haystack = resumeText(resume).toLowerCase();
  const matched = keywords.filter((keyword) => haystack.includes(keyword.toLowerCase()));
  const missing = keywords.filter((keyword) => !haystack.includes(keyword.toLowerCase()));

  return {
    matched,
    missing,
    coverage: keywords.length > 0 ? Math.round((matched.length / keywords.length) * 100) : 0,
  };
}

/** 生成针对该岗位的改写。 */
export async function tailorResumeForJob(options: {
  db: Db;
  settings: LlmSettings;
  resumeId: string;
  jobId: number;
  /** 求职方向（如「前端 / 全栈」），让措辞靠拢目标方向。 */
  direction?: string;
}): Promise<ResumeTailorResult> {
  const { db, settings, resumeId, jobId, direction = '' } = options;

  const resume = getResume(db, resumeId);
  if (!resume) throw notFound(`简历 ${resumeId} 不存在`);

  const job = db
    .prepare('select title, company, jd_text, skills_json from jobs where id = ?')
    .get(jobId) as
    | { title: string; company: string; jd_text: string; skills_json: string }
    | undefined;
  if (!job) throw notFound(`岗位 ${jobId} 不存在`);

  const keywords = parseSkills(job.skills_json);
  const { matched, missing, coverage } = coverageOf(resume, keywords);

  const messages: ChatMessage[] = [
    { role: 'system', content: SYSTEM_PROMPT },
    {
      role: 'user',
      content: [
        `目标岗位：${job.title} @ ${job.company}`,
        direction ? `求职方向：${direction}` : '',
        `JD：\n${job.jd_text.slice(0, 3500) || '（无正文）'}`,
        `岗位关键词：${keywords.join('、') || '（未提取到）'}`,
        `候选人简历里缺少的关键词：${missing.join('、') || '（无缺口）'}`,
        `候选人简历：\n${resumeText(resume)}`,
      ]
        .filter(Boolean)
        .join('\n\n'),
    },
  ];

  // 改写偏文案，但事实约束优先：温度保持低，只在打分温度基础上加一点
  const rewriteSettings = {
    ...settings,
    temperature: Math.min(settings.temperature + 0.1, 0.4),
  };

  const first = await chatJson(rewriteSettings, messages);

  let parsed: z.infer<typeof tailorSchema>;
  try {
    parsed = tailorSchema.parse(JSON.parse(first.content));
  } catch (error) {
    const reason = error instanceof Error ? error.message : '格式错误';
    const second = await chatJson(rewriteSettings, [
      ...messages,
      { role: 'assistant', content: first.content },
      {
        role: 'user',
        content: `上面的 JSON 有问题（${reason}）。请严格按 {"summary":"...","bullets":["..."],"tips":["..."]} 重新输出，不要编造简历里没有的事实。`,
      },
    ]);

    try {
      parsed = tailorSchema.parse(JSON.parse(second.content));
    } catch {
      throw upstreamError('简历改写返回格式不对，请重试');
    }
  }

  return {
    coverage,
    matchedKeywords: matched,
    missingKeywords: missing,
    summary: parsed.summary,
    bullets: parsed.bullets,
    tips: parsed.tips,
  };
}
