/**
 * 市场技能性价比榜：人工评级的「当下时代」参考，不来自用户的 BOSS 样本。
 *
 * 为什么单独做一份：缺口报告反映的是「你投的这批岗位」缺什么，
 * 样本会偏（比如某个月 BOSS 上 React 岗位多）。这份榜回答的是另一个问题：
 * 放到整个前端/投放/发行市场里，现在补什么最划算。
 *
 * 评级方式：
 * - demand：当下招聘热度 1-5；
 * - trend：未来 1-3 年趋势 1-5；
 * - learnCost：复用学习成本档（1 一周内 / 2 一个月 / 3 几个月）；
 * - score = 100 × (需求 40% + 趋势 35% + 省力 25%)。
 *
 * 局限：这是人工判断的快照，不是抓取数据；每 1-3 个月按市场变化微调。
 * 它只给方向，不替代「缺口报告 → 你投的岗位」的真实样本。
 */

import type { LearnCost, MarketRanking, MarketSkill } from '@gap/shared';
import { learnCostSaving } from '@gap/shared';

interface RawMarketSkill {
  skill: string;
  directions: string[];
  /** 匹配别名：用来和简历技能、缺口技能对上（小写英文或中文）。 */
  aliases: string[];
  demand: number;
  trend: number;
  learnCost: LearnCost;
  note: string;
}

const VERSION = '2026-12';

const NOTE =
  '人工评级（2026-12 前后招聘市场观察），不来自你的 BOSS 样本；' +
  '分数 = 需求 40% + 趋势 35% + 省力 25%。每 1-3 个月按市场变化微调，只作方向参考。';

/** 榜单原始评级（顺序无所谓，展示前按分数排序）。 */
const RAW: readonly RawMarketSkill[] = [
  {
    skill: 'AI 应用开发（LLM / RAG / Agent）',
    directions: ['中后台', '广告投放', '游戏发行'],
    aliases: ['llm', 'rag', 'agent', '大模型', '智能体'],
    demand: 5,
    trend: 5,
    learnCost: 2,
    note: '把模型接进业务流程的能力，2026 最缺；前端用现成 API 就能起步，和你做中后台的经历直接叠加。',
  },
  {
    skill: 'TypeScript',
    directions: ['前端', '中后台', '海外'],
    aliases: ['typescript', 'ts'],
    demand: 5,
    trend: 4,
    learnCost: 2,
    note: '中后台和海外项目的默认语言，也是进好团队的敲门砖；你只是「了解」，补到能写严谨项目收益最大。',
  },
  {
    skill: 'React',
    directions: ['海外', '中后台'],
    aliases: ['react'],
    demand: 5,
    trend: 3,
    learnCost: 2,
    note: '海外/外企岗位常备；会 Vue3 迁移成本低，但面试会考 hooks 和状态管理。',
  },
  {
    skill: '性能优化（Core Web Vitals）',
    directions: ['前端', '海外'],
    aliases: ['性能优化', 'core web vitals'],
    demand: 4,
    trend: 4,
    learnCost: 2,
    note: '海外站和 C 端增长必看，面试高频；你的报表/中后台经验可以迁移成「大表渲染与加载优化」案例。',
  },
  {
    skill: '数据可视化进阶（ECharts 深度）',
    directions: ['中后台', '广告投放'],
    aliases: ['echarts', '数据可视化'],
    demand: 4,
    trend: 3,
    learnCost: 1,
    note: '投放/报表类中后台的硬需求，你已有基础，往「交互分析 + 大数据量渲染」补性价比很高。',
  },
  {
    skill: '广告投放平台 API / 归因',
    directions: ['广告投放', '游戏发行'],
    aliases: ['巨量', '信息流', '归因', '投放平台'],
    demand: 4,
    trend: 3,
    learnCost: 2,
    note: '巨量/腾讯/快手投放链路 + 归因口径，直接对口你的买量中后台经历，是「技术 + 业务」的复合壁垒。',
  },
  {
    skill: '数据分析（SQL / 指标体系）',
    directions: ['广告投放', '游戏发行', '中后台'],
    aliases: ['sql', '数据分析', '指标体系'],
    demand: 4,
    trend: 3,
    learnCost: 2,
    note: '投放和发行岗越来越要求能自己拉数看 ROI/LTV；前端会 SQL 是明显加分项。',
  },
  {
    skill: 'Node.js（BFF / 工具链）',
    directions: ['中后台', '全栈'],
    aliases: ['node.js', 'nodejs', 'node'],
    demand: 4,
    trend: 3,
    learnCost: 2,
    note: 'BFF、脚手架、自动化脚本都能用；你只是「了解」，补到能独立写服务会打开全栈岗位。',
  },
  {
    skill: '工程化（Vite / Monorepo / CI）',
    directions: ['中后台', '前端'],
    aliases: ['vite', 'monorepo', 'ci', 'webpack', '工程化'],
    demand: 4,
    trend: 3,
    learnCost: 2,
    note: '团队协作与交付效率的通用能力，面试常问；你已有 Vite 实战，补 Monorepo 和流水线即可。',
  },
  {
    skill: '海外多语言 / SEO',
    directions: ['海外'],
    aliases: ['seo', 'i18n', '国际化', '多语言'],
    demand: 3,
    trend: 3,
    learnCost: 1,
    note: '海外官网获客的组合拳；i18n 你已做过，补 SEO 基础（结构化数据、站点地图、性能）成本很低。',
  },
  {
    skill: '测试（Vitest / Playwright）',
    directions: ['中后台', '前端'],
    aliases: ['vitest', 'playwright', 'jest', '测试'],
    demand: 3,
    trend: 4,
    learnCost: 2,
    note: 'AI 写码之后，能设计测试的人更值钱；中后台项目尤其看重回归保障。',
  },
  {
    skill: '云原生基础（Docker / Nginx / CI）',
    directions: ['中后台', '全栈'],
    aliases: ['docker', 'nginx', '云原生'],
    demand: 3,
    trend: 4,
    learnCost: 3,
    note: '部署、反代、排障能让你少求人；投入偏大，适合当中长期储备。',
  },
  {
    skill: '小程序 / 跨端（uni-app / Taro）',
    directions: ['前端'],
    aliases: ['uni-app', 'taro', '小程序'],
    demand: 3,
    trend: 2,
    learnCost: 2,
    note: '国内流量入口，需求稳定但增长平缓；已有 Vue 基础的话上手快。',
  },
  {
    skill: 'WebGL / 游戏前端（Cocos / Three.js）',
    directions: ['游戏发行'],
    aliases: ['webgl', 'three.js', 'cocos'],
    demand: 3,
    trend: 3,
    learnCost: 3,
    note: '游戏行业差异化壁垒；你做过 Cocos 试玩广告，往 Three.js/渲染原理补能形成独特组合。',
  },
  {
    skill: 'Rust / WASM',
    directions: ['前沿'],
    aliases: ['rust', 'wasm'],
    demand: 2,
    trend: 4,
    learnCost: 3,
    note: '长期趋势，短期招聘少；适合技术储备，不建议现在作为主攻方向。',
  },
  {
    skill: '微前端 / 低代码',
    directions: ['中后台'],
    aliases: ['微前端', '低代码'],
    demand: 2,
    trend: 2,
    learnCost: 3,
    note: '大中台常见但岗位有限、学习曲线陡；有中后台经验可以了解概念，不必深投。',
  },
];

/** 计算性价比分并排序。 */
export function buildMarketRanking(): MarketRanking {
  const items: MarketSkill[] = RAW.map((item) => {
    const score =
      100 *
      (0.4 * (item.demand / 5) + 0.35 * (item.trend / 5) + 0.25 * learnCostSaving(item.learnCost));

    return {
      skill: item.skill,
      directions: item.directions,
      aliases: item.aliases,
      demand: item.demand,
      trend: item.trend,
      learnCost: item.learnCost,
      score: Math.round(score * 10) / 10,
      note: item.note,
    };
  });

  items.sort((a, b) => b.score - a.score || a.skill.localeCompare(b.skill));

  return { version: VERSION, note: NOTE, items };
}
