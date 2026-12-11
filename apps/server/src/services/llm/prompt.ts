/**
 * Prompt 拼接：system 写死评分口径，user 只放「简历 + 岗位」两段素材。
 *
 * 关键设计：让模型只给四项子分，不给总分。
 * 总分由后端按 SCORE_WEIGHTS 算，这样改权重不用重新烧 token，结果也能单测。
 */

import type { Job, Resume, SubScores } from '@gap/shared';
import { SCORE_WEIGHTS } from '@gap/shared';
import { parseResumeProficiency } from '../resume/proficiency';
import type { ChatMessage } from './client';

/** 简历文本截断上限：太长会显著推高成本，且超出模型注意力有效区间。 */
const RESUME_LIMIT = 1600;

/** JD 截断上限：保留职责与要求主体。 */
const JD_LIMIT = 3000;

/** system prompt：评分锚点必须写清楚，否则四次子分口径会漂。 */
export function buildSystemPrompt(): string {
  return `你是资深技术招聘官，负责评估候选人简历与岗位 JD 的匹配度。

请只输出一个 JSON 对象，字段如下：
{
  "scores": { "skill": 0-100, "experience": 0-100, "business": 0-100, "hard": 0-100 },
  "matchedSkills": ["简历具备且 JD 要求的技能"],
  "missingSkills": ["JD 硬性要求但简历没有体现的技能"],
  "bonusSkills": ["JD 标注加分/优先/了解即可/非必须的技能，不算缺口"],
  "verdict": "一句话结论（不超过 40 字）",
  "pros": ["优势，最多 3 条"],
  "cons": ["劣势，最多 3 条"],
  "advice": "给候选人的一句具体建议（不超过 60 字）",
  "greeting": "给 HR 的开口招呼语（不超过 80 字）"
}

四项子分的判定口径（严格按此打分）：
1. skill（权重 ${Math.round(SCORE_WEIGHTS.skill * 100)}%）：JD 要求的核心技能覆盖率。
   90-100 核心技能全覆盖且有深度；75-89 覆盖主要技能；60-74 覆盖一半；40-59 明显缺口；0-39 基本不匹配。
2. experience（权重 ${Math.round(SCORE_WEIGHTS.experience * 100)}%）：年限与岗位要求区间的贴合度。
   落在要求区间内给 85-100；差 1 年给 60-84；差 2 年以上给 20-59。
3. business（权重 ${Math.round(SCORE_WEIGHTS.business * 100)}%）：行业与业务形态相似度。
   同行业同业务 85+；相邻业务 60-84；跨行业 30-59。
4. hard（权重 ${Math.round(SCORE_WEIGHTS.hard * 100)}%）：学历、城市、硬门槛。
   全部满足 90-100；学历差一档 50-70；硬门槛不满足（如要求本地/证书）不超过 40。

规则：
- 技能名统一用 JD 里的原始写法（JD 写 Vue3 就别写 Vue.js）。
- 简历里区分「熟练」和「仅了解」：【熟练技能】才算已具备；【仅了解】不算掌握，
  不要放进 matchedSkills；JD 硬性要求这类技能时放进 missingSkills，并在 cons 里注明「仅了解」。
  写 pros/advice 时也不要说成「熟练 / 掌握」，只能说「了解 / 有接触」。
- 严格区分「硬性要求」和「加分项」：JD 里出现「加分 / 优先 / 了解即可 / 非必须 / 有更好」的技能放进 bonusSkills，
  不要放进 missingSkills；missingSkills 只写硬性要求里缺的。
- missingSkills 只写 JD 明确要求、简历确实没有的；不要脑补。
- greeting 是给 HR 的第一句话：一句问候 + 一个和岗位最相关的经历/技能 + 表达意向；
  口语化、不卑不亢，不编造简历里没有的经历，不要出现「简历」「JD」这类词。
- 只输出 JSON，不要 markdown 代码块，不要解释。`;
}

/** 把简历压缩成给模型看的文本。 */
function renderResume(resume: Resume): string {
  const projectLines = resume.projects
    .map((project) => {
      const highlights = project.highlights.slice(0, 4).join('；');
      return `- ${project.name}（${project.role}，${project.period}）：${highlights}`;
    })
    .join('\n');

  const proficiency = parseResumeProficiency(resume);

  const text = [
    `【姓名】${resume.name}`,
    `【年限】${resume.years ?? '未知'} 年`,
    `【学历】${resume.degree || '未填写'}${resume.school ? `（${resume.school}${resume.major ? ` · ${resume.major}` : ''}）` : ''}`,
    `【城市】${resume.city || '未填写'}`,
    `【期望薪资】${resume.expectedSalary || '未填写'}`,
    `【熟练技能】${proficiency.proficient.join('、') || '未填写'}`,
    proficiency.basic.length > 0
      ? `【仅了解（不算掌握，不要当作已具备）】${proficiency.basic.join('、')}`
      : '',
    resume.works.length > 0
      ? `【工作经历】\n${resume.works
          .slice(0, 4)
          .map(
            (work) =>
              `- ${work.company}（${work.role}，${work.period}）：${work.highlights.slice(0, 3).join('；')}`,
          )
          .join('\n')}`
      : '',
    resume.certificates.length > 0 ? `【证书】${resume.certificates.join('、')}` : '',
    resume.links.length > 0 ? `【链接】${resume.links.join(' ')}` : '',
    projectLines ? `【项目】\n${projectLines}` : '',
    `【自我介绍】\n${resume.summaryMd}`,
  ]
    .filter(Boolean)
    .join('\n');

  return text.slice(0, RESUME_LIMIT);
}

/** 把岗位压缩成给模型看的文本。 */
function renderJob(job: Job): string {
  const jd = job.jdText.slice(0, JD_LIMIT);
  return [
    `【岗位】${job.title}`,
    `【公司】${job.company}（${job.city}${job.area ? `·${job.area}` : ''}）`,
    `【薪资】${job.salaryText || '未标'} | 【经验】${job.experience || '不限'} | 【学历】${job.degree || '不限'}`,
    `【技能标签】${job.skills.join('、') || '无'}`,
    `【JD 正文】\n${jd}`,
  ].join('\n');
}

/** 组装一次匹配的完整消息；`extraInstruction` 是用户在设置页写的招呼语偏好。 */
export function buildMatchMessages(
  resume: Resume,
  job: Job,
  extraInstruction = '',
): ChatMessage[] {
  const extra = extraInstruction.trim();

  return [
    {
      role: 'system',
      content: buildSystemPrompt() + (extra ? `\n\n招呼语的额外要求（候选人偏好，优先遵守）：\n${extra}` : ''),
    },
    {
      role: 'user',
      content: `请评估以下候选人与岗位的匹配度。\n\n===== 简历 =====\n${renderResume(resume)}\n\n===== 岗位 =====\n${renderJob(job)}`,
    },
  ];
}

/** 把四项子分按权重合成 0-100 总分（保留 1 位小数）。 */
export function computeScore(scores: SubScores): number {
  const total =
    scores.skill * SCORE_WEIGHTS.skill +
    scores.experience * SCORE_WEIGHTS.experience +
    scores.business * SCORE_WEIGHTS.business +
    scores.hard * SCORE_WEIGHTS.hard;

  return Math.round(total * 10) / 10;
}
