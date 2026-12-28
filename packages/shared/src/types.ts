/**
 * 领域类型：数据库行、API 返回、LLM 输出的唯一事实来源。
 *
 * 约定：
 * - 数据库列用 snake_case，API 层统一转成 camelCase（转换在 server 的 mapper 里做）。
 * - 所有 `*_json` 列在类型上已经是解析后的结构化类型，不做二次 `JSON.parse` 猜测。
 */

import type { InterviewGuidePayload, ResumeAdvicePayload } from './schemas';
import type { BusinessTagEvidence, IndustryJudgement } from './constants';

/** 招聘来源；`manual` 表示手动粘贴的非 BOSS 岗位。 */
export type JobSource = 'boss' | 'manual';

/** 岗位（API 视图）。 */
export interface Job {
  id: number;
  source: JobSource;
  encryptJobId: string;
  title: string;
  company: string;
  city: string;
  area: string;
  /** 原始薪资文案，例如 `10-15K·13薪`。 */
  salaryText: string;
  /** 月薪下限（单位 K），`面议` 时为 null。 */
  salaryMin: number | null;
  salaryMax: number | null;
  /** 年薪月数，默认 12，`·13薪` 记 13。 */
  salaryMonths: number;
  experience: string;
  degree: string;
  skills: string[];
  jdText: string;
  url: string;
  /**
   * 外包判定来源：auto=关键词启发式，yes=人工标记外包，no=人工标记非外包。
   * tags 里的「外包」已经按这个字段修正过。
   */
  outsourcing: 'auto' | 'yes' | 'no';
  /** ISO8601 时间戳。 */
  /** 业务标签：广告投放/游戏/中后台/电商/AI。 */
  tags: string[];
  /**
   * 每个标签的判定依据（命中词 + 字段 + 原句），用来回答「为什么给我打这个标签」。
   * 和 tags 一一对应；缺依据的历史数据允许为空数组。
   */
  tagEvidence: BusinessTagEvidence[];
  /**
   * 模型批量补齐的行业判定（没跑过为 null）。
   * 和 tags 分开：tags 是规则/人工判的，这里是模型猜的，置信度低的不进筛选。
   */
  industry: IndustryJudgement | null;
  fetchedAt: string;
}

/** 岗位列表项：额外带上「我匹配过没有」。 */
export interface JobListItem extends Job {
  matched: boolean;
  bestScore: number | null;
}

/** 简历里的项目经历。 */
export interface ResumeProject {
  name: string;
  role: string;
  period: string;
  highlights: string[];
}

/** 简历里的工作经历。 */
export interface ResumeWork {
  company: string;
  role: string;
  period: string;
  highlights: string[];
}

/** 简历（可多份，`isActive` 标记当前使用）。 */
export interface Resume {
  id: string;
  name: string;
  /** Markdown 正文，喂给 LLM 前会截断。 */
  summaryMd: string;
  skills: string[];
  projects: ResumeProject[];
  works: ResumeWork[];
  years: number | null;
  /** 学历（大专/本科/硕士…），用于 hard 子分。 */
  degree: string;
  /** 学校 / 专业。 */
  school: string;
  major: string;
  /** 所在城市，用于 hard 子分。 */
  city: string;
  phone: string;
  email: string;
  /** 期望薪资（原文，如 15-18K）。 */
  expectedSalary: string;
  links: string[];
  certificates: string[];
  /** 上传时的原始简历文件（存在 data/uploads），没有则为空。 */
  sourceName: string;
  sourceSize: number;
  /** 下载地址（有原文件时非空）。 */
  sourceUrl: string;
  isActive: boolean;
  updatedAt: string;
}

/** 匹配批次状态。 */
export type AnalysisStatus =
  | 'pending'
  | 'running'
  | 'paused'
  | 'done'
  | 'failed'
  | 'cancelled';

/** 匹配批次（一次批量匹配任务）。 */
export interface Analysis {
  id: string;
  resumeId: string;
  createdAt: string;
  model: string;
  promptVersion: string;
  status: AnalysisStatus;
  jobCount: number;
  doneCount: number;
  failedCount: number;
  topScore: number | null;
  costTokens: number;
  costUsd: number;
  error: string | null;
}

/** 四项子分（0-100），由 LLM 给出，后端按权重加权成总分。 */
export interface SubScores {
  /** 技能匹配 40% */
  skill: number;
  /** 经验年限 20% */
  experience: number;
  /** 业务匹配 20% */
  business: number;
  /** 硬性条件 20%（学历/城市/硬门槛） */
  hard: number;
}

/** 单岗匹配结果。 */
export interface MatchResult {
  analysisId: string;
  jobId: number;
  /** 0-100，后端按 SCORE_WEIGHTS 加权得出。 */
  score: number;
  subScores: SubScores;
  matchedSkills: string[];
  missingSkills: string[];
  verdict: string;
  pros: string[];
  cons: string[];
  advice: string;
  /** 给 HR 的第一句招呼语。 */
  greeting: string;
  tokens: number;
  cached: boolean;
  createdAt: string;
}

/** 学习成本档位：1=一周内，2=一个月，3=几个月体系化。 */
export type LearnCost = 1 | 2 | 3;

/** 缺口条目。 */
export interface SkillGap {
  skill: string;
  /** 在成功匹配的岗位里，缺这个技能的有多少条。 */
  count: number;
  /** count / matchedCount。 */
  rate: number;
  /** 缺这个技能的岗位平均薪资上限（K/月）；全部没标薪资时为 null。 */
  avgSalaryMax: number | null;
  /** 相对全体均薪上限的倍数；无薪资数据时为 null。 */
  salaryLift: number | null;
  learnCost: LearnCost;
  /** 同族技能迁移：简历里已有的同类技能（如 Vue → React）。 */
  transferFrom?: string;
  /** 打折前的原始学习成本。 */
  originalLearnCost?: LearnCost;
  /** 0-100 的优先级分。 */
  priority: number;
  tier: 'P0' | 'P1' | 'P2';
  /** 报告里点开能看证据岗位。 */
  evidenceJobIds: number[];
  /** 把三个因子拼成人话，避免黑箱排名。 */
  reason: string;
}

/** 缺口报告快照。 */
export interface GapReport {
  id: number;
  analysisId: string;
  createdAt: string;
  algoVersion: string;
  /** 合并报告的口径：按哪份简历过滤（单批次报告由批次自身决定，不带这两个字段）。 */
  resumeId?: string;
  resumeName?: string;
  summary: {
    jobCount: number;
    matchedCount: number;
    avgScore: number;
    costUsd: number;
    /** 一句话结论，例如「最值得补的是 Node.js…」 */
    headline: string;
  };
  gaps: SkillGap[];
  suggestions: Array<{
    skill: string;
    why: string;
    how: string;
    expectedGain: string;
  }>;
}

/**
 * 市场技能性价比榜里的一条。
 *
 * 这份榜是人工评级的「时代趋势」参考，不来自用户的 BOSS 采样，
 * 用来和「你的岗位市场缺口」对照着看。
 */
export interface MarketSkill {
  skill: string;
  /** 适合的方向标签，如 前端 / 中后台 / 广告投放 / 海外。 */
  directions: string[];
  /** 匹配用的别名（小写/中文都行），用来和简历技能、缺口技能对上。 */
  aliases?: string[];
  /** 当下招聘热度（1-5）。 */
  demand: number;
  /** 未来 1-3 年趋势（1-5）。 */
  trend: number;
  learnCost: LearnCost;
  /** 性价比分（0-100）：需求 40% + 趋势 35% + 省力 25%。 */
  score: number;
  /** 一句话：为什么值得补 / 适合谁。 */
  note: string;
}

/** 时代技能性价比榜。 */
export interface MarketRanking {
  /** 评级口径版本，如 2026-12。 */
  version: string;
  /** 数据来源与局限说明。 */
  note: string;
  items: MarketSkill[];
}

/** 采集任务状态。 */
export type CrawlStatus =
  | 'idle'
  | 'waiting_login'
  | 'running'
  | 'paused'
  | 'done'
  | 'failed'
  | 'blocked';

/** 采集方式：按关键词搜索，或 BOSS 推荐页（按你的求职期望推荐，不需要关键词）。 */
export type CrawlMode = 'search' | 'recommend';

/** 采集条件（值都是 BOSS 的编码，见 boss-filters.ts）。 */
export interface CrawlFilters {
  jobType?: string;
  salary?: string;
  experience?: string;
  degree?: string;
  industry?: string;
  scale?: string;
}

/** 采集任务（P1）。 */
export interface CrawlTask {
  id: string;
  keyword: string;
  /** 推荐模式下没有关键词（为空字符串）。 */
  mode: CrawlMode;
  /** 推荐模式可按 BOSS 的某条求职期望推荐（encryptExpectId）；空字符串 = 默认推荐。 */
  expectId: string;
  /** 期望的展示名，如「前端开发工程师 · 深圳 · 10-14K」，只用于界面显示。 */
  expectName: string;
  city: string;
  maxPages: number;
  pagesDone: number;
  /** 当前正在抓的页码 / 页内第几条 / 本页总数（前端算细粒度进度）。 */
  currentPage: number;
  currentIndex: number;
  currentTotal: number;
  status: CrawlStatus;
  fetched: number;
  inserted: number;
  /** 抓到了但库里已存在、只做了覆盖更新的条数（去重后「新增 0」经常是它）。 */
  updated: number;
  failed: number;
  lastError: string;
  createdAt: string;
  updatedAt: string;
  /** 采集条件（城市/关键词之外的筛选）。 */
  filters: CrawlFilters;
}

/** 采集日志一行。 */
export interface CrawlLog {
  id: number;
  level: 'info' | 'warn' | 'error';
  message: string;
  at: string;
}

/** 针对单个岗位的简历改写结果。 */
export interface ResumeTailorResult {
  /** 岗位关键词在简历里的覆盖率（0-100）。 */
  coverage: number;
  matchedKeywords: string[];
  missingKeywords: string[];
  /** 一岗一版摘要（只能基于简历事实）。 */
  summary: string;
  /** 可直接替换到简历里的项目要点。 */
  bullets: string[];
  /** 针对缺口的补充建议。 */
  tips: string[];
}

/** 求职方向（贯穿缺口/匹配/薪资/简历改写）。 */
export interface ProfileSettings {
  /** 如「前端 / 全栈 / Node」，斜杠或逗号分隔。 */
  targetDirections: string;
}

/** AI 结构化档案。 */
export interface ProfileSnapshot {
  headline: string;
  basicInfo: {
    name: string;
    years: string;
    city: string;
    degree: string;
    expectedSalary: string;
  };
  strengths: string[];
  gaps: Array<{ skill: string; why: string; how: string }>;
  directions: string[];
  rewritePrinciples: string[];
  createdAt: string;
}

/** 档案材料（作品集/证书/推荐信等附件）。 */
export type MaterialKind = 'portfolio' | 'certificate' | 'recommendation' | 'other';

export interface Material {
  id: number;
  kind: MaterialKind;
  title: string;
  fileName: string;
  mime: string;
  size: number;
  note: string;
  createdAt: string;
  url: string;
}

/** 简历审稿（独立 AI 挑毛病 + 改写稿）。 */
export interface ResumeReviewIssue {
  severity: 'high' | 'medium' | 'low';
  where: string;
  problem: string;
  fix: string;
}

export interface ResumeReview {
  id: number;
  issues: ResumeReviewIssue[];
  revisedSummary: string;
  revisedBullets: string[];
  verdict: string;
  createdAt: string;
}

/** ATS 模拟检测结果。 */
export interface AtsReport {
  score: number;
  verdict: 'pass' | 'borderline' | 'fail';
  matchedKeywords: string[];
  missingKeywords: string[];
  checks: Array<{ name: string; pass: boolean; detail: string }>;
  tips: string[];
}

/** STAR 案例（可跨岗位复用的面试故事）。 */
export interface StarStory {
  id: number;
  title: string;
  situation: string;
  task: string;
  action: string;
  result: string;
  tags: string[];
  createdAt: string;
}

/** 按岗位定制的简历材料（摘要 + 要点 + 求职信）。 */
export interface ResumeVariant {
  id: number;
  jobId: number;
  resumeId: string;
  summaryMd: string;
  bullets: string[];
  coverLetter: string;
  createdAt: string;
}

/** HR 聊天记录（一条消息）。 */
export interface ChatMessage {
  id: number;
  jobId: number;
  role: 'hr' | 'me';
  content: string;
  createdAt: string;
}

/** AI 对整段聊天的分析。 */
export interface ChatAnalysis {
  summary: string;
  signals: string[];
  nextActions: string[];
  suggestedReply: string;
}

/** HR 聊天回复建议。 */
export interface ChatReplyOption {
  tone: string;
  text: string;
}

export interface ChatReplyResult {
  replies: ChatReplyOption[];
  tips: string[];
}

/** 夜间省钱任务配置（低谷时段批量跑 LLM）。 */
export interface NightlySettings {
  enabled: boolean;
  /** 本地时间 HH:mm，建议 00:40 左右（DeepSeek 低谷刚开始）。 */
  time: string;
  /** 补跑截止时间：电脑休眠/关机错过时，只在这个时间点前补跑。 */
  catchUpUntil: string;
  /** 自动匹配还没匹配过的岗位。 */
  matchUnmatched: boolean;
  /** 给还没有缺口报告的批次补报告。 */
  gapReports: boolean;
  /** 给已投递但还没面试宝典的岗位生成宝典。 */
  interviewGuides: boolean;
  /** 每晚最多生成几份面试宝典（控制成本）。 */
  maxGuides: number;
  lastRunAt: string;
  lastResult: string;
}

/** 每日自动采集与简报配置。 */
export interface DailySettings {
  enabled: boolean;
  /** 本地时间 HH:mm。 */
  time: string;
  keyword: string;
  city: string;
  maxPages: number;
  /** 采集完是否自动匹配新岗位。 */
  match: boolean;
  lastRunAt: string;
  lastResult: string;
}

/** 今日简报。 */
export interface DailyBrief {
  newCount: number;
  highScoreCount: number;
  jobs: Array<{
    id: number;
    title: string;
    company: string;
    salaryText: string;
    score: number | null;
  }>;
  dueFollowUps: Array<{ jobId: number; title: string; company: string; followUpAt: string }>;
  lastRunAt: string;
  lastResult: string;
}

/** 反事实：补某个技能后的分数推演。 */
export interface CounterfactualOption {
  skill: string;
  /** 1=一周，2=一个月，4=一个季度。 */
  learnCost: number;
  newScore: number;
  delta: number;
}

export interface CounterfactualResult {
  currentScore: number;
  subScores: SubScores;
  options: CounterfactualOption[];
  allDone: { newScore: number; delta: number };
}

/** 公司聚合。 */
export interface CompanySummary {
  name: string;
  jobCount: number;
  salaryMin: number | null;
  salaryMax: number | null;
  lastFetchedAt: string;
  /** 公司名像外包/人力/派遣。 */
  agency: boolean;
  /** 在招岗位很多（≥15）。 */
  highVolume: boolean;
  topSkills: string[];
}

/** 岗位真实性信号。 */
export interface AuthenticityFlag {
  code: 'agency' | 'duplicate' | 'no_salary' | 'short_jd' | 'high_volume' | 'stale';
  label: string;
}

export interface JobAuthenticity {
  jobId: number;
  /** 0-100，越低越可疑。 */
  score: number;
  flags: AuthenticityFlag[];
}

/** 公司详情。 */
export interface CompanyDetail {
  summary: CompanySummary;
  jobs: Array<{
    id: number;
    title: string;
    salaryText: string;
    fetchedAt: string;
    archived: boolean;
    authenticity: JobAuthenticity;
  }>;
}

/** 转岗目标角色（按岗位标题聚合）。 */
export interface CareerRole {
  key: string;
  label: string;
  jobCount: number;
  salaryMin: number | null;
  salaryMax: number | null;
}

/** 转岗路径。 */
export interface CareerPath {
  keyword: string;
  jobCount: number;
  salaryMin: number | null;
  salaryMax: number | null;
  /** 目标岗位的技能需求覆盖度（0-100）。 */
  readiness: number;
  sharedSkills: string[];
  /** 分阶段要补的技能。 */
  phases: Array<{
    title: string;
    items: Array<{ skill: string; count: number; learnCost: number }>;
  }>;
  /** 目标岗位样例。 */
  sampleJobs: Array<{ id: number; title: string; company: string; salaryText: string }>;
  resumeName: string;
}

/** 薪资基准。 */
export interface SalaryBenchmark {
  keyword: string;
  city: string;
  count: number;
  p25: number | null;
  p50: number | null;
  p75: number | null;
  buckets: Array<{ label: string; count: number }>;
  /** 匹配分档对应的平均薪资。 */
  scoreBands: Array<{ band: string; avgSalary: number | null; count: number }>;
}

/** 面试复盘记录。 */
export interface InterviewNote {
  id: number;
  jobId: number | null;
  company: string;
  role: string;
  round: string;
  interviewedAt: string;
  questions: string[];
  notes: string;
  result: 'pending' | 'pass' | 'fail';
  createdAt: string;
  updatedAt: string;
}

/** 投递状态。 */
export type ApplicationStatus =
  | 'todo'
  | 'applied'
  | 'read'
  | 'interview'
  | 'offer'
  | 'rejected'
  | 'withdrawn';

/** 投递分层：侦察 / 试水 / 正式。 */
export type ApplicationTier = 'recon' | 'trial' | 'formal';

/** 出发前确认清单项；文案在 constants.ts 的 PREP_CHECKLIST_ITEMS。 */
export type PrepChecklistKey = 'salary' | 'location' | 'process' | 'reason' | 'team' | 'format';

/** 目标公司（一次性资源，准备好再投）。 */
export interface TargetCompany {
  name: string;
  note: string;
  createdAt: string;
}

/** 一条投递记录（含岗位摘要）。 */
export interface Application {
  jobId: number;
  status: ApplicationStatus;
  tier: ApplicationTier;
  appliedAt: string;
  followUpAt: string;
  note: string;
  /** 内推：联系人 / 状态 / 备注。 */
  referralContact: string;
  referralStatus: '' | 'requested' | 'submitted' | 'interview';
  referralNote: string;
  /** 出发前确认清单：已问清的项（对应 PREP_CHECKLIST_ITEMS）。 */
  prepChecklist: PrepChecklistKey[];
  updatedAt: string;
  job: {
    title: string;
    company: string;
    city: string;
    salaryText: string;
    /** 原始岗位链接（手动岗位可能为空）。 */
    url: string;
    source: 'boss' | 'manual';
    archived: boolean;
    bestScore: number | null;
  };
}

/** 投递漏斗统计。 */
export interface ApplicationStats {
  counts: Record<ApplicationStatus, number>;
  /** 已投及之后（不含 todo）。 */
  appliedTotal: number;
  interviewTotal: number;
  offerTotal: number;
  /** 投递→面试、面试→offer 的转化率（0-1，样本为 0 时 null）。 */
  applyToInterview: number | null;
  interviewToOffer: number | null;
  /** 超过跟进日期且还在等结果的记录。 */
  dueFollowUps: Application[];
}

/** BOSS 登录状态。 */
export interface CrawlLoginStatus {
  browserOpen: boolean;
  loggedIn: boolean;
  /** 窗口开着时的当前地址。 */
  finalUrl: string | null;
  profileDir: string;
  /** 实际使用的浏览器。 */
  browser: 'chrome' | 'edge';
}

/** API 成功响应壳。 */
export interface ApiOk<T> {
  ok: true;
  data: T;
}

/** API 失败响应壳。 */
export interface ApiFail {
  ok: false;
  error: {
    code: string;
    message: string;
    details?: unknown;
  };
}

export type ApiResponse<T> = ApiOk<T> | ApiFail;

/** 分页结果。 */
export interface PageResult<T> {
  items: T[];
  total: number;
  page: number;
  pageSize: number;
}

/** 岗位筛选项（下拉框与滑条的取值范围）。 */
export interface JobFilters {
  cities: string[];
  /** 区/商圈（宝安区、南山区…），按岗位数降序。 */
  areas: string[];
  experiences: string[];
  degrees: string[];
  salaryRange: { min: number | null; max: number | null };
  topSkills: Array<{ skill: string; count: number }>;
  total: number;
}

/** 导入结果摘要。 */
export interface ImportSummary {
  received: number;
  inserted: number;
  updated: number;
  skipped: number;
  invalid: Array<{ index: number; reason: string }>;
}

/** 岗位整理的分档。 */
export type TriageBucketName = 'recommended' | 'transferable' | 'lowValue' | 'mismatch';

/** 整理结果里的单个岗位。 */
export interface TriageJob {
  jobId: number;
  title: string;
  company: string;
  salaryText: string;
  salaryMax: number | null;
  score: number;
  /** 为什么被分到这一档（人话，可直接展示）。 */
  reason: string;
  /** 标题不在求职方向内（仍参与分档，只是标出来）。 */
  outsideDirection?: boolean;
  missingSkills: string[];
}

/** 岗位整理结果。 */
export interface TriageResult {
  analysisId: string;
  thresholds: { minScore: number; minSalary: number };
  buckets: Record<TriageBucketName, TriageJob[]>;
  counts: Record<TriageBucketName, number>;
  /** 建议归档的 id：低性价比 + 不匹配（不含可转岗）。 */
  archiveCandidateIds: number[];
  /** 按档位拆开的归档候选（给两个独立按钮用）。 */
  archiveCandidates: { lowValue: number[]; mismatch: number[] };
  /** 不在当前求职方向内、未纳入本次整理的岗位（可能是探索机会，归档要手动确认）。 */
  excluded: {
    count: number;
    /** 方向外岗位的全部 id（用于一键归档，最多 2000 条）。 */
    ids: number[];
    jobs: Array<{
      jobId: number;
      title: string;
      company: string;
      salaryText: string;
      bestScore: number | null;
    }>;
  };
}

/** 过期岗位预览。 */
export interface StalePreview {
  days: number;
  count: number;
  samples: Array<{ id: number; title: string; company: string; fetchedAt: string }>;
}

/** 一份已生成的简历优化建议。 */
export interface ResumeAdvice extends ResumeAdvicePayload {
  id: number;
  resumeId: string;
  analysisId: string | null;
  createdAt: string;
}

/** 一份已生成的单岗面试宝典。 */
export interface InterviewGuide extends InterviewGuidePayload {
  id: number;
  jobId: number;
  resumeId: string;
  createdAt: string;
}

/** 黑名单规则。 */
export interface BlacklistRule {
  id: number;
  type: 'company' | 'keyword';
  value: string;
  enabled: boolean;
  createdAt: string;
}

/** 概览统计。 */
export interface OverviewData {
  jobs: { total: number; manual: number; archived: number };
  matching: { analyses: number; matchedJobs: number; avgScore: number | null; costUsd: number };
  gaps: Array<{ skill: string; rate: number; priority: number; tier: string }>;
  crawl: { tasks: number; running: number; lastStatus: string | null };
}

/** 匹配结果 + 岗位摘要（前端结果表一次拿全，免得再查 N 次）。 */
export interface MatchListItem extends MatchResult {
  job: {
    id: number;
    title: string;
    company: string;
    city: string;
    salaryText: string;
    /** 月薪上限（K），散点图用；未标薪资为 null。 */
    salaryMax: number | null;
    experience: string;
    degree: string;
    /** 岗位来源，手动粘贴的会标 manual。 */
    source: JobSource;
  };
}

/** 薪资分布的一个区间。 */
export interface SalaryBucket {
  label: string;
  count: number;
}

/** 批次详情：批次本体 + 简历名 + 预估剩余时间（秒）。 */
export interface AnalysisDetail extends Analysis {
  resumeName: string;
  /** 按「已用时间 / 已完成数」估算；样本不足时 null。 */
  etaSeconds: number | null;
}

/** LLM 配置的前端可见形态（永远不含 key 原文）。 */
/** 服务商返回的可用模型。 */
export interface LlmModelInfo {
  id: string;
  name: string;
  contextWindow: number | null;
  /** 该模型支持的推理强度（如 low/high/max）。 */
  effortLevels: string[];
  defaultEffort: string | null;
}

export interface LlmSettingsPublic {
  baseUrl: string;
  model: string;
  temperature: number;
  /** 招呼语单独的温度（文案可以更自然）。 */
  greetingTemperature: number;
  /** 推理强度；空 = 不发送该参数。 */
  reasoningEffort: '' | 'low' | 'medium' | 'high' | 'max';
  apiKeySet: boolean;
  /** key 来自页面设置还是 .env。 */
  apiKeySource: 'db' | 'env' | 'none';
}
