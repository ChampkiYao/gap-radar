/**
 * 简历技能熟练度：把「了解」和「熟练」区分开。
 *
 * 简历里通常这样写：
 *   熟练：Vue3、Vite、Element Plus
 *   了解：TypeScript、Python 爬虫、Node.js
 *
 * 约定：
 * - 结构化 `resume.skills` 视为「熟练」；
 * - 正文里以「了解 / 仅了解 / 接触过 / 看过」开头的行算「仅了解」；
 * - 冲突时按「仅了解」算（宁可低估，也不要把不熟的技能说成会用）。
 *
 * 「仅了解」有三处影响：
 * 1. 匹配时不放进 matchedSkills；JD 硬性要求时放进 missingSkills；
 * 2. 缺口聚合不复用它给同族技能打「已有」折扣；
 * 3. 缺口报告照常把它算成缺口，不再暗示「已经会了」。
 */

import type { Resume } from '@gap/shared';
import { normalizeSkillName } from '@gap/shared';

export interface ResumeProficiency {
  /** 熟练 / 掌握 / 精通 / 熟悉（结构化技能 + 正文里这些开头的行）。 */
  proficient: string[];
  /** 仅了解 / 接触过 / 看过：不能算已具备。 */
  basic: string[];
  /** 归一化后的 basic，用来快速判断一个技能是不是「仅了解」。 */
  basicKeys: string[];
}

const PROFICIENT_LABELS = new Set(['熟练', '掌握', '精通', '熟悉']);
const BASIC_LABELS = new Set(['仅了解', '初步了解', '了解', '接触过', '看过']);

/** 一行可能形如「•了解：TypeScript、Python 爬虫」或「了解：...」。 */
const LEVEL_LINE = /^(熟练|掌握|精通|熟悉|仅了解|初步了解|了解|接触过|看过)\s*[:：]\s*(.+)$/;

/** 去掉每行开头的项目符号（•、-、*、·）。 */
function stripBullet(line: string): string {
  return line.replace(/^[\s•·*\-—]+/, '').trim();
}

/** 按顿号/逗号/分号拆技能，去掉括号里的补充说明。 */
function splitSkills(raw: string): string[] {
  return raw
    .split(/[、,，;;]/)
    .map((item) => item.replace(/[（(].*?[)）]/g, '').trim())
    .filter((item) => item.length > 0 && item.length <= 30);
}

function dedupe(items: string[]): string[] {
  const seen = new Set<string>();
  const result: string[] = [];
  for (const item of items) {
    const key = normalizeSkillName(item);
    if (seen.has(key)) continue;
    seen.add(key);
    result.push(item);
  }
  return result;
}

/** 解析简历里显式标注的熟练度。 */
export function parseResumeProficiency(resume: Resume): ResumeProficiency {
  const textProficient: string[] = [];
  const basic: string[] = [];

  for (const rawLine of resume.summaryMd.split(/\r?\n/)) {
    const match = LEVEL_LINE.exec(stripBullet(rawLine));
    if (!match?.[1] || !match[2]) continue;

    const skills = splitSkills(match[2]);
    if (BASIC_LABELS.has(match[1])) basic.push(...skills);
    else if (PROFICIENT_LABELS.has(match[1])) textProficient.push(...skills);
  }

  const basicKeys = new Set(basic.map((skill) => normalizeSkillName(skill)));
  const proficient = dedupe([...resume.skills, ...textProficient]).filter(
    (skill) => !basicKeys.has(normalizeSkillName(skill)),
  );

  return { proficient, basic: dedupe(basic), basicKeys: [...basicKeys] };
}

/** 拆成英文/数字 token，用来避免 java 误命中 javascript。 */
function tokens(value: string): string[] {
  return normalizeSkillName(value)
    .split(/[^a-z0-9\u4e00-\u9fa5+#]+/)
    .filter((token) => token.length >= 2);
}

/** 一个技能名是否属于「仅了解」：归一化后相等，或至少一个 token 相同（Node ↔ Node.js）。 */
export function isBasicSkill(skill: string, basicKeys: readonly string[]): boolean {
  const key = normalizeSkillName(skill);
  if (key.length === 0 || basicKeys.length === 0) return false;
  if (basicKeys.includes(key)) return true;

  const skillTokens = new Set(tokens(key));
  if (skillTokens.size === 0) return false;

  return basicKeys.some((basic) => tokens(basic).some((token) => skillTokens.has(token)));
}

/** 技能名是否出现在文本里（英文技能加边界，避免 java 命中 javascript）。 */
function containsSkillText(text: string, skill: string): boolean {
  const key = normalizeSkillName(skill);
  if (key.length === 0) return false;

  if (/^[a-z0-9+#.\- ]+$/.test(key)) {
    const escaped = key.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
    return new RegExp(`(^|[^a-z0-9])${escaped}([^a-z0-9]|$)`, 'i').test(text);
  }

  return text.toLowerCase().includes(key);
}

/**
 * 把「仅了解」但被模型当成已具备的技能移回缺口。
 *
 * @param jdText 旧匹配兜底用：只在 JD 真的提到该技能时才移动，
 *               避免把模型顺手写的无关词算成缺口；新匹配传 undefined 即可。
 */
export function correctMissingSkills(input: {
  missing: string[];
  matched: string[];
  basicKeys: readonly string[];
  jdText?: string;
}): string[] {
  if (input.basicKeys.length === 0) return input.missing;

  const moved = input.matched.filter((skill) => {
    if (!isBasicSkill(skill, input.basicKeys)) return false;
    if (input.jdText === undefined) return true;
    return containsSkillText(input.jdText, skill);
  });

  if (moved.length === 0) return input.missing;

  const result = [...input.missing];
  for (const skill of moved) {
    if (!result.some((item) => normalizeSkillName(item) === normalizeSkillName(skill))) {
      result.push(skill);
    }
  }
  return result;
}
