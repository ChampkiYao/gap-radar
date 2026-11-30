/**
 * ATS 模拟检测：不调用模型，纯规则，免费且即时。
 *
 * 检查两件事：
 * 1. 关键词覆盖（岗位技能是否出现在简历文本里）；
 * 2. 简历结构（联系方式/技能/经历/摘要），对应 ATS 解析时会丢分的项。
 */

import type { AtsReport, Job, Resume } from '@gap/shared';
import type { Db } from '../../db/client';
import { badRequest, notFound } from '../../lib/errors';
import { getJob } from '../jobs/query';
import { getResume } from '../resume/store';

function resumeText(resume: Resume): string {
  return [
    resume.name,
    resume.summaryMd,
    resume.skills.join(' '),
    ...resume.works.map(
      (work) =>
        `${work.company} ${work.role} ${work.period} ${work.highlights.join(' ')}`,
    ),
    ...resume.projects.map(
      (project) =>
        `${project.name} ${project.role} ${project.period} ${project.highlights.join(' ')}`,
    ),
    ...resume.certificates,
  ]
    .join('\n')
    .toLowerCase();
}

export function buildAtsReport(job: Job, resume: Resume): AtsReport {
  const text = resumeText(resume);

  // 关键词：岗位技能 + 标题里的英文/技术词
  const titleWords = job.title
    .split(/[\s/、,，()（）]+/)
    .map((word) => word.trim())
    .filter((word) => word.length >= 2);
  const keywords = [...new Set([...job.skills, ...titleWords])].slice(0, 30);

  const matchedKeywords = keywords.filter((keyword) => text.includes(keyword.toLowerCase()));
  const missingKeywords = keywords.filter((keyword) => !text.includes(keyword.toLowerCase()));
  const coverage = keywords.length > 0 ? matchedKeywords.length / keywords.length : 1;

  const checks: AtsReport['checks'] = [
    {
      name: '联系方式',
      pass: resume.phone.trim().length > 0 || resume.email.trim().length > 0,
      detail: resume.phone || resume.email ? '已填写手机或邮箱' : 'ATS 解析不到联系方式会被扣分',
    },
    {
      name: '技能清单',
      pass: resume.skills.length >= 5,
      detail: `当前 ${resume.skills.length} 个技能，建议至少 5 个与岗位相关`,
    },
    {
      name: '工作经历',
      pass: resume.works.length > 0,
      detail: resume.works.length > 0 ? `已填写 ${resume.works.length} 段` : '缺少工作经历，ATS 无法解析',
    },
    {
      name: '经历要点',
      pass: resume.works.some((work) => work.highlights.length > 0) || resume.projects.some((project) => project.highlights.length > 0),
      detail: '每条经历至少一条要点，便于关键词命中',
    },
    {
      name: '个人摘要',
      pass: resume.summaryMd.trim().length >= 80,
      detail: `当前摘要 ${resume.summaryMd.trim().length} 字，建议 80 字以上`,
    },
    {
      name: '教育信息',
      pass: resume.degree.trim().length > 0,
      detail: resume.degree ? `学历：${resume.degree}` : '缺少学历，部分 ATS 会直接过滤',
    },
  ];

  const checkRatio = checks.filter((check) => check.pass).length / checks.length;
  const score = Math.round(coverage * 70 + checkRatio * 30);
  const verdict = score >= 75 ? 'pass' : score >= 55 ? 'borderline' : 'fail';

  const tips: string[] = [];
  if (missingKeywords.length > 0) {
    tips.push(`把岗位关键词补进「技能」或经历描述：${missingKeywords.slice(0, 6).join('、')}`);
  }
  for (const check of checks) {
    if (!check.pass) tips.push(`${check.name}：${check.detail}`);
  }
  if (tips.length === 0) tips.push('关键词与结构都不错，可以直接投');

  return { score, verdict, matchedKeywords, missingKeywords, checks, tips };
}

export function atsReportFor(db: Db, jobId: number, resumeId: string): AtsReport {
  const job = getJob(db, jobId);
  if (!job) throw notFound(`岗位 ${jobId} 不存在`);
  const resume = getResume(db, resumeId);
  if (!resume) throw notFound(`简历 ${resumeId} 不存在`);
  if (resume.summaryMd.trim().length === 0 && resume.skills.length === 0) {
    throw badRequest('简历太空，先填技能和简介再检测');
  }

  return buildAtsReport(job, resume);
}
