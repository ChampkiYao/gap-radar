/**
 * 技能归一化：把模型输出的自由文本收敛成统一技能名。
 *
 * 为什么必须有这一步：LLM 会写出「React Hooks」「路由机制（React Router）」
 * 「Axios接口封装」这类长尾描述。不归一化的话，同一个 React 会被拆成 5 个
 * 只出现 1 次的「技能」，把真正的高频缺口挤下去。
 *
 * 策略：
 * 1. 先按「别名表」匹配已知技能（React / Vue / Node.js …），命中就归到规范名。
 * 2. 匹配不到时，只保留「看起来像技能」的短词：去掉带解释性标点的长句，
 *    避免「移动端适配方案（rem/vw/vh）」这种整句占一个坑位。
 */

/** 规范名 + 识别用的正则（按特异性排序，先匹配先得）。 */
const CANONICAL_RULES: ReadonlyArray<{ display: string; pattern: RegExp }> = [
  // 前端框架 / 库
  { display: 'React', pattern: /react(?!\s*native)/i },
  { display: 'React Native', pattern: /react\s*native|\brn\b/i },
  // 具体规则要写在 Vue 之前，否则 "Vue Router" 会先被 /vue/ 吃掉
  { display: 'Vue Router', pattern: /vue\s*router/i },
  { display: 'Nuxt', pattern: /nuxt/i },
  { display: 'Next.js', pattern: /next\.?js/i },
  { display: 'Angular', pattern: /angular/i },
  { display: 'Svelte', pattern: /svelte/i },
  { display: 'Pinia', pattern: /pinia/i },
  { display: 'Vuex', pattern: /vuex/i },
  { display: 'Vue', pattern: /vue(?!x)/i },
  { display: 'Element Plus', pattern: /element\s*plus|elementplus|element\s*ui/i },
  { display: 'Ant Design', pattern: /ant\s*design|antd/i },
  { display: 'Tailwind CSS', pattern: /tailwind/i },
  { display: 'ECharts', pattern: /echarts/i },
  { display: 'Axios', pattern: /axios/i },
  { display: 'Vite', pattern: /\bvite\b/i },
  { display: 'Webpack', pattern: /webpack/i },
  { display: 'Rollup', pattern: /rollup/i },

  // 语言 / 基础
  { display: 'TypeScript', pattern: /type\s*script|typescript/i },
  { display: 'JavaScript', pattern: /java\s*script|javascript|\bes6\b/i },
  { display: 'Node.js', pattern: /node(?:\.?js)?\b/i },
  { display: 'Java', pattern: /\bjava\b(?!\s*script)/i },
  { display: 'Python', pattern: /python/i },
  { display: 'Go', pattern: /\bgolang\b|\bgo\b/i },
  { display: 'HTML', pattern: /html5?/i },
  { display: 'CSS', pattern: /css3?/i },
  { display: 'SQL', pattern: /\bsql\b/i },

  // 数据 / 存储
  { display: 'MySQL', pattern: /mysql/i },
  { display: 'PostgreSQL', pattern: /postgres/i },
  { display: 'Redis', pattern: /redis/i },
  { display: 'MongoDB', pattern: /mongo/i },
  { display: 'Elasticsearch', pattern: /elastic\s*search|elasticsearch/i },
  { display: 'Kafka', pattern: /kafka/i },

  // 后端框架
  { display: 'Spring', pattern: /spring/i },
  { display: 'Express', pattern: /express/i },
  { display: 'NestJS', pattern: /nest\.?js|nestjs/i },
  { display: 'MyBatis', pattern: /mybatis/i },

  // 工程化 / 基础设施
  { display: 'Git', pattern: /\bgit\b(?!hub|lab)/i },
  { display: 'Docker', pattern: /docker/i },
  { display: 'Kubernetes', pattern: /k8s|kubernetes/i },
  { display: 'Nginx', pattern: /nginx/i },
  { display: 'Linux', pattern: /linux/i },
  { display: 'CI/CD', pattern: /ci\/?cd|jenkins/i },
  { display: 'WebSocket', pattern: /websocket|web\s*socket/i },
  { display: 'HTTP', pattern: /\bhttp\b/i },
  { display: 'RESTful', pattern: /restful|\brest\b/i },

  // 跨端 / 小程序
  { display: 'uni-app', pattern: /uni-?app/i },
  { display: '微信小程序', pattern: /小程序/i },
  { display: 'Taro', pattern: /taro/i },
  { display: 'Electron', pattern: /electron/i },
  { display: 'Flutter', pattern: /flutter/i },
  { display: 'Cocos Creator', pattern: /cocos/i },

  // 测试
  { display: 'Jest', pattern: /jest/i },
  { display: 'Vitest', pattern: /vitest/i },
  { display: 'Playwright', pattern: /playwright/i },
  { display: 'Cypress', pattern: /cypress/i },

  // 通用能力
  { display: '性能优化', pattern: /性能优化|性能调优/ },
  { display: '数据结构与算法', pattern: /数据结构|算法/ },
  { display: '设计模式', pattern: /设计模式/ },
  { display: '微服务', pattern: /微服务/ },
  { display: '分布式', pattern: /分布式/ },
  { display: '高并发', pattern: /高并发/ },
];

/** 明显的「不是技能」的短语，直接丢弃。 */
const NOISE_PATTERN =
  /(优先|加分|经验|能力|意识|背景|学历|专业|优先考虑|熟悉|了解|掌握|负责|参与|具备|良好|以上)/;

/** 一句话里塞了多个概念的（带括号/顿号/斜杠），不当作单一技能。 */
const FRAGMENT_PATTERN = /[（）()、/]|、/;

/** 未知技能的长度上限：超过基本是整句描述。 */
const MAX_UNKNOWN_LENGTH = 14;

/** 归一化结果。 */
export interface CanonicalSkill {
  /** 展示用的规范名。 */
  display: string;
  /** 是否命中了已知技能表。 */
  known: boolean;
}

/**
 * 尝试归一化一个技能名。
 *
 * @returns 命中别名表返回规范名；看起来像技能但未知时返回清洗后的原文；纯噪声返回 null。
 */
export function canonicalizeSkill(raw: string): CanonicalSkill | null {
  const trimmed = raw.trim();
  if (trimmed.length === 0) return null;

  for (const rule of CANONICAL_RULES) {
    if (rule.pattern.test(trimmed)) {
      return { display: rule.display, known: true };
    }
  }

  if (NOISE_PATTERN.test(trimmed)) return null;
  if (FRAGMENT_PATTERN.test(trimmed)) return null;
  if (trimmed.length > MAX_UNKNOWN_LENGTH) return null;

  return { display: trimmed, known: false };
}

/** 技能名 → 用于聚合的稳定 key。 */
export function skillKey(display: string): string {
  return display.toLowerCase().replace(/\s+/g, '');
}

/**
 * 一组技能名 → 归一化 key 集合。
 *
 * 用来判断「简历已经会的技能不要再算缺口」：简历写 Vue3、岗位写 Vue，
 * 归一化后都是 `vue`，不会出现「会 Vue3 不会 Vue」。
 */
export function canonicalKeySet(rawSkills: readonly string[]): Set<string> {
  const keys = new Set<string>();
  for (const raw of rawSkills) {
    const canonical = canonicalizeSkill(raw);
    if (canonical) keys.add(skillKey(canonical.display));
  }
  return keys;
}
