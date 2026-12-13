/**
 * 全局常量：评分权重、缺口优先级权重、学习成本表。
 *
 * 这些数字是产品的「旋钮」，集中放一处，改完前后端与报告一起生效。
 */

import type { LearnCost, PrepChecklistKey } from './types';

/** 四项子分权重，必须和为 1。 */
export const SCORE_WEIGHTS = {
  /** 技能匹配 */
  skill: 0.4,
  /** 经验年限 */
  experience: 0.2,
  /** 业务匹配 */
  business: 0.2,
  /** 硬性条件 */
  hard: 0.2,
} as const;

/** 缺口优先级权重，必须和为 1。 */
export const GAP_WEIGHTS = {
  /** 出现率（覆盖面） */
  rate: 0.5,
  /** 薪资溢价 */
  salaryLift: 0.3,
  /** 学习成本的「省力」反向值 */
  costSaving: 0.2,
} as const;

/** 出现率封顶：50% 即视为「足够普遍」，避免长尾技能被无限放大。 */
export const RATE_CAP = 0.5;

/** 薪资溢价封顶：1.5 倍即视为「显著高于平均」。 */
export const SALARY_LIFT_CAP = 0.5;

/** 分档阈值（含边界）。优先级已乘置信度，量纲与「出现率 50%+溢价 50%+低成本」对齐。 */
export const TIER_THRESHOLDS = {
  /** >= 55 立刻补 */
  p0: 55,
  /** >= 40 下月补；其余 P2 */
  p1: 40,
} as const;

/** prompt 版本号：改 prompt 时必须 +1，它参与缓存 key，旧缓存自动失效。 */
export const PROMPT_VERSION = 'v4';

/**
 * 常见技能的学习成本表：1=一周内，2=一个月，3=几个月体系化。
 *
 * 查不到技能时返回 null，由调用方决定「问 LLM」还是按默认值兜底。
 * key 用小写英文或原始中文，查询前统一 normalize。
 */
export const LEARN_COST_TABLE: Readonly<Record<string, LearnCost>> = {
  // ---- 前端框架 / 库：会 JS 就能一周上手 ----
  vue: 1,
  'vue3': 1,
  'vue.js': 1,
  react: 2,
  nextjs: 2,
  'next.js': 2,
  nuxt: 2,
  svelte: 2,
  pinia: 1,
  vuex: 1,
  'vue router': 1,
  'vue-router': 1,
  redux: 1,
  zustand: 1,
  'element plus': 1,
  elementplus: 1,
  antd: 1,
  'ant design': 1,
  tailwindcss: 1,
  tailwind: 1,
  sass: 1,
  less: 1,
  echarts: 1,
  axios: 1,
  vite: 1,
  webpack: 2,
  rollup: 2,
  esbuild: 2,

  // ---- 语言 / 运行时 ----
  javascript: 1,
  typescript: 2,
  'es6': 1,
  html: 1,
  html5: 1,
  css: 1,
  css3: 1,
  node: 2,
  'node.js': 2,
  nodejs: 2,
  express: 2,
  koa: 2,
  nestjs: 3,
  'nest.js': 3,
  python: 2,
  java: 3,
  go: 3,
  golang: 3,
  rust: 3,
  c: 3,
  'c++': 3,
  php: 2,
  sql: 2,

  // ---- 数据 / 存储 ----
  mysql: 2,
  postgresql: 2,
  redis: 2,
  mongodb: 2,
  sqlite: 1,
  elasticsearch: 3,
  kafka: 3,
  rabbitmq: 3,
  prisma: 2,
  typeorm: 2,
  sequelize: 2,

  // ---- 工程化 / 协作 ----
  git: 1,
  github: 1,
  gitlab: 1,
  docker: 2,
  'docker compose': 2,
  nginx: 2,
  linux: 2,
  ci: 2,
  'ci/cd': 2,
  jenkins: 2,
  kubernetes: 3,
  k8s: 3,
  terraform: 3,
  grafana: 2,
  prometheus: 3,
  sentry: 1,
  jest: 1,
  vitest: 1,
  cypress: 2,
  playwright: 2,
  puppeteer: 2,
  selenium: 2,

  // ---- 移动端 / 跨端 ----
  '微信小程序': 2,
  '小程序': 2,
  uniapp: 2,
  'uni-app': 2,
  taro: 2,
  flutter: 3,
  rn: 3,
  'react native': 3,
  electron: 2,
  'cocos creator': 2,
  cocos: 2,

  // ---- 架构 / 通用能力 ----
  '微服务': 3,
  '分布式': 3,
  '高并发': 3,
  '性能优化': 2,
  '数据结构': 2,
  '算法': 3,
  '设计模式': 2,
  '单元测试': 2,
  '组件库': 2,
  '可视化': 2,
  '数据可视化': 2,
  'ai': 1,
  'aigc': 1,
  'llm': 2,
  'prompt engineering': 1,
  '英语': 2,
  '沟通能力': 1,
  '团队协作': 1,
};

/** 统一技能名写法，避免 `Vue.js` 与 `vue` 被算成两个缺口。 */
export function normalizeSkillName(raw: string): string {
  return raw.trim().toLowerCase().replace(/\s+/g, ' ');
}

/** 查学习成本；查不到返回 null（交给上层问 LLM 或兜底）。 */
export function lookupLearnCost(skill: string): LearnCost | null {
  const key = normalizeSkillName(skill);
  const hit = LEARN_COST_TABLE[key];
  return hit ?? null;
}

/** 未命中成本表时的默认值：中等成本，宁可保守。 */
export const DEFAULT_LEARN_COST: LearnCost = 2;

/** 缺口优先级计算用到的归一化函数（报告页也会展示这套推导）。 */
export function normalizeRate(rate: number): number {
  return Math.min(rate / RATE_CAP, 1);
}

export function normalizeSalaryLift(lift: number | null): number {
  if (lift === null) return 0.5;
  return Math.min(Math.max((lift - 1) / SALARY_LIFT_CAP, 0), 1);
}

/** 学习成本转「省力」得分：1 档 = 1 分，3 档 = 0 分。 */
export function learnCostSaving(cost: LearnCost): number {
  return 1 - (cost - 1) / 2;
}

// ---- 岗位业务标签 ----
/**
 * 岗位业务标签。**数组顺序就是筛选下拉的显示顺序**（岗位库和缺口报告都 v-for 它）。
 * 排在前面的是你最想投的方向；「外包」放最后，通常拿它做排除。
 */
export const JOB_BUSINESS_TAGS = [
  '游戏',
  'AI',
  '广告投放',
  '中后台',
  '电商',
  '出海',
  '金融',
  '数据可视化',
  '外包',
] as const;

export type JobBusinessTag = (typeof JOB_BUSINESS_TAGS)[number];

/**
 * 强关键词：行业专属词，标题 / 技能 / JD 任一处命中就算。
 * 词表改动后要把 TAG_RULES_VERSION 加一，服务启动时会按版本重算库里已存的标签。
 */
export const BUSINESS_TAG_STRONG_KEYWORDS: Record<JobBusinessTag, string[]> = {
  游戏: ['游戏', '手游', '页游', '端游'],
  AI: ['AI', 'AIGC', '大模型', 'LLM', 'Agent', 'RAG', '人工智能', '机器学习', '深度学习', '智能体'],
  广告投放: ['买量', '巨量', '磁力引擎', '腾讯广告', '广点通', '信息流', '广告投放'],
  中后台: ['中后台', '管理后台', '后台管理', '中台', 'B端', 'SaaS'],
  电商: ['电商', '跨境', '电商运营', '店铺运营'],
  出海: ['出海', '海外市场', '海外业务', 'i18n', '多语言', '独立站', 'Google SEO', '谷歌SEO', 'Shopify', '亚马逊', 'Amazon', '跨境电商'],
  // 注意不要写「支付」：会命中「支付宝小程序」，那是支付功能开发不是金融业
  金融: ['金融', '银行', '保险', '证券', '基金', '风控', '信贷', '理财', '清算', '财险', '人寿', '券商', '金融科技', '支付系统', '支付平台', '收单', '清结算'],
  数据可视化: ['数据可视化', '可视化大屏', '大屏', '驾驶舱', '数据看板', 'BI', 'ECharts'],
  外包: ['外包', '驻场', '派遣', '外派', '人力外包', '项目制', '人力服务'],
};

/**
 * 弱关键词：太通用的词，只在标题或技能里出现才算。
 * JD 里随口一句「配合活动广告」「处理订单」不算这个行业——这是过去 480 岗里
 * AI 被判成 203 个的主要来源。
 */
export const BUSINESS_TAG_WEAK_KEYWORDS: Partial<Record<JobBusinessTag, string[]>> = {
  游戏: ['发行'],
  AI: [],
  广告投放: ['广告', '投放'],
  中后台: ['后台', '管理端'],
  电商: ['订单', '库存'],
  出海: ['海外', '国际化', 'SEO', '外贸', '全球化'],
  金融: ['结算', '账务', '交易'],
  数据可视化: ['图表', '报表', 'dashboard', '可视化'],
};

/** 合并视图：需要「这个词属于哪个标签」时用（筛选、提示文案）。 */
export const BUSINESS_TAG_KEYWORDS: Record<JobBusinessTag, string[]> = Object.fromEntries(
  JOB_BUSINESS_TAGS.map((tag) => [
    tag,
    [...(BUSINESS_TAG_STRONG_KEYWORDS[tag] ?? []), ...(BUSINESS_TAG_WEAK_KEYWORDS[tag] ?? [])],
  ]),
) as unknown as Record<JobBusinessTag, string[]>;

/** 判定规则版本：改词表或规则就加一，启动时据此重算存量标签。 */
export const TAG_RULES_VERSION = 6;

/**
 * 只认标题/技能的标签：JD 里出现不算。
 *
 * AI 是典型——JD 写「AI 搜索」「熟练使用 AI 编程工具」「懂 AI 优先」说的都是
 * 岗位要求或业务能力，不代表公司在做 AI 行业。480 个岗位里按 JD 判 AI 会命中
 * 197 个（四成），错得离谱；收窄到标题/技能后才是真的 AI 岗位。
 * 其他标签（游戏/电商/中后台/广告投放）JD 命中通常是「跨境电商」「中后台系统」
 * 这类业务描述，保留。
 */
export const TITLE_ONLY_TAGS: readonly JobBusinessTag[] = ['AI'];

// ---- 行业判定（LLM 批量补齐，给本地规则判不出来的岗位兜底） ----

/**
 * 模型只能从这里选。前五个与业务标签同名，命中后可以直接进筛选；
 * 后面几个只作为「这家公司在什么行业」的信息展示，不参与标签筛选。
 */
export const INDUSTRY_GUESS_OPTIONS = [
  '广告投放',
  '游戏',
  '中后台',
  '电商',
  'AI',
  '企业服务',
  '教育',
  '金融',
  '医疗健康',
  '政务',
  '物流',
  '其他',
  '未知',
] as const;

export type IndustryGuess = (typeof INDUSTRY_GUESS_OPTIONS)[number];

/** 行业 → 业务标签的映射；不在表里的行业（企业服务/教育…）只展示不筛选。 */
export const INDUSTRY_TO_TAG: Partial<Record<IndustryGuess, JobBusinessTag>> = {
  广告投放: '广告投放',
  游戏: '游戏',
  中后台: '中后台',
  电商: '电商',
  AI: 'AI',
  金融: '金融',
};

/** 一次模型判定的结果。 */
export interface IndustryJudgement {
  /** 判断出的行业；「未知」表示 JD 信息不足。 */
  industry: IndustryGuess;
  /** 0~1，模型自评；低于 0.5 的只展示不参与筛选。 */
  confidence: number;
  /** 一句依据，尽量引用 JD 原文。 */
  reason: string;
  source: 'llm';
  model?: string;
  at?: string;
}

/** 置信度低于这个值就不补进标签筛选，避免把瞎猜塞进筛选结果。 */
export const INDUSTRY_TAG_MIN_CONFIDENCE = 0.5;

/**
 * 模型判的行业能补成哪个业务标签；补不出来（企业服务/教育…）或置信度太低就返回 null。
 * 标签筛选和列表展示都用这个，保证「筛选能搜到」和「卡片上看得到」是同一套规则。
 */
export function industryTagOf(industry: IndustryJudgement | null): JobBusinessTag | null {
  if (!industry) return null;
  if (industry.confidence < INDUSTRY_TAG_MIN_CONFIDENCE) return null;
  return INDUSTRY_TO_TAG[industry.industry] ?? null;
}

/** 一条标签判定的依据：命中了哪个词、出现在哪个字段、原句是什么。 */
export interface BusinessTagEvidence {
  tag: JobBusinessTag;
  keyword: string;
  /** 命中出现在哪个字段；manual 表示你手动标记的（如外包），llm 表示模型判断的行业。 */
  field: 'title' | 'skills' | 'jd' | 'manual' | 'llm';
  /** 命中原句（前后各截 12 字），方便一眼判断准不准。 */
  snippet: string;
}

export interface BusinessTagResult {
  tags: JobBusinessTag[];
  evidence: BusinessTagEvidence[];
}

/** 否定前缀：命中位置前面几个字里出现这些词，就不算命中。 */
const NEGATION_PREFIXES = ['非', '不是', '不涉及', '不含', '无需', '排除'];

function snippetAround(text: string, index: number, length: number): string {
  const start = Math.max(0, index - 12);
  const end = Math.min(text.length, index + length + 12);
  const raw = text.slice(start, end).replace(/\s+/g, ' ').trim();
  return `${start > 0 ? '…' : ''}${raw}${end < text.length ? '…' : ''}`;
}

/** 命中位置前 4 个字符里有否定词就跳过，避免「非游戏行业」被判成游戏。 */
function isNegated(text: string, index: number): boolean {
  const before = text.slice(Math.max(0, index - 4), index);
  return NEGATION_PREFIXES.some((prefix) => before.includes(prefix));
}

/** 纯 ASCII 关键词要求词边界，避免 email / detail / maintain 里冒出 AI。 */
function findKeyword(text: string, keyword: string): number[] {
  const lowerText = text.toLowerCase();
  const lowerKeyword = keyword.toLowerCase();

  if (/^[a-z0-9+#.]+$/.test(lowerKeyword)) {
    const escaped = lowerKeyword.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
    const re = new RegExp(`(?<![a-z0-9])${escaped}(?![a-z0-9])`, 'g');
    return [...lowerText.matchAll(re)].map((match) => match.index ?? 0);
  }

  const hits: number[] = [];
  let from = 0;
  for (;;) {
    const index = lowerText.indexOf(lowerKeyword, from);
    if (index < 0) break;
    hits.push(index);
    from = index + lowerKeyword.length;
  }
  return hits;
}

function firstHitField(
  text: string,
  keywords: string[],
  field: BusinessTagEvidence['field'],
  tag: JobBusinessTag,
): Omit<BusinessTagEvidence, 'tag'> | null {
  if (!text) return null;

  for (const keyword of keywords) {
    for (const index of findKeyword(text, keyword)) {
      if (isNegated(text, index)) continue;
      if (isToolContext(text, index, keyword.length, tag)) continue;
      return { keyword, field, snippet: snippetAround(text, index, keyword.length) };
    }
  }
  return null;
}

/**
 * 「刚需工具」语境：JD 里写「熟练使用 AI 编程工具」「借助 AI 辅助编码」，
 * 说明的是岗位对工具的要求，不代表公司在做 AI 行业。命中词附近出现这些词就跳过。
 *
 * 反过来「负责 AI 产品的前端」「大模型平台」这类才留下——它描述业务，不描述工具。
 */
const TOOL_CONTEXT_HINTS: Partial<Record<JobBusinessTag, string[]>> = {
  AI: ['编程工具', '编码工具', '写代码', '工具完成', '提升效率', 'copilot', 'coding'],
};

/** 命中位置前后 14 个字里是否出现「工具语境」词。 */
function isToolContext(text: string, index: number, length: number, tag: JobBusinessTag): boolean {
  const hints = TOOL_CONTEXT_HINTS[tag];
  if (!hints) return false;

  const window = text
    .slice(Math.max(0, index - 14), Math.min(text.length, index + length + 14))
    .toLowerCase();
  return hints.some((hint) => window.includes(hint.toLowerCase()));
}

/**
 * 从标题 / 技能 / JD 推断业务标签，并给出「为什么」。
 *
 * 三档置信度，越往下越宽松：
 * 1. 标题命中（强或弱）→ 算；
 * 2. 技能命中（强或弱）→ 算；
 * 3. JD 命中**强关键词**→ 算；JD 只命中弱关键词 → 不算。
 */
export function classifyBusinessTags(input: {
  title: string;
  jdText?: string;
  skills?: string[];
}): BusinessTagResult {
  const skillsText = (input.skills ?? []).join(' ');
  const jdText = input.jdText ?? '';
  const tags: JobBusinessTag[] = [];
  const evidence: BusinessTagEvidence[] = [];

  for (const tag of JOB_BUSINESS_TAGS) {
    const strong = BUSINESS_TAG_STRONG_KEYWORDS[tag] ?? [];
    const weak = BUSINESS_TAG_WEAK_KEYWORDS[tag] ?? [];
    const titleOnly = TITLE_ONLY_TAGS.includes(tag);

    const hit =
      firstHitField(input.title, [...strong, ...weak], 'title', tag) ??
      firstHitField(skillsText, [...strong, ...weak], 'skills', tag) ??
      (titleOnly ? null : firstHitField(jdText, strong, 'jd', tag));

    if (!hit) continue;
    tags.push(tag);
    evidence.push({ tag, ...hit });
  }

  return { tags, evidence };
}

/** 只要标签、不要依据时的简写（兼容旧调用）。 */
export function computeBusinessTags(input: {
  title: string;
  jdText?: string;
  skills?: string[];
}): JobBusinessTag[] {
  return classifyBusinessTags(input).tags;
}

// ---- 出发前确认清单 ----

/**
 * 面试前该先问清的事：决定「去不去」的三项在第一次沟通就问，
 * 决定「去了值不值」的三项等对方有兴趣再问。
 */
export const PREP_CHECKLIST_ITEMS = [
  {
    key: 'salary',
    label: '薪资预算',
    ask: '预算区间是否覆盖你的目标？差太多就别跑一趟',
    phase: 'chat',
  },
  {
    key: 'location',
    label: '办公地点',
    ask: '日常在哪上班？是否出差 / 驻场？',
    phase: 'chat',
  },
  {
    key: 'process',
    label: '流程与反馈',
    ask: '一共几轮？大概什么时候给结果？',
    phase: 'chat',
  },
  {
    key: 'reason',
    label: '招聘原因',
    ask: '新增还是替补？这个岗位之前有人吗？',
    phase: 'later',
  },
  {
    key: 'team',
    label: '团队与职责',
    ask: '前端几个人？汇报给谁？要不要对接投放 / 甲方？',
    phase: 'later',
  },
  {
    key: 'format',
    label: '面试形式',
    ask: '有作业或完整方案吗？方案会不会用于实际业务？',
    phase: 'later',
  },
] as const satisfies ReadonlyArray<{
  key: PrepChecklistKey;
  label: string;
  ask: string;
  phase: 'chat' | 'later';
}>;

/** 清单项顺序（校验与去重时用）。 */
export const PREP_CHECKLIST_KEYS: readonly PrepChecklistKey[] = PREP_CHECKLIST_ITEMS.map(
  (item) => item.key,
);
