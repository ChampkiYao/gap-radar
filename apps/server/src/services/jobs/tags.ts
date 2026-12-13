/**
 * 岗位业务标签的派生存储。
 *
 * 为什么不再在 SQL 里拼 `like '%AI%'`：短关键词会命中 email / detail / maintain，
 * 480 个岗位里 AI 一度被判成 203 个。判定必须在 JS 里做（词边界 + 否定排除 + 分字段加权），
 * 结果落到 `business_tags` / `tag_evidence_json` 两列，筛选直接匹配，页面还能解释「为什么」。
 *
 * 只写派生列，从不改岗位原始数据；规则版本变了就整表重算一次。
 */

import type { JobBusinessTag } from '@gap/shared';
import { TAG_RULES_VERSION, classifyBusinessTags, industryTagOf } from '@gap/shared';
import type { Db } from '../../db/client';
import { encodeTagList, parseIndustry, parseStringArray } from './row-utils';

export { decodeTagList, encodeTagList, parseTagEvidence } from './row-utils';

interface TagSourceRow {
  id: number;
  title: string;
  jd_text: string;
  skills_json: string;
  industry_json: string;
}

/**
 * 算出一行岗位的标签与依据（纯函数，便于单测和回填复用）。
 *
 * 规则判定之上再并入模型行业判定：模型说「游戏」且置信度够，就把「游戏」补进
 * business_tags，筛选才搜得到。行业本身单独存在 industry_json，不被这里覆盖。
 */
export function computeTagPayload(row: {
  title: string;
  jdText: string;
  skillsJson: string;
  industryJson?: string;
}): { businessTags: string; evidenceJson: string; tags: JobBusinessTag[] } {
  const skills = parseStringArray(row.skillsJson);
  const { tags: ruleTags, evidence } = classifyBusinessTags({
    title: row.title,
    jdText: row.jdText,
    skills,
  });

  const llmTag = industryTagOf(parseIndustry(row.industryJson));
  const tags = llmTag && !ruleTags.includes(llmTag) ? [...ruleTags, llmTag] : ruleTags;

  return {
    businessTags: encodeTagList(tags),
    evidenceJson: JSON.stringify(evidence),
    tags,
  };
}

/** 重算单个岗位的派生标签列。 */
export function syncJobTags(db: Db, id: number): void {
  const row = db
    .prepare('select id, title, jd_text, skills_json, industry_json from jobs where id = ?')
    .get(id) as TagSourceRow | undefined;
  if (!row) return;

  const payload = computeTagPayload({
    title: row.title,
    jdText: row.jd_text,
    skillsJson: row.skills_json,
    industryJson: row.industry_json,
  });

  db.prepare(
    `update jobs
        set business_tags = ?, tag_evidence_json = ?, tag_rules_version = ?
      where id = ?`,
  ).run(payload.businessTags, payload.evidenceJson, TAG_RULES_VERSION, id);
}

/** 按 encrypt_job_id 重算（采集/导入/手动新增之后调用，拿不到自增 id 时用）。 */
export function syncJobTagsByEncryptId(db: Db, encryptJobId: string): void {
  const row = db.prepare('select id from jobs where encrypt_job_id = ?').get(encryptJobId) as
    | { id: number }
    | undefined;
  if (row) syncJobTags(db, row.id);
}

/**
 * 规则版本落后于 TAG_RULES_VERSION 的岗位整批重算。
 *
 * 返回重算条数；没变化时是一条 `where ... <> ?` 的查询，开销可忽略，
 * 所以在列表请求前顺手调用即可覆盖新采集的岗位。
 */
export function refreshStaleTags(db: Db): number {
  const rows = db
    .prepare(
      'select id, title, jd_text, skills_json, industry_json from jobs where tag_rules_version <> ? or business_tags is null',
    )
    .all(TAG_RULES_VERSION) as unknown as TagSourceRow[];

  if (rows.length === 0) return 0;

  const update = db.prepare(
    `update jobs
        set business_tags = ?, tag_evidence_json = ?, tag_rules_version = ?
      where id = ?`,
  );

  const apply = db.transaction((batch: TagSourceRow[]) => {
    for (const row of batch) {
      const payload = computeTagPayload({
        title: row.title,
        jdText: row.jd_text,
        skillsJson: row.skills_json,
      });
      update.run(payload.businessTags, payload.evidenceJson, TAG_RULES_VERSION, row.id);
    }
  });

  apply(rows);
  return rows.length;
}
