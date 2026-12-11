/**
 * 单岗匹配编排：缓存 → 调用 → 解析（失败修复一次）→ 写缓存。
 *
 * 为什么把「修复重试」放这里而不是 client：client 只管传输，
 * 是否值得再花一次钱、怎么把错误回灌，是业务决策。
 */

import type { Job, LlmMatch, Resume } from '@gap/shared';
import { PROMPT_VERSION } from '@gap/shared';
import type { Db } from '../../db/client';
import { buildCacheKey, readCache, writeCache } from '../llm/cache';
import { chatJson } from '../llm/client';
import { costOf, totalTokens } from '../llm/cost';
import { buildRepairMessage, parseLlmMatch } from '../llm/parse';
import { buildMatchMessages, computeScore } from '../llm/prompt';
import {
  correctMissingSkills,
  isBasicSkill,
  parseResumeProficiency,
} from '../resume/proficiency';
import type { LlmSettings } from '../settings/store';
import { getGreetingPrompt } from '../settings/store';
import { resolveOrSkills } from './or-skills';

/** 「或」修正：JD 里 React 或 Vue 这类并列要求，会一个就不算缺口。 */
function applyOrFix(match: LlmMatch, satisfiedSkills: string[], jdText: string): LlmMatch {
  const { missingSkills } = resolveOrSkills({
    jdText,
    missingSkills: match.missingSkills,
    satisfiedSkills,
  });

  return missingSkills.length === match.missingSkills.length
    ? match
    : { ...match, missingSkills };
}

/**
 * 熟练度修正：「仅了解」的技能不算已具备。
 *
 * 模型偶尔会把简历里「了解：TypeScript」当成会，放进 matchedSkills；
 * 这里统一移回 missingSkills（prompt 已说明，这层是兜底）。
 */
function applyProficiencyFix(match: LlmMatch, basicKeys: readonly string[]): LlmMatch {
  if (basicKeys.length === 0) return match;

  const missingSkills = correctMissingSkills({
    missing: match.missingSkills,
    matched: match.matchedSkills,
    basicKeys,
  });
  if (missingSkills.length === match.missingSkills.length) return match;

  return {
    ...match,
    matchedSkills: match.matchedSkills.filter((skill) => !isBasicSkill(skill, basicKeys)),
    missingSkills,
  };
}

/** 一次单岗匹配的结果。 */
export interface MatchOutcome {
  match: LlmMatch;
  /** 后端加权后的总分。 */
  score: number;
  tokens: number;
  costUsd: number;
  cached: boolean;
}

/** 简历指纹：内容变了缓存就该失效（学历/城市也算内容，会影响 hard 分）。 */
function resumeFingerprint(resume: Resume): string {
  return JSON.stringify([
    resume.name,
    resume.years,
    resume.degree,
    resume.school,
    resume.major,
    resume.city,
    resume.expectedSalary,
    resume.skills,
    resume.works,
    resume.projects,
    resume.certificates,
    resume.links,
    resume.summaryMd,
  ]);
}

/** 对单个岗位跑一次匹配。 */
export async function matchJob(options: {
  db: Db;
  settings: LlmSettings;
  resume: Resume;
  job: Job;
}): Promise<MatchOutcome> {
  const { db, settings, resume, job } = options;

  // 「仅了解」的技能不算已具备：既不能进 matchedSkills，也不能用来满足「或」关系
  const proficiency = parseResumeProficiency(resume);
  const satisfiedSkills = [...proficiency.proficient];

  // 自定义招呼语风格参与缓存 key：改了偏好，旧结果自动失效
  const greetingPrompt = getGreetingPrompt(db);

  const key = buildCacheKey([
    settings.model,
    PROMPT_VERSION,
    resumeFingerprint(resume),
    greetingPrompt,
    job.jdText,
  ]);

  const cached = readCache(db, key);
  if (cached) {
    const fixed = applyOrFix(
      applyProficiencyFix(cached.match, proficiency.basicKeys),
      [...cached.match.matchedSkills, ...satisfiedSkills],
      job.jdText,
    );
    return {
      match: fixed,
      score: computeScore(fixed.scores),
      tokens: 0,
      costUsd: 0,
      cached: true,
    };
  }

  const messages = buildMatchMessages(resume, job, greetingPrompt);
  const first = await chatJson(settings, messages);

  let parsed: LlmMatch;
  let usage = first.usage;

  try {
    parsed = parseLlmMatch(first.content);
  } catch (error) {
    // 只回灌一次：把「哪里不符合」告诉模型，第二次还错就记失败
    const reason = error instanceof Error ? error.message : '格式错误';
    const second = await chatJson(settings, [
      ...messages,
      { role: 'assistant', content: first.content },
      { role: 'user', content: buildRepairMessage(first.content, reason) },
    ]);
    parsed = parseLlmMatch(second.content);
    usage = {
      promptTokens: usage.promptTokens + second.usage.promptTokens,
      completionTokens: usage.completionTokens + second.usage.completionTokens,
    };
  }

  const tokens = totalTokens(usage);
  // 兜底：模型有时把加分项也塞进 missing，统一剔掉（按小写/去空格比较）
  const bonusKeys = new Set(parsed.bonusSkills.map((skill) => skill.toLowerCase().replace(/\s+/g, '')));
  parsed = {
    ...parsed,
    missingSkills: parsed.missingSkills.filter(
      (skill) => !bonusKeys.has(skill.toLowerCase().replace(/\s+/g, '')),
    ),
  };
  parsed = applyProficiencyFix(parsed, proficiency.basicKeys);
  parsed = applyOrFix(parsed, [...parsed.matchedSkills, ...satisfiedSkills], job.jdText);
  writeCache(db, key, settings.model, parsed, tokens);

  return {
    match: parsed,
    score: computeScore(parsed.scores),
    tokens,
    costUsd: costOf(usage),
    cached: false,
  };
}
