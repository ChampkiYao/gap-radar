/**
 * zod schema：所有「来路不明」的 JSON 都先过这里，再进类型系统。
 *
 * 三个入口：
 * 1. 导入文件（jobpilot 导出的行）—— 字段名是 snake_case，允许缺省。
 * 2. LLM 输出 —— 必须严格符合，否则重试。
 * 3. HTTP 查询参数 —— 字符串要 coerce 成数字 / 布尔。
 */

import { z } from 'zod';

/** 导入来源。 */
export const jobSourceSchema = z.literal('boss');

/**
 * jobpilot 导出的原始行。
 *
 * 只收紧真正需要的字段（encrypt_job_id / job_name / brand_name / fetched_at），
 * 其余给默认值：导出脚本可能少字段，但一条坏行不该拖垮整批导入。
 */
export const jobpilotRowSchema = z.object({
  encrypt_job_id: z.string().min(1),
  site: z.string().default('boss'),
  job_name: z.string().min(1),
  brand_name: z.string().min(1),
  city_name: z.string().default(''),
  area_district: z.string().default(''),
  salary_desc: z.string().default(''),
  job_experience: z.string().default(''),
  job_degree: z.string().default(''),
  brand_industry: z.string().default(''),
  skills: z.string().default('[]'),
  job_desc: z.string().default(''),
  fetched_at: z.string().min(1),
  lid: z.string().default(''),
});

export type JobpilotRow = z.infer<typeof jobpilotRowSchema>;

/** 导入接口的请求体。 */
export const importJobsSchema = z.object({
  source: jobSourceSchema.default('boss'),
  items: z.array(z.unknown()).min(1).max(5000),
});

/** 手动粘贴 JD 的请求体。 */
export const manualJobSchema = z.object({
  title: z.string().trim().min(1).max(120),
  company: z.string().trim().min(1).max(120),
  city: z.string().trim().max(50).default(''),
  area: z.string().trim().max(50).default(''),
  salaryText: z.string().trim().max(50).default(''),
  experience: z.string().trim().max(30).default(''),
  degree: z.string().trim().max(20).default(''),
  skills: z.array(z.string().trim().min(1)).max(50).default([]),
  jdText: z.string().min(10).max(20000),
  url: z.string().trim().max(500).default(''),
});

export type ManualJobInput = z.infer<typeof manualJobSchema>;

/** 手动 JD 的规则预填结果（全部可改，解析不到就空）。 */
export const manualDraftSchema = z.object({
  title: z.string().default(''),
  company: z.string().default(''),
  city: z.string().default(''),
  salaryText: z.string().default(''),
  experience: z.string().default(''),
  degree: z.string().default(''),
  skills: z.array(z.string()).default([]),
});

export type ManualDraft = z.infer<typeof manualDraftSchema>;

/** 从 BOSS 链接抓取的岗位草稿：比手动粘贴多区域、JD 原文和最终链接。 */
export const bossJobDraftSchema = manualDraftSchema.extend({
  area: z.string().default(''),
  jdText: z.string().default(''),
  url: z.string().default(''),
});

export type BossJobDraft = z.infer<typeof bossJobDraftSchema>;

/** 岗位列表查询参数。 */
export const jobQuerySchema = z.object({
  q: z.string().trim().max(100).optional(),
  city: z.string().trim().max(50).optional(),
  exp: z.string().trim().max(50).optional(),
  salaryMin: z.coerce.number().int().min(0).max(1000).optional(),
  salaryMax: z.coerce.number().int().min(0).max(1000).optional(),
  onlyUnmatched: z
    .enum(['true', 'false'])
    .default('false')
    .transform((v) => v === 'true'),
  /** true = 只看已归档（回收站）。 */
  archived: z
    .enum(['true', 'false'])
    .default('false')
    .transform((v) => v === 'true'),
  /** 排除外包公司：人工标记优先，其次用关键词启发式。 */
  excludeOutsourcing: z
    .enum(['true', 'false'])
    .default('false')
    .transform((value) => value === 'true'),
  /** 来源筛选：不传表示全部。 */
  source: z.enum(['boss', 'manual']).optional(),
  /** 只看投递中（已投/已读/面试/Offer）。 */
  applyInProgress: z
    .enum(['true', 'false'])
    .default('false')
    .transform((value) => value === 'true'),
  /** 只看匹配分不低于该值的岗位（按历史最高分）。 */
  minScore: z.coerce.number().int().min(0).max(100).optional(),
  /** 业务标签筛选：逗号分隔，多个标签按「任一」匹配。 */
  tags: z
    .string()
    .optional()
    .transform((value) =>
      (value ?? '')
        .split(',')
        .map((item) => item.trim())
        .filter((item) => item.length > 0),
    ),
  /** 区域筛选：逗号分隔，多个区按「任一」匹配。 */
  areas: z
    .string()
    .optional()
    .transform((value) =>
      (value ?? '')
        .split(',')
        .map((item) => item.trim())
        .filter((item) => item.length > 0),
    ),
  /** 只看最近 N 天新抓的岗位。 */
  freshDays: z.coerce.number().int().min(1).max(90).optional(),
  page: z.coerce.number().int().min(1).max(1000).default(1),
  pageSize: z.coerce.number().int().min(1).max(100).default(20),
  sort: z.enum(['salary_desc', 'fetched_desc', 'score_desc']).default('fetched_desc'),
});

export type JobQuery = z.infer<typeof jobQuerySchema>;

/** 创建简历 / 更新简历的请求体。 */
export const resumeInputSchema = z.object({
  name: z.string().trim().min(1).max(100),
  summaryMd: z.string().default(''),
  skills: z.array(z.string().trim().min(1)).max(200).default([]),
  projects: z
    .array(
      z.object({
        name: z.string().default(''),
        role: z.string().default(''),
        period: z.string().default(''),
        highlights: z.array(z.string()).default([]),
      }),
    )
    .max(30)
    .default([]),
  works: z
    .array(
      z.object({
        company: z.string().default(''),
        role: z.string().default(''),
        period: z.string().default(''),
        highlights: z.array(z.string()).default([]),
      }),
    )
    .max(30)
    .default([]),
  years: z.coerce.number().int().min(0).max(60).nullable().default(null),
  degree: z.string().trim().max(20).default(''),
  school: z.string().trim().max(100).default(''),
  major: z.string().trim().max(100).default(''),
  city: z.string().trim().max(50).default(''),
  phone: z.string().trim().max(30).default(''),
  email: z.string().trim().max(100).default(''),
  expectedSalary: z.string().trim().max(50).default(''),
  links: z.array(z.string().trim()).max(10).default([]),
  certificates: z.array(z.string().trim()).max(20).default([]),
});

export type ResumeInput = z.infer<typeof resumeInputSchema>;

/** 创建匹配批次。 */
export const createAnalysisSchema = z.object({
  resumeId: z.string().min(1),
  jobIds: z.array(z.number().int().positive()).max(2000).nullable().default(null),
  filter: jobQuerySchema.partial().default({}),
  onlyUnmatched: z.boolean().default(false),
  concurrency: z.coerce.number().int().min(1).max(3).default(3),
});

export type CreateAnalysisInput = z.infer<typeof createAnalysisSchema>;

/**
 * LLM 单岗匹配输出。
 *
 * 只认四项子分，不认总分：总分由后端按 SCORE_WEIGHTS 算，
 * 保证「改权重不用重跑模型」且公式可单测。
 */
export const llmMatchSchema = z.object({
  scores: z.object({
    skill: z.number().min(0).max(100),
    experience: z.number().min(0).max(100),
    business: z.number().min(0).max(100),
    hard: z.number().min(0).max(100),
  }),
  matchedSkills: z.array(z.string()).max(50),
  missingSkills: z.array(z.string()).max(50),
  /** JD 里标注「加分/优先/了解即可」的技能：不算硬缺口。 */
  bonusSkills: z.array(z.string()).max(50).default([]),
  verdict: z.string().max(200),
  pros: z.array(z.string()).max(10),
  cons: z.array(z.string()).max(10),
  advice: z.string().max(500),
  /** 给 HR 的第一句招呼语：结合岗位与简历，可直接复制发送。 */
  greeting: z.string().max(200),
});

export type LlmMatch = z.infer<typeof llmMatchSchema>;

/**
 * 简历文件解析出的草稿：AI 从 PDF/Word/文本里抽出的结构化字段。
 *
 * 全部允许缺省：解析器宁可留空让用户补，也不要编造。
 */
export const resumeDraftSchema = z.object({
  name: z.string().max(100).default(''),
  years: z.coerce.number().int().min(0).max(60).nullable().default(null),
  degree: z.string().max(20).default(''),
  school: z.string().max(100).default(''),
  major: z.string().max(100).default(''),
  city: z.string().max(50).default(''),
  phone: z.string().max(30).default(''),
  email: z.string().max(100).default(''),
  expectedSalary: z.string().max(50).default(''),
  skills: z.array(z.string()).max(100).default([]),
  summaryMd: z.string().max(5000).default(''),
  works: z
    .array(
      z.object({
        company: z.string().default(''),
        role: z.string().default(''),
        period: z.string().default(''),
        highlights: z.array(z.string()).default([]),
      }),
    )
    .max(20)
    .default([]),
  projects: z
    .array(
      z.object({
        name: z.string().default(''),
        role: z.string().default(''),
        period: z.string().default(''),
        highlights: z.array(z.string()).default([]),
      }),
    )
    .max(20)
    .default([]),
  links: z.array(z.string()).max(10).default([]),
  certificates: z.array(z.string()).max(20).default([]),
});

export type ResumeDraft = z.infer<typeof resumeDraftSchema>;

/**
 * 简历优化建议（LLM 输出）。
 *
 * 只给建议不改简历：改不改、怎么改由用户决定。
 */
export const resumeAdviceSchema = z.object({
  overall: z.object({
    score: z.number().min(0).max(100),
    summary: z.string().max(300),
  }),
  strengths: z.array(z.string()).max(8),
  weaknesses: z.array(z.string()).max(8),
  keywords: z.array(z.string()).max(20),
  skillPlans: z
    .array(z.object({ skill: z.string(), why: z.string(), how: z.string() }))
    .max(8),
  projectRewrites: z
    .array(z.object({ project: z.string(), issue: z.string(), example: z.string() }))
    .max(5),
  structure: z.array(z.string()).max(8),
  nextSteps: z.array(z.string()).max(6),
});

export type ResumeAdvicePayload = z.infer<typeof resumeAdviceSchema>;

/** 单岗面试宝典（LLM 输出）。 */
export const interviewGuideSchema = z.object({
  jobSummary: z.string().max(400),
  likelyQuestions: z
    .array(
      z.object({
        question: z.string(),
        why: z.string(),
        outline: z.array(z.string()).max(6),
        resumeHook: z.string().default(''),
      }),
    )
    .max(12),
  techQuestions: z
    .array(z.object({ question: z.string(), answerPoints: z.array(z.string()).max(6) }))
    .max(10),
  questionsToAsk: z.array(z.string()).max(8),
  redFlags: z.array(z.string()).max(6),
  /** 针对这份简历投该岗位的修改建议（不生成新简历，只给措辞建议）。 */
  resumeTips: z.array(z.string()).max(8).default([]),
  /** 60 秒自我介绍（可直接背）。 */
  selfIntro: z.string().max(900).default(''),
});

export type InterviewGuidePayload = z.infer<typeof interviewGuideSchema>;

/** 缺口报告 payload（落库前校验）。 */
export const gapReportPayloadSchema = z.object({
  summary: z.object({
    jobCount: z.number().int().nonnegative(),
    matchedCount: z.number().int().nonnegative(),
    avgScore: z.number(),
    costUsd: z.number(),
    headline: z.string(),
  }),
  gaps: z.array(
    z.object({
      skill: z.string(),
      count: z.number().int().nonnegative(),
      rate: z.number().min(0).max(1),
      avgSalaryMax: z.number().nullable(),
      salaryLift: z.number().nullable(),
      learnCost: z.union([z.literal(1), z.literal(2), z.literal(3)]),
      transferFrom: z.string().optional(),
      originalLearnCost: z.union([z.literal(1), z.literal(2), z.literal(3)]).optional(),
      priority: z.number().min(0).max(100),
      tier: z.enum(['P0', 'P1', 'P2']),
      evidenceJobIds: z.array(z.number().int()),
      reason: z.string(),
    }),
  ),
  suggestions: z.array(
    z.object({
      skill: z.string(),
      why: z.string(),
      how: z.string(),
      expectedGain: z.string(),
    }),
  ),
});
