/**
 * 「或」技能处理：JD 写「React 或 Vue」时，会其中一个就不算缺口。
 *
 * 不做全量 NLP：只在同一句话里同时出现「缺口技能 + 已具备技能 + 或/斜杠/任一」
 * 时，判定为并列要求，把缺口技能移除。保守规则，避免误删真正的硬性要求。
 */

export interface OrSkillResolution {
  /** 过滤后的缺口技能。 */
  missingSkills: string[];
  /** 被「或」关系满足掉的技能，以及满足它的已有技能。 */
  resolved: Array<{ skill: string; by: string }>;
}

const OR_MARKERS = /[或/]|任一|至少一种|任选|其中之一/;

function contains(haystack: string, needle: string): boolean {
  const value = needle.trim();
  if (value.length === 0) return false;

  // 纯英文/数字技能加边界，避免 java 命中 javascript
  if (/^[a-z0-9+#.\- ]+$/i.test(value)) {
    const escaped = value.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
    return new RegExp(`(^|[^a-z0-9])${escaped}([^a-z0-9]|$)`, 'i').test(haystack);
  }

  return haystack.toLowerCase().includes(value.toLowerCase());
}

/** 按句切分：中文句号/分号/换行/感叹号。 */
function splitSentences(text: string): string[] {
  return text
    .split(/[。；;\n!?！？]/)
    .map((line) => line.trim())
    .filter((line) => line.length > 0 && line.length <= 200);
}

/**
 * 解析「或」关系。
 *
 * @param jdText JD 正文
 * @param missingSkills LLM 给出的缺口技能
 * @param satisfiedSkills 简历已具备 / 匹配成功的技能
 */
export function resolveOrSkills(input: {
  jdText: string;
  missingSkills: string[];
  satisfiedSkills: string[];
}): OrSkillResolution {
  const sentences = splitSentences(input.jdText);
  const satisfied = input.satisfiedSkills.filter((skill) => skill.trim().length > 0);

  const missingSkills: string[] = [];
  const resolved: Array<{ skill: string; by: string }> = [];

  for (const skill of input.missingSkills) {
    // 模型有时把并列项合成一个词（Webpack/Vite）：拆开看是否命中其一
    const parts = skill
      .split(/[/、]/)
      .map((part) => part.trim())
      .filter((part) => part.length > 0);

    if (parts.length > 1) {
      const hit = parts.find((part) =>
        satisfied.some((owned) => contains(part, owned) || contains(owned, part)),
      );
      if (hit) {
        resolved.push({ skill, by: hit });
        continue;
      }
    }

    const candidates = sentences.filter(
      (sentence) => contains(sentence, skill) && OR_MARKERS.test(sentence),
    );

    let satisfiedBy: string | null = null;
    for (const sentence of candidates) {
      const hit = satisfied.find(
        (owned) => !contains(owned, skill) && !contains(skill, owned) && contains(sentence, owned),
      );
      if (hit) {
        satisfiedBy = hit;
        break;
      }
    }

    if (satisfiedBy) {
      resolved.push({ skill, by: satisfiedBy });
    } else {
      missingSkills.push(skill);
    }
  }

  return { missingSkills, resolved };
}
