/**
 * 简历优化建议：结合简历本身 + 缺口 + 目标岗位，产出可执行的修改建议。
 *
 * 只给建议不改简历——改不改由用户决定；生成结果会落库，方便前后对比。
 */

import type { ResumeAdvice, ResumeAdvicePayload } from '@gap/shared';
import { resumeAdviceSchema } from '@gap/shared';
import type { Db } from '../../db/client';
import { notFound, upstreamError } from '../../lib/errors';
import { chatJson } from '../llm/client';
import { getLlmSettings, getProfileSettings } from '../settings/store';
import { getResume } from './store';

const SYSTEM_PROMPT = `你是资深前端技术面试官兼简历顾问。基于候选人简历、目标岗位与技能缺口，给出可执行的修改建议。

只输出 JSON：
{
  "overall": { "score": 0-100, "summary": "一句话总评（40 字内）" },
  "strengths": ["简历里值得保留的强项，最多 5 条"],
  "weaknesses": ["最影响投递的短板，最多 5 条"],
  "keywords": ["建议补进简历的关键词（匹配目标岗位）"],
  "skillPlans": [{ "skill": "技能", "why": "为什么值得补", "how": "怎么补（具体到能落地）" }],
  "projectRewrites": [{ "project": "项目名", "issue": "现在写法的问题", "example": "改写示例（STAR，一句话）" }],
  "structure": ["结构 / 排版建议"],
  "nextSteps": ["未来 1-2 周具体做什么，最多 5 条"]
}

规则：
- 求职方向是唯一的目标定位：目标岗位与缺口技能只是某个批次的参考样本，可能包含不在求职方向内的岗位；不得据此建议转赛道、改定位或补与该方向无关的技术栈。
- 所有建议必须优先服务求职方向；方向未设置时，按简历自身最长的经历对齐。
- 所有建议必须基于给定信息，不编造经历。
- 改写示例要保留原项目事实，只调整表达与结构。
- 不要输出 markdown 代码块。`;

function stripFence(raw: string): string {
  const trimmed = raw.trim();
  const fenced = /^```(?:json)?\s*([\s\S]*?)\s*```$/i.exec(trimmed);
  return fenced?.[1]?.trim() ?? trimmed;
}

function parseAdvice(raw: string): ResumeAdvicePayload {
  let json: unknown;
  try {
    json = JSON.parse(stripFence(raw));
  } catch {
    throw new Error('输出不是合法 JSON');
  }
  const result = resumeAdviceSchema.safeParse(json);
  if (!result.success) {
    const first = result.error.issues[0];
    throw new Error(`字段 ${first?.path.join('.') || '(root)'} 不符合要求`);
  }
  return result.data;
}

/** 从某批次聚合缺失技能 top N。 */
function topMissingSkills(db: Db, analysisId: string, limit = 10): string[] {
  const rows = db
    .prepare('select missing_skills_json from matches where analysis_id = ?')
    .all(analysisId) as unknown as Array<{ missing_skills_json: string }>;

  const counter = new Map<string, number>();
  for (const row of rows) {
    try {
      const parsed: unknown = JSON.parse(row.missing_skills_json);
      if (!Array.isArray(parsed)) continue;
      for (const item of parsed) {
        if (typeof item !== 'string') continue;
        counter.set(item, (counter.get(item) ?? 0) + 1);
      }
    } catch {
      continue;
    }
  }

  return [...counter.entries()]
    .sort((a, b) => b[1] - a[1])
    .slice(0, limit)
    .map(([skill]) => skill);
}

/** 目标岗位标题（按匹配分取前 5）。 */
function targetTitles(db: Db, analysisId: string): string[] {
  const rows = db
    .prepare(
      `select j.title from matches m join jobs j on j.id = m.job_id
       where m.analysis_id = ? order by m.score desc limit 5`,
    )
    .all(analysisId) as unknown as Array<{ title: string }>;
  return rows.map((row) => row.title);
}

/** 生成并落库。 */
export async function generateResumeAdvice(
  db: Db,
  resumeId: string,
  analysisId: string | null,
): Promise<ResumeAdvice> {
  const resume = getResume(db, resumeId);
  if (!resume) throw notFound(`简历 ${resumeId} 不存在`);

  const gaps = analysisId ? topMissingSkills(db, analysisId) : [];
  const targets = analysisId ? targetTitles(db, analysisId) : [];

  const resumeText = [
    `姓名：${resume.name}`,
    `年限：${resume.years ?? '未知'} | 学历：${resume.degree || '未填'} | 学校：${resume.school || '未填'} | 城市：${resume.city || '未填'}`,
    `期望薪资：${resume.expectedSalary || '未填'}`,
    `技能：${resume.skills.join('、') || '未填'}`,
    resume.works.length > 0
      ? `工作经历：\n${resume.works
          .map(
            (work) =>
              `- ${work.company}（${work.role}，${work.period}）：${work.highlights.join('；')}`,
          )
          .join('\n')}`
      : '',
    resume.projects.length > 0
      ? `项目：\n${resume.projects
          .map((project) => `- ${project.name}（${project.role}，${project.period}）：${project.highlights.join('；')}`)
          .join('\n')}`
      : '',
    resume.certificates.length > 0 ? `证书：${resume.certificates.join('、')}` : '',
    resume.links.length > 0 ? `链接：${resume.links.join(' ')}` : '',
    `自我介绍：\n${resume.summaryMd}`,
  ]
    .filter(Boolean)
    .join('\n')
    .slice(0, 4000);

  const settings = getLlmSettings(db);
  const direction = getProfileSettings(db).targetDirections;
  const batchJobCount = analysisId
    ? ((db.prepare('select job_count from analysis where id = ?').get(analysisId) as
        | { job_count: number }
        | undefined)?.job_count ?? 0)
    : 0;

  const messages = [
    { role: 'system' as const, content: SYSTEM_PROMPT },
    {
      role: 'user' as const,
      content: [
        direction
          ? `===== 求职方向（唯一目标定位）=====\n${direction}\n所有建议必须优先服务这个方向。`
          : '===== 求职方向 =====\n（未设置，按简历自身对齐）',
        `===== 简历 =====\n${resumeText}`,
        targets.length > 0
          ? `===== 目标岗位样本（批次共 ${batchJobCount} 个岗位，取分数前 5）=====\n${targets.join('\n')}\n只是样本，可能包含不在求职方向内的岗位。`
          : '',
        gaps.length > 0
          ? `===== 高频缺口技能（该批次统计）=====\n${gaps.join('、')}\n只是该批次样本的统计，不代表求职方向。`
          : '',
      ]
        .filter(Boolean)
        .join('\n\n'),
    },
  ];

  const first = await chatJson(settings, messages);

  let payload: ResumeAdvicePayload;
  try {
    payload = parseAdvice(first.content);
  } catch (error) {
    const reason = error instanceof Error ? error.message : '格式错误';
    const second = await chatJson(settings, [
      ...messages,
      { role: 'assistant' as const, content: first.content },
      { role: 'user' as const, content: `上次输出不符合要求：${reason}。请只输出 JSON。` },
    ]);
    try {
      payload = parseAdvice(second.content);
    } catch (secondError) {
      throw upstreamError(
        `建议生成失败：${secondError instanceof Error ? secondError.message : '模型输出无法解析'}`,
      );
    }
  }

  const createdAt = new Date().toISOString();
  const info = db
    .prepare(
      'insert into resume_advices (resume_id, analysis_id, created_at, payload_json) values (?, ?, ?, ?)',
    )
    .run(resume.id, analysisId, createdAt, JSON.stringify(payload));

  return {
    id: Number(info.lastInsertRowid),
    resumeId: resume.id,
    analysisId,
    createdAt,
    ...payload,
  };
}

/** 取最近一份建议。 */
export function latestAdvice(db: Db, resumeId: string): ResumeAdvice | null {
  const row = db
    .prepare(
      'select id, resume_id, analysis_id, created_at, payload_json from resume_advices where resume_id = ? order by created_at desc limit 1',
    )
    .get(resumeId) as
    | { id: number; resume_id: string; analysis_id: string | null; created_at: string; payload_json: string }
    | undefined;

  if (!row) return null;
  return {
    id: row.id,
    resumeId: row.resume_id,
    analysisId: row.analysis_id,
    createdAt: row.created_at,
    ...resumeAdviceSchema.parse(JSON.parse(row.payload_json)),
  };
}
