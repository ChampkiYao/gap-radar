/**
 * 数据库行 → API 模型。
 *
 * 集中做四件事：snake_case 转 camelCase、`*_json` 列解析（带兜底）、时间格式统一、
 * 业务标签按派生列还原（带判定依据）。这样路由层只处理「已经干净」的数据。
 */

import type { BusinessTagEvidence, Job, JobBusinessTag } from '@gap/shared';
import { TAG_RULES_VERSION, classifyBusinessTags } from '@gap/shared';
import { decodeTagList, parseStringArray, parseTagEvidence } from './row-utils';

export { parseStringArray } from './row-utils';

/** `jobs` 表的行（只列用得到的列）。 */
export interface JobRow {
  id: number;
  source: string;
  encrypt_job_id: string;
  title: string;
  company: string;
  city: string;
  area: string;
  salary_text: string;
  salary_min: number | null;
  salary_max: number | null;
  salary_months: number;
  experience: string;
  degree: string;
  skills_json: string;
  jd_text: string;
  url: string;
  fetched_at: string;
  /** 岗位级外包人工标记：1=外包，0=非外包，null/undefined=自动。 */
  outsourcing_override?: number | null;
  /** 派生列：`,游戏,AI,` 形式；未回填时为空串。 */
  business_tags?: string;
  /** 派生列：标签判定依据 JSON。 */
  tag_evidence_json?: string;
  /** 派生列：算这行时用的规则版本。 */
  tag_rules_version?: number | null;
}

/** 把一行岗位转成 API 模型。 */
export function mapJobRow(row: JobRow): Job {
  const skills = parseStringArray(row.skills_json);

  // 派生列已按当前规则算过就直接用；没算过（刚采集/老数据）就现算一遍，保证页面不空白
  const upToDate = (row.tag_rules_version ?? 0) === TAG_RULES_VERSION && row.business_tags !== undefined;
  const { tags: heuristicTags, evidence: heuristicEvidence } = upToDate
    ? {
        tags: decodeTagList(row.business_tags ?? ''),
        evidence: parseTagEvidence(row.tag_evidence_json),
      }
    : classifyBusinessTags({ title: row.title, jdText: row.jd_text, skills });

  // 外包：岗位级人工标记优先；没有标记才用关键词启发式
  const override = row.outsourcing_override;
  const outsourcing: Job['outsourcing'] = override === 1 ? 'yes' : override === 0 ? 'no' : 'auto';

  const tags: JobBusinessTag[] = heuristicTags.filter((tag) => tag !== '外包');
  const tagEvidence: BusinessTagEvidence[] = heuristicEvidence.filter((item) => item.tag !== '外包');

  if (outsourcing === 'yes' || (outsourcing === 'auto' && heuristicTags.includes('外包'))) {
    tags.push('外包');
    const keywordEvidence = heuristicEvidence.find((item) => item.tag === '外包');
    tagEvidence.push(
      outsourcing === 'yes'
        ? {
            tag: '外包',
            keyword: '人工标记',
            field: 'manual',
            snippet: '你在岗位详情里把它标记成了外包',
          }
        : (keywordEvidence ?? {
            tag: '外包',
            keyword: '外包',
            field: 'jd',
            snippet: '岗位文字里命中外包相关关键词',
          }),
    );
  }

  return {
    id: row.id,
    source: row.source === 'manual' ? 'manual' : 'boss',
    encryptJobId: row.encrypt_job_id,
    title: row.title,
    company: row.company,
    city: row.city,
    area: row.area,
    salaryText: row.salary_text,
    salaryMin: row.salary_min,
    salaryMax: row.salary_max,
    salaryMonths: row.salary_months,
    experience: row.experience,
    degree: row.degree,
    skills,
    tags,
    tagEvidence,
    outsourcing,
    jdText: row.jd_text,
    url: row.url,
    fetchedAt: row.fetched_at,
  };
}
