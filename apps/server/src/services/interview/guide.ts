/**
 * 单岗面试宝典：岗位理解 + 押题 + 技术深挖 + 反问 + 红旗提醒。
 *
 * 押题要绑定简历里的真实项目（resumeHook），否则只是泛泛的八股。
 */

import type { InterviewGuide, InterviewGuidePayload } from '@gap/shared';
import { interviewGuideSchema } from '@gap/shared';
import type { Db } from '../../db/client';
import { notFound, upstreamError } from '../../lib/errors';
import { getJob } from '../jobs/query';
import { chatJson } from '../llm/client';
import { getLlmSettings, getProfileSettings } from '../settings/store';
import { getResume } from '../resume/store';

const SYSTEM_PROMPT = `你是目标岗位的面试官。基于岗位 JD 与候选人简历，出一份面试宝典。

只输出 JSON：
{
  "jobSummary": "这个岗位实际在做什么、最看重什么（80 字内）",
  "likelyQuestions": [
    { "question": "面试题", "why": "为什么问这个", "outline": ["答题要点"], "resumeHook": "可引用的简历项目（没有就空串）" }
  ],
  "techQuestions": [{ "question": "技术深挖题", "answerPoints": ["要点"] }],
  "questionsToAsk": ["候选人可以反问的问题"],
  "redFlags": ["从 JD 看需要注意的风险点，没有就空数组"],
  "resumeTips": ["针对这份简历投这个岗位，建议改哪几处：具体到「把 X 改成 Y」"],
  "selfIntro": "60 秒自我介绍（约 250 字，口语化，可直接背）"
}

规则：
- 题目要贴 JD 里的技术栈与业务，不要泛泛八股。
- outline / answerPoints 要具体到能背，每条 40 字内。
- 不编造候选人经历；resumeHook 只能用简历里出现过的项目名。
- resumeTips 只给简历措辞/排序建议，基于简历已有事实，禁止编造新经历；3~5 条。
- selfIntro 要像真人说话：一句定位 + 两段最强经历 + 一句为什么这个岗位；不背简历流水账。
- 只输出 JSON，不要代码块。

候选人硬约束（优先级高于上面所有规则，冲突时以本节为准）：
- 他是 3 年 Vue3 中后台前端（游戏买量投放平台），**不是架构设计者**：措辞只用「承担 / 实现 / 参与 / 落地」，禁止「主导 / 设计 / 架构 / 负责全部」。
- **禁止出现或建议写 MSW**：他的离线演示是自研 mock 拦截层（\`src/mock/index.js\`）。简历/话术里写 MSW 就是穿帮点。
- **禁止出现「包体优化」**；Cocos 最多写「参与过 Cocos Creator 2.4.x 试玩小游戏」。
- **没做完的重构不许当完成讲**：巨型 store（\`gdtRelease.js\`）未拆、TS 化只到 api 层；只能写「方案已定 / 进行中」。
- 期望薪资 **10–14K**（底线 10K 只口头）；禁止建议写 15K+，也禁止写低于 10K。
- 时间线：实习 2023.01–2023.06、正式 2023.07–2026.04；空窗 2026.05 至今，口径是「系统补基础 + 把旧项目改造成可离线演示 + Python 求职数据分析工具」，不许说「一直在找工作」。
- 每道押题必须能过**三连问**（为什么这么设计 / 最大的坑 / 重做会改什么）；答不上的题不要生成，宁可少出题。`;

function stripFence(raw: string): string {
  const trimmed = raw.trim();
  const fenced = /^```(?:json)?\s*([\s\S]*?)\s*```$/i.exec(trimmed);
  return fenced?.[1]?.trim() ?? trimmed;
}

function parseGuide(raw: string): InterviewGuidePayload {
  let json: unknown;
  try {
    json = JSON.parse(stripFence(raw));
  } catch {
    throw new Error('输出不是合法 JSON');
  }
  const result = interviewGuideSchema.safeParse(json);
  if (!result.success) {
    const first = result.error.issues[0];
    throw new Error(`字段 ${first?.path.join('.') || '(root)'} 不符合要求`);
  }
  return result.data;
}

/** 生成并落库。 */
export async function generateInterviewGuide(
  db: Db,
  jobId: number,
  resumeId: string,
): Promise<InterviewGuide> {
  const job = getJob(db, jobId);
  if (!job) throw notFound(`岗位 ${jobId} 不存在`);

  const resume = getResume(db, resumeId);
  if (!resume) throw notFound(`简历 ${resumeId} 不存在`);

  const resumeText = [
    `姓名：${resume.name} | 年限：${resume.years ?? '未知'}`,
    `技能：${resume.skills.join('、') || '未填'}`,
    resume.projects.length > 0
      ? `项目：\n${resume.projects
          .map((project) => `- ${project.name}（${project.role}）：${project.highlights.slice(0, 3).join('；')}`)
          .join('\n')}`
      : '',
    `自我介绍：${resume.summaryMd.slice(0, 800)}`,
  ]
    .filter(Boolean)
    .join('\n');

  const jobText = [
    `岗位：${job.title}`,
    `公司：${job.company}（${job.city}）`,
    `薪资：${job.salaryText || '未标'} | 经验：${job.experience || '不限'} | 学历：${job.degree || '不限'}`,
    `技能：${job.skills.join('、') || '无'}`,
    `JD：\n${job.jdText.slice(0, 3000)}`,
  ].join('\n');

  const settings = getLlmSettings(db);
  const direction = getProfileSettings(db).targetDirections;
  const messages = [
    { role: 'system' as const, content: SYSTEM_PROMPT },
    {
      role: 'user' as const,
      content: [
        `===== 岗位 =====\n${jobText}`,
        `===== 候选人简历 =====\n${resumeText}`,
        direction ? `===== 候选人求职方向 =====\n${direction}` : '',
      ]
        .filter(Boolean)
        .join('\n\n'),
    },
  ];

  const first = await chatJson(settings, messages);

  let payload: InterviewGuidePayload;
  try {
    payload = parseGuide(first.content);
  } catch (error) {
    const reason = error instanceof Error ? error.message : '格式错误';
    const second = await chatJson(settings, [
      ...messages,
      { role: 'assistant' as const, content: first.content },
      { role: 'user' as const, content: `上次输出不符合要求：${reason}。请只输出 JSON。` },
    ]);
    try {
      payload = parseGuide(second.content);
    } catch (secondError) {
      throw upstreamError(
        `面试宝典生成失败：${secondError instanceof Error ? secondError.message : '模型输出无法解析'}`,
      );
    }
  }

  const createdAt = new Date().toISOString();
  const info = db
    .prepare(
      'insert into interview_guides (job_id, resume_id, created_at, payload_json) values (?, ?, ?, ?)',
    )
    .run(job.id, resume.id, createdAt, JSON.stringify(payload));

  return { id: Number(info.lastInsertRowid), jobId: job.id, resumeId: resume.id, createdAt, ...payload };
}

/** 取最近一份。 */
export function latestInterviewGuide(
  db: Db,
  jobId: number,
  resumeId: string,
): InterviewGuide | null {
  const row = db
    .prepare(
      `select id, job_id, resume_id, created_at, payload_json from interview_guides
       where job_id = ? and resume_id = ? order by created_at desc limit 1`,
    )
    .get(jobId, resumeId) as
    | { id: number; job_id: number; resume_id: string; created_at: string; payload_json: string }
    | undefined;

  if (!row) return null;
  return {
    id: row.id,
    jobId: row.job_id,
    resumeId: row.resume_id,
    createdAt: row.created_at,
    ...interviewGuideSchema.parse(JSON.parse(row.payload_json)),
  };
}
