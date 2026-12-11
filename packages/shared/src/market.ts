/**
 * 市场技能榜的「对我而言」排序：纯函数，前后端都能用（目前前端算）。
 *
 * 设计原则：个性化只调权重，不隐藏原始市场分；
 * 另外单独产出「盲区」——市场看好、但简历/缺口/目标方向都没沾到的技能，
 * 避免工具只顺着用户现有的想法说。
 */

import type { MarketSkill } from './types';

/** 个性化原因标签。 */
export type MarketPersonalTag = 'owned' | 'basic' | 'gap' | 'direction';

export interface PersonalizedMarketSkill extends MarketSkill {
  /** 叠加个人现状后的分数（0-100）。 */
  personalScore: number;
  tags: MarketPersonalTag[];
  /** 一句话解释为什么加/减分。 */
  reasons: string[];
}

export interface PersonalMarketView {
  items: PersonalizedMarketSkill[];
  /** 市场看好（原始分 ≥ 70）、但你还没沾到的技能。 */
  blindSpots: MarketSkill[];
}

/** 归一化技能名：去括号、去空格/标点、去尾部版本号（vue3 → vue）。 */
function matchKey(raw: string): string {
  return raw
    .toLowerCase()
    .replace(/[（(].*?[)）]/g, '')
    .replace(/[\s._\-/]/g, '')
    .replace(/\d+(\.\d+)*$/, '');
}

/** 一条榜单技能可能命中的 key 集合（主名称 + 别名）。 */
function itemKeys(item: MarketSkill): string[] {
  return [item.skill, ...(item.aliases ?? [])].map(matchKey).filter((key) => key.length > 0);
}

/** 简历/缺口里的某个技能是否命中这条榜单。 */
function hit(item: MarketSkill, skills: readonly string[]): boolean {
  if (skills.length === 0) return false;
  const keys = new Set(itemKeys(item));
  return skills.some((skill) => keys.has(matchKey(skill)));
}

/** 文本里是否提到某个别名（英文加边界，避免 ai 命中 tailwind）。 */
function textMentions(text: string, alias: string): boolean {
  const value = alias.trim();
  if (value.length < 2) return false;

  if (/^[a-z0-9+#.]+$/i.test(value)) {
    const escaped = value.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
    return new RegExp(`(^|[^a-z0-9])${escaped}([^a-z0-9]|$)`, 'i').test(text);
  }
  return text.toLowerCase().includes(value.toLowerCase());
}

function directionHit(item: MarketSkill, directions: readonly string[]): boolean {
  if (directions.length === 0) return false;
  return item.directions.some((tag) =>
    directions.some((target) => tag.includes(target) || target.includes(tag)),
  );
}

const DIMINISH = 0.35;
const BOOST_BASIC = 1.2;
const BOOST_GAP = 1.25;
const BOOST_DIRECTION = 1.1;

/** 叠加个人现状后的排序。 */
export function personalizeMarket(input: {
  items: readonly MarketSkill[];
  proficient: readonly string[];
  basic: readonly string[];
  gapSkills: readonly string[];
  directions: readonly string[];
  /** 简历正文：用来识别「做过/接触过」，避免把已有经历算成盲区。 */
  resumeText?: string;
}): PersonalMarketView {
  const items: PersonalizedMarketSkill[] = [];
  const blindSpots: MarketSkill[] = [];

  for (const item of input.items) {
    const owned = hit(item, input.proficient);
    const basic = hit(item, input.basic);
    const gap = hit(item, input.gapSkills);
    const direction = directionHit(item, input.directions);

    const tags: MarketPersonalTag[] = [];
    const reasons: string[] = [];
    let score = item.score;

    if (owned) {
      score *= DIMINISH;
      tags.push('owned');
      reasons.push('简历里已经熟练，基本可以跳过');
    }
    if (basic) {
      score = Math.min(100, score * BOOST_BASIC);
      tags.push('basic');
      reasons.push('简历只写了「了解」，补齐成本低、边际收益高');
    }
    if (gap) {
      score = Math.min(100, score * BOOST_GAP);
      tags.push('gap');
      reasons.push('出现在你当前的岗位缺口里');
    }
    if (direction) {
      score = Math.min(100, score * BOOST_DIRECTION);
      tags.push('direction');
      reasons.push('和你的目标方向相关');
    }

    items.push({
      ...item,
      personalScore: Math.round(Math.min(100, score) * 10) / 10,
      tags,
      reasons,
    });

    // 盲区：市场分高、没沾到简历/缺口/方向，正文也没提过
    const mentioned =
      input.resumeText !== undefined &&
      (item.aliases ?? []).some((alias) => textMentions(input.resumeText ?? '', alias));

    if (item.score >= 70 && tags.length === 0 && !mentioned) {
      blindSpots.push(item);
    }
  }

  items.sort((a, b) => b.personalScore - a.personalScore || b.score - a.score);
  blindSpots.sort((a, b) => b.score - a.score);

  return { items, blindSpots: blindSpots.slice(0, 5) };
}
