/**
 * 缺口报告导出 Markdown。
 *
 * 纯字符串拼接，不依赖模板引擎：报告结构固定，直接写反而更好读。
 */

import type { GapReport } from '@gap/shared';

/** 学习成本的人类可读标签。 */
function costLabel(cost: 1 | 2 | 3): string {
  return cost === 1 ? '低（一周内）' : cost === 2 ? '中（一个月）' : '高（几个月）';
}

/** 生成完整 Markdown 文本。 */
export function buildGapMarkdown(report: GapReport): string {
  const { summary, gaps, suggestions } = report;
  const lines: string[] = [];

  lines.push('# 求职缺口报告');
  lines.push('');
  lines.push(
    `> 生成于 ${new Date(report.createdAt).toLocaleString('zh-CN', { hour12: false })} · 样本 ${summary.matchedCount}/${summary.jobCount} 个岗位 · 平均匹配分 ${summary.avgScore} · 花费 $${summary.costUsd.toFixed(4)}`,
  );
  lines.push('');
  lines.push('## 一句话结论');
  lines.push('');
  lines.push(`**${summary.headline}**`);
  lines.push('');
  lines.push('## 缺口排名');
  lines.push('');
  lines.push('| # | 技能 | 出现率 | 覆盖岗位 | 平均薪资上限 | 学习成本 | 优先级 | 档位 |');
  lines.push('|---|---|---|---|---|---|---|---|');

  gaps.slice(0, 20).forEach((gap, index) => {
    lines.push(
      `| ${index + 1} | ${gap.skill} | ${(gap.rate * 100).toFixed(1)}% | ${gap.count} | ${
        gap.avgSalaryMax === null ? '—' : `${gap.avgSalaryMax}K`
      } | ${costLabel(gap.learnCost)} | ${gap.priority} | ${gap.tier} |`,
    );
  });

  lines.push('');
  lines.push('## 补什么最值');
  lines.push('');

  suggestions.forEach((suggestion, index) => {
    lines.push(`### ${index + 1}. ${suggestion.skill}`);
    lines.push('');
    lines.push(`- **为什么**：${suggestion.why}`);
    lines.push(`- **怎么做**：${suggestion.how}`);
    lines.push(`- **预期**：${suggestion.expectedGain}`);
    lines.push('');
  });

  lines.push('## 口径说明');
  lines.push('');
  lines.push('- 出现率 = 缺失该技能的岗位数 ÷ 成功匹配岗位数。');
  lines.push(
    '- 优先级 = 100 × (0.5 × 出现率归一 + 0.3 × 薪资溢价归一 + 0.2 × 学习成本省力得分) × 置信度。',
  );
  lines.push('- 置信度 = 覆盖岗位数 ÷ 5（封顶 1）：样本太少的技能会被降权，避免冷门高薪岗位冲榜。');
  lines.push('- 出现率归一：出现率 50% 即满分；薪资溢价归一：高于全体均薪 50% 即满分。');
  lines.push('- 学习成本：1=一周内，2=一个月，3=几个月体系化。');
  lines.push('- 技能名已归一化（React Hooks / React Router → React），整句描述不计入缺口。');
  lines.push('- 数据仅用于个人求职分析。');
  lines.push('');

  return lines.join('\n');
}
