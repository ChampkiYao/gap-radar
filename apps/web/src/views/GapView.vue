<script setup lang="ts">
/**
 * 缺口报告页：选批次 → 生成 → 看排名与建议 → 导出 Markdown。
 *
 * 报告是快照：同批次可重复生成，界面上始终展示最近一次。
 */
import { computed, onMounted, ref } from 'vue';
import { useRoute } from 'vue-router';
import { ElMessage } from 'element-plus';
import type { AnalysisDetail, GapReport, JobBusinessTag, SkillGap, SalaryBucket, Resume, MarketRanking, MarketSkill } from '@gap/shared';
import { JOB_BUSINESS_TAGS, personalizeMarket } from '@gap/shared';
import { fetchAnalyses } from '@/api/analyses';
import { fetchResumes } from '@/api/resumes';
import {
  downloadGapMarkdown,
  fetchGap,
  fetchGlobalGap,
  fetchMarketRanking,
  generateGap,
  regenerateGaps,
} from '@/api/gap';
import type { RegenerateResult } from '@/api/gap';
import { fetchProfileSettings } from '@/api/settings';
import { fetchSalaryDistribution } from '@/api/stats';
import EChart from '@/components/EChart.vue';
import type { EChartsOption } from 'echarts';

const route = useRoute();

const analyses = ref<AnalysisDetail[]>([]);
const selectedId = ref('');
const report = ref<GapReport | null>(null);
const loading = ref(false);
const generating = ref(false);
/** 合并报告加载失败的原因（当前简历没匹配结果时，给明确指引而不是空白）。 */
const loadError = ref('');
/** 岗位方向过滤：空 = 全部；「前端 / 全栈」会拆成多个匹配。 */
const keyword = ref('');
/** 业务方向过滤（广告投放/游戏/中后台…），比标题关键词更贴近目标市场。 */
const businessTags = ref<JobBusinessTag[]>([]);

const selectedAnalysis = computed(() =>
  analyses.value.find((item) => item.id === selectedId.value) ?? null,
);

/** 空状态文案：合并报告没结果时说清楚是「当前简历没匹配」，而不是笼统的「没生成」。 */
const emptyDescription = computed(() => {
  if (selectedId.value !== 'all') return '这个批次还没生成报告';
  return loadError.value || '当前启用简历还没有可用的匹配结果';
});

/** 当前启用的简历（用来把口径说清楚；两份简历同名时补上更新时间区分）。 */
const activeResume = ref<Resume | null>(null);

const resumeScope = computed(() => {
  const resume = activeResume.value;
  if (!resume) return report.value?.resumeName ?? '';

  const updated = new Date(resume.updatedAt);
  if (Number.isNaN(updated.getTime())) return resume.name;
  return `${resume.name} · ${updated.toLocaleDateString('zh-CN', { month: '2-digit', day: '2-digit' })} 更新`;
});

/** 薪资分布（全库，不受报告批次影响）。 */
const salaryBuckets = ref<SalaryBucket[]>([]);

/** 时代技能性价比榜（人工评级参考）。 */
const marketRanking = ref<MarketRanking | null>(null);
const marketNote = computed(() => marketRanking.value?.note ?? '');
const marketVersion = computed(() => marketRanking.value?.version ?? '参考');

/** 榜单视图：默认「对我而言」，可切回纯市场榜做对照。 */
const marketMode = ref<'personal' | 'market'>('personal');
const marketRefreshing = ref(false);
const marketFetchedAt = ref('');

/** 设置页里的目标方向（不等于当前筛选关键词）。 */
const targetDirections = ref('');

/** 简历正文里的熟练度标注（熟练 / 了解），仅用于市场榜打标。 */
const summaryLevels = computed<{ proficient: string[]; basic: string[] }>(() => {
  const markdown = activeResume.value?.summaryMd ?? '';
  const proficient: string[] = [];
  const basic: string[] = [];
  const proficientLabels = new Set(['熟练', '掌握', '精通', '熟悉']);

  for (const line of markdown.split(/\r?\n/)) {
    const match = /^[\s•·*\-]*(熟练|掌握|精通|熟悉|仅了解|初步了解|了解|接触过|看过)\s*[:：]\s*(.+)$/.exec(
      line.trim(),
    );
    if (!match?.[1] || !match[2]) continue;

    const skills = match[2]
      .split(/[、,，;;]/)
      .map((item) => item.trim())
      .filter((item) => item.length > 0);

    (proficientLabels.has(match[1]) ? proficient : basic).push(...skills);
  }

  return { proficient, basic };
});

/** 结构化技能 + 正文「熟练：」行。 */
const proficientSkills = computed(() => [
  ...(activeResume.value?.skills ?? []),
  ...summaryLevels.value.proficient,
]);

const basicSkills = computed(() => summaryLevels.value.basic);

const directionList = computed(() =>
  targetDirections.value
    .split(/[/、,，]/)
    .map((item) => item.trim())
    .filter(Boolean),
);

/** 简历全文（正文 + 项目 + 工作），用来判断某个技能「做过/接触过」，避免误报盲区。 */
const resumeText = computed(() => {
  const resume = activeResume.value;
  if (!resume) return '';

  return [
    resume.summaryMd,
    ...resume.projects.map((project) =>
      [project.name, project.role, project.period, ...project.highlights].join(' '),
    ),
    ...resume.works.map((work) =>
      [work.company, work.role, work.period, ...work.highlights].join(' '),
    ),
  ].join('\n');
});

/** 叠加简历/缺口/方向后的排序。 */
const personalView = computed(() =>
  marketRanking.value
    ? personalizeMarket({
        items: marketRanking.value.items,
        proficient: proficientSkills.value,
        basic: basicSkills.value,
        gapSkills: report.value?.gaps.map((gap) => gap.skill) ?? [],
        directions: directionList.value,
        resumeText: resumeText.value,
      })
    : { items: [], blindSpots: [] },
);

interface MarketRow extends MarketSkill {
  personalScore?: number;
  tags?: string[];
  reasons?: string[];
}

const marketRows = computed<MarketRow[]>(() => {
  if (marketMode.value === 'market') return marketRanking.value?.items.slice(0, 10) ?? [];
  return personalView.value.items.slice(0, 10);
});

const blindSpots = computed(() => personalView.value.blindSpots);

const TAG_TEXT: Record<string, string> = {
  owned: '已具备',
  basic: '仅了解',
  gap: '你的缺口',
  direction: '方向匹配',
};

function tagText(tag: string): string {
  return TAG_TEXT[tag] ?? tag;
}

/** 手动刷新：重拉榜单并按最新简历/缺口重排。 */
async function refreshMarket(): Promise<void> {
  marketRefreshing.value = true;
  try {
    marketRanking.value = await fetchMarketRanking();
    marketFetchedAt.value = new Date().toLocaleTimeString('zh-CN', { hour12: false });
    ElMessage.success('榜单已刷新，已按最新简历和缺口重排');
  } catch (error) {
    ElMessage.error(error instanceof Error ? error.message : '刷新失败');
  } finally {
    marketRefreshing.value = false;
  }
}

/** 缺口频率条形图：取 Top10，横向条形更好读。 */
const gapChartOption = computed<EChartsOption>(() => {
  const top = [...(report.value?.gaps ?? [])].slice(0, 10).reverse();
  return {
    grid: { left: 90, right: 30, top: 10, bottom: 20 },
    xAxis: { type: 'value', name: '出现率 %' },
    yAxis: { type: 'category', data: top.map((gap) => gap.skill) },
    tooltip: { trigger: 'axis', valueFormatter: (value) => `${value}%` },
    series: [
      {
        type: 'bar',
        data: top.map((gap) => Number((gap.rate * 100).toFixed(1))),
        itemStyle: { color: '#5b8ff9', borderRadius: [0, 4, 4, 0] },
        label: { show: true, position: 'right', formatter: '{c}%', fontSize: 11 },
      },
    ],
  };
});

/** 薪资分布柱状图。 */
const salaryChartOption = computed<EChartsOption>(() => ({
  grid: { left: 40, right: 20, top: 20, bottom: 30 },
  xAxis: { type: 'category', data: salaryBuckets.value.map((item) => item.label) },
  yAxis: { type: 'value', name: '岗位数' },
  tooltip: { trigger: 'axis' },
  series: [
    {
      type: 'bar',
      data: salaryBuckets.value.map((item) => item.count),
      itemStyle: { color: '#61ddaa', borderRadius: [4, 4, 0, 0] },
      label: { show: true, position: 'top', fontSize: 11 },
    },
  ],
}));

onMounted(async () => {
  try {
    const settings = await fetchProfileSettings();
    keyword.value = settings.targetDirections;
    targetDirections.value = settings.targetDirections;
  } catch {
    // 没配置方向就按全部岗位
  }

  try {
    const resumes = await fetchResumes();
    activeResume.value = resumes.find((item) => item.isActive) ?? resumes[0] ?? null;
  } catch {
    activeResume.value = null;
  }

  await loadAnalyses();
  try {
    salaryBuckets.value = (await fetchSalaryDistribution()).buckets;
  } catch {
    salaryBuckets.value = [];
  }

  try {
    marketRanking.value = await fetchMarketRanking();
  } catch {
    marketRanking.value = null;
  }
});

async function loadAnalyses(): Promise<void> {
  try {
    analyses.value = await fetchAnalyses();
    const fromQuery = typeof route.query['analysisId'] === 'string' ? route.query['analysisId'] : '';
    // 默认看「全部批次（合并）」：单批次只是快照，容易漏掉后来归档/新增的岗位
    const preferred = fromQuery
      ? analyses.value.find((item) => item.id === fromQuery)
      : undefined;

    selectedId.value = preferred?.id ?? 'all';
    await loadReport(selectedId.value);
  } catch (error) {
    ElMessage.error(error instanceof Error ? error.message : '加载批次失败');
  }
}

async function loadReport(analysisId: string): Promise<void> {
  loading.value = true;
  report.value = null;
  loadError.value = '';
  try {
    report.value =
      analysisId === 'all'
        ? await fetchGlobalGap(keyword.value, businessTags.value)
        : await fetchGap(analysisId);
  } catch (error) {
    // 还没生成过：保持空状态，等用户点按钮；
    // 合并报告没结果时把原因留下来，避免用户以为页面坏了
    report.value = null;
    if (analysisId === 'all') {
      loadError.value = error instanceof Error ? error.message : '合并报告加载失败';
    }
  } finally {
    loading.value = false;
  }
}

async function onSelect(value: string): Promise<void> {
  selectedId.value = value;
  await loadReport(value);
}

async function generate(): Promise<void> {
  if (!selectedId.value) {
    ElMessage.warning('先选一个匹配批次');
    return;
  }

  generating.value = true;
  try {
    report.value =
      selectedId.value === 'all'
        ? await fetchGlobalGap(keyword.value, businessTags.value)
        : await generateGap(selectedId.value, keyword.value, businessTags.value);

    const scope = [
      keyword.value.trim() ? `「${keyword.value.trim()}」` : '',
      businessTags.value.length > 0 ? `业务方向 ${businessTags.value.join('/')}` : '',
    ]
      .filter(Boolean)
      .join(' · ');
    ElMessage.success(
      scope
        ? `已按 ${scope} 重算：${report.value.gaps.length} 个缺口`
        : `报告已生成：${report.value.gaps.length} 个缺口`,
    );
  } catch (error) {
    ElMessage.error(error instanceof Error ? error.message : '生成失败');
  } finally {
    generating.value = false;
  }
}

/** 批量重算。 */
const batchVisible = ref(false);
const batchSelected = ref<string[]>([]);
const batchRunning = ref(false);
const batchResults = ref<RegenerateResult[]>([]);
const batchKeyword = ref('');
const batchTags = ref<JobBusinessTag[]>([]);

const doneAnalyses = computed(() => analyses.value.filter((item) => item.status === 'done'));
const allSelected = computed(
  () => doneAnalyses.value.length > 0 && batchSelected.value.length === doneAnalyses.value.length,
);

function openBatch(): void {
  batchSelected.value = doneAnalyses.value.map((item) => item.id);
  batchResults.value = [];
  batchKeyword.value = keyword.value;
  batchTags.value = [...businessTags.value];
  batchVisible.value = true;
}

function toggleAll(): void {
  batchSelected.value = allSelected.value ? [] : doneAnalyses.value.map((item) => item.id);
}

async function runBatch(): Promise<void> {
  if (batchSelected.value.length === 0) {
    ElMessage.warning('先勾选要重算的批次');
    return;
  }

  batchRunning.value = true;
  batchResults.value = [];

  try {
    const { results } = await regenerateGaps(batchSelected.value, batchKeyword.value, batchTags.value);
    batchResults.value = results;

    const ok = results.filter((item) => item.ok).length;
    ElMessage.success(`重算完成：成功 ${ok} / ${results.length}`);

    if (selectedId.value !== 'all' && batchSelected.value.includes(selectedId.value)) {
      await loadReport(selectedId.value);
    }
  } catch (error) {
    ElMessage.error(error instanceof Error ? error.message : '批量重算失败');
  } finally {
    batchRunning.value = false;
  }
}

async function exportMarkdown(): Promise<void> {
  if (!report.value) return;

  if (report.value.id === 0) {
    ElMessage.warning('合并报告是实时计算的，暂不支持导出；选具体批次可导出');
    return;
  }

  try {
    const text = await downloadGapMarkdown(report.value.id);
    const blob = new Blob([text], { type: 'text/markdown;charset=utf-8' });
    const url = URL.createObjectURL(blob);
    const anchor = document.createElement('a');
    anchor.href = url;
    anchor.download = `gap-report-${report.value.id}.md`;
    anchor.click();
    URL.revokeObjectURL(url);
    ElMessage.success('已导出 Markdown');
  } catch (error) {
    ElMessage.error(error instanceof Error ? error.message : '导出失败');
  }
}

function tierType(tier: SkillGap['tier']): 'danger' | 'warning' | 'info' {
  if (tier === 'P0') return 'danger';
  if (tier === 'P1') return 'warning';
  return 'info';
}

function costText(cost: SkillGap['learnCost']): string {
  return cost === 1 ? '低 · 一周内' : cost === 2 ? '中 · 一个月' : '高 · 几个月';
}

function percent(rate: number): string {
  return `${(rate * 100).toFixed(1)}%`;
}
</script>

<template>
  <section class="page">
    <header class="page-head">
      <h1 class="page-title">缺口报告</h1>
      <el-tag v-if="report" type="success" effect="plain">
        {{ report.gaps.length }} 个缺口 · 算法 {{ report.algoVersion }}
      </el-tag>
      <div class="head-actions">
        <el-select
          :model-value="selectedId"
          placeholder="选择匹配批次"
          class="w-320"
          @update:model-value="(value: string) => onSelect(value)"
        >
          <el-option label="全部批次（合并，当前简历最高分）" value="all" />
          <el-option
            v-for="item in analyses"
            :key="item.id"
            :label="`${new Date(item.createdAt).toLocaleString('zh-CN', { hour12: false })} · ${item.jobCount} 岗 · ${item.status}`"
            :value="item.id"
          />
        </el-select>
        <el-input
          v-model="keyword"
          placeholder="岗位方向：如 前端 / 全栈（留空=全部）"
          clearable
          style="width: 260px"
          @keyup.enter="generate"
        />
        <el-select
          v-model="businessTags"
          multiple
          collapse-tags
          clearable
          placeholder="业务方向（留空=全部）"
          style="width: 200px"
        >
          <el-option v-for="tag in JOB_BUSINESS_TAGS" :key="tag" :label="tag" :value="tag" />
        </el-select>
        <el-button type="primary" :loading="generating" :disabled="!selectedId" @click="generate">
          {{ selectedId === 'all' ? '刷新合并报告' : report ? '重新生成' : '生成报告' }}
        </el-button>
        <el-button v-if="report" @click="exportMarkdown">导出 Markdown</el-button>
        <el-button @click="openBatch">批量重生成</el-button>
      </div>
    </header>

    <el-skeleton v-if="loading" :rows="4" animated />

    <template v-else-if="report">
      <el-card shadow="never" class="summary-card">
        <div class="summary-head">
          <div>
            <div class="summary-label">一句话结论</div>
            <div class="headline">{{ report.summary.headline }}</div>
            <div v-if="report.resumeName" class="summary-scope muted small">
              口径：当前启用简历「{{ resumeScope }}」的匹配结果
            </div>
          </div>
          <div class="summary-stats">
            <div class="stat">
              <span class="stat-value mono-num">{{ report.summary.matchedCount }}</span>
              <span class="stat-label">样本岗位</span>
            </div>
            <div class="stat">
              <span class="stat-value mono-num">{{ report.summary.avgScore }}</span>
              <span class="stat-label">平均匹配分</span>
            </div>
            <div class="stat">
              <span class="stat-value mono-num">${{ report.summary.costUsd.toFixed(4) }}</span>
              <span class="stat-label">匹配花费</span>
            </div>
            <div class="stat">
              <span class="stat-value mono-num">{{ report.gaps.length }}</span>
              <span class="stat-label">缺口技能</span>
            </div>
          </div>
        </div>
      </el-card>

      <el-row :gutter="16" class="charts">
        <el-col :span="14">
          <el-card shadow="never">
            <template #header>缺口频率 Top10</template>
            <EChart :option="gapChartOption" height="320px" />
          </el-card>
        </el-col>
        <el-col :span="10">
          <el-card shadow="never">
            <template #header>薪资分布（全库在库岗位，按下限）</template>
            <EChart :option="salaryChartOption" height="320px" />
          </el-card>
        </el-col>
      </el-row>

      <el-row :gutter="16">
        <el-col :span="16">
          <el-card shadow="never">
            <template #header>
              <div class="card-header">
                <span>缺口排名（按优先级）</span>
                <span class="muted small">优先级 = 覆盖面 50% + 薪资溢价 30% + 省力程度 20%</span>
              </div>
            </template>

            <el-table :data="report.gaps.slice(0, 20)" stripe>
              <el-table-column type="index" label="#" width="50" />
              <el-table-column label="技能" min-width="180">
                <template #default="{ row }: { row: SkillGap }">
                  <span class="skill-name">{{ row.skill }}</span>
                  <el-tooltip
                    v-if="row.transferFrom"
                    :content="`你已有 ${row.transferFrom}，学习成本已按同族技能打折`"
                    placement="top"
                  >
                    <el-tag size="small" type="success" effect="plain" class="transfer-tag">
                      已有 {{ row.transferFrom }}
                    </el-tag>
                  </el-tooltip>
                </template>
              </el-table-column>
              <el-table-column label="出现率" width="150">
                <template #default="{ row }: { row: SkillGap }">
                  <div class="rate-cell">
                    <el-progress
                      :percentage="Math.round(row.rate * 100)"
                      :stroke-width="6"
                      :show-text="false"
                      class="rate-bar"
                    />
                    <span class="mono-num small">{{ percent(row.rate) }}</span>
                  </div>
                </template>
              </el-table-column>
              <el-table-column label="覆盖" width="80" align="center">
                <template #default="{ row }: { row: SkillGap }">
                  <span class="mono-num">{{ row.count }}</span>
                </template>
              </el-table-column>
              <el-table-column label="均薪上限" width="100" align="right">
                <template #default="{ row }: { row: SkillGap }">
                  <span class="mono-num">{{ row.avgSalaryMax === null ? '—' : `${row.avgSalaryMax}K` }}</span>
                </template>
              </el-table-column>
              <el-table-column label="学习成本" width="110">
                <template #default="{ row }: { row: SkillGap }">
                  <span class="small">{{ costText(row.learnCost) }}</span>
                </template>
              </el-table-column>
              <el-table-column label="优先级" width="130" align="center">
                <template #default="{ row }: { row: SkillGap }">
                  <el-tag :type="tierType(row.tier)" effect="dark" size="small" class="tier-tag">
                    {{ row.tier }}
                  </el-tag>
                  <span class="mono-num priority">{{ row.priority }}</span>
                </template>
              </el-table-column>
            </el-table>

            <el-collapse class="explain">
              <el-collapse-item title="这些数字怎么算的？" name="formula">
                <ul class="formula">
                  <li>
                    <b>口径</b>：合并报告只统计「当前启用简历」的匹配结果（换简历后数字跟着变）；
                    选具体批次则按那个批次使用的简历。
                  </li>
                  <li>
                    <b>「了解」不算会</b>：简历里「了解：…」行的技能不算已掌握，
                    JD 硬性要求时仍算缺口；同族迁移折扣只用「熟练：」行的技能。
                  </li>
                  <li>
                    <b>会的不算缺口</b>：简历「熟练」技能归一化后直接从缺口剔除（Vue3 也算 Vue）；
                    没收录进技能表的冷门词，覆盖不足 8 个岗位不参与排名（避免 Babel / Liquid 这类长尾占坑）。
                  </li>
                  <li><b>出现率</b> = 缺这个技能的岗位数 ÷ 成功匹配岗位数。</li>
                  <li><b>薪资溢价</b> = 缺这个技能的岗位平均薪资上限 ÷ 全体平均薪资上限。</li>
                  <li><b>学习成本</b>：1=一周内、2=一个月、3=几个月；来自内置 80 条成本表，表外技能问一次 LLM 并缓存。</li>
                  <li>
                    <b>优先级</b> = 100 × (0.5 × 出现率/50% + 0.3 × 溢价超过部分/50% + 0.2 × 省力得分)
                    × 置信度；置信度 = 覆盖数/5（封顶 1），样本少的技能会被降权。
                  </li>
                  <li>档位：<b>≥55 P0</b>（现在补）、<b>40-55 P1</b>（下月）、<b>&lt;40 P2</b>（了解即可）。</li>
                  <li>技能名已归一化：React Hooks / React Router 都会算进 React；整句描述不计入缺口。</li>
                </ul>
              </el-collapse-item>
            </el-collapse>
          </el-card>
        </el-col>

        <el-col :span="8">
          <el-card shadow="never" class="suggest-card">
            <template #header>补什么最值（Top 3）</template>

            <div v-for="(suggestion, index) in report.suggestions" :key="suggestion.skill" class="suggestion">
              <div class="suggestion-title">
                <span class="rank">{{ index + 1 }}</span>
                <span>{{ suggestion.skill }}</span>
              </div>
              <p class="suggestion-line"><b>为什么</b>{{ suggestion.why }}</p>
              <p class="suggestion-line"><b>怎么做</b>{{ suggestion.how }}</p>
              <p class="suggestion-line muted"><b>预期</b>{{ suggestion.expectedGain }}</p>
            </div>

            <el-empty v-if="report.suggestions.length === 0" description="样本里没有明显缺口" :image-size="70" />
          </el-card>

          <el-card shadow="never" class="market-card">
            <template #header>
              <div class="card-header">
                <span>技能性价比榜</span>
                <span class="muted small">{{ marketVersion }}</span>
              </div>
            </template>

            <div class="market-toolbar">
              <el-radio-group v-model="marketMode" size="small">
                <el-radio-button label="personal">对我而言</el-radio-button>
                <el-radio-button label="market">通用市场</el-radio-button>
              </el-radio-group>
              <el-button
                size="small"
                text
                type="primary"
                :loading="marketRefreshing"
                @click="refreshMarket"
              >
                刷新
              </el-button>
            </div>
            <div class="muted small market-hint">
              {{
                marketMode === 'personal'
                  ? '市场分 × 你的现状：已熟练降权，仅了解 / 你的缺口 / 目标方向加权。'
                  : '纯市场评级，不读你的简历和缺口。'
              }}
              <span v-if="marketFetchedAt">· 上次刷新 {{ marketFetchedAt }}</span>
            </div>

            <div v-for="(item, index) in marketRows" :key="item.skill" class="market-item">
              <div class="market-title">
                <span class="rank">{{ index + 1 }}</span>
                <span class="market-skill">{{ item.skill }}</span>
                <span class="market-score mono-num">
                  {{
                    marketMode === 'personal' && item.personalScore !== undefined
                      ? item.personalScore
                      : item.score
                  }}
                </span>
              </div>
              <div class="market-meta muted small">
                <el-tag
                  v-for="direction in item.directions"
                  :key="direction"
                  size="small"
                  type="info"
                  effect="plain"
                  class="market-tag"
                >
                  {{ direction }}
                </el-tag>
                需求 {{ item.demand }}/5 · 趋势 {{ item.trend }}/5 · 成本
                {{ item.learnCost === 1 ? '低' : item.learnCost === 2 ? '中' : '高' }}
                <template v-if="marketMode === 'personal'">
                  <el-tag
                    v-for="tag in item.tags ?? []"
                    :key="tag"
                    size="small"
                    :type="tag === 'owned' ? 'info' : 'success'"
                    effect="plain"
                    class="market-tag"
                  >
                    {{ tagText(tag) }}
                  </el-tag>
                </template>
              </div>
              <div class="market-note small">
                {{ item.note }}
                <span
                  v-if="marketMode === 'personal' && item.reasons && item.reasons.length > 0"
                  class="market-reason"
                >
                  {{ item.reasons.join('；') }}
                </span>
              </div>
            </div>

            <div v-if="marketMode === 'personal' && blindSpots.length > 0" class="market-blind">
              <div class="section-label">市场看好、你还没纳入的</div>
              <div v-for="item in blindSpots" :key="item.skill" class="market-blind-item">
                <span>{{ item.skill }}</span>
                <span class="mono-num muted">{{ item.score }}</span>
              </div>
              <div class="muted small market-blind-hint">
                这几个没出现在你的熟练 / 了解 / 缺口 / 目标方向里。如果其中有你完全没考虑过的方向，
                可能值得跳出当前路线看一眼——通用榜就是用来对抗信息茧房的。
              </div>
            </div>

            <div v-if="marketMode === 'market' && marketNote" class="muted small market-disclaimer">
              {{ marketNote }}
            </div>
            <el-empty v-if="marketRows.length === 0" description="榜单加载失败，刷新重试" :image-size="60" />
          </el-card>
        </el-col>
      </el-row>
    </template>

    <el-card v-if="!report && !analyses.some((item) => item.status === 'done')" shadow="never">
      <el-empty description="还没有已完成的匹配批次：先去「匹配工作台」跑一轮">
        <router-link to="/analysis">
          <el-button type="primary">去匹配</el-button>
        </router-link>
      </el-empty>
    </el-card>

    <el-card v-else shadow="never">
      <el-empty :description="emptyDescription">
        <el-button type="primary" :loading="generating" :disabled="!selectedId" @click="generate">
          生成缺口报告
        </el-button>
        <p v-if="selectedAnalysis" class="muted small">
          将分析 {{ selectedAnalysis.doneCount }} 条匹配结果，聚合缺失技能并排序。
        </p>
      </el-empty>
    </el-card>

    <el-dialog v-model="batchVisible" title="批量重新生成缺口报告" width="600px">
      <el-alert
        type="info"
        :closable="false"
        show-icon
        title="只统计未归档岗位；学习成本有缓存，重复生成不会重复花钱"
        class="batch-alert"
      />

      <div class="batch-toolbar">
        <el-checkbox :model-value="allSelected" @change="toggleAll">全选</el-checkbox>
        <span class="muted small">共 {{ doneAnalyses.length }} 个已完成批次</span>
      </div>

      <el-input
        v-model="batchKeyword"
        placeholder="岗位方向：如 前端 / 全栈（留空=全部岗位）"
        clearable
        class="batch-keyword"
      />

      <el-select
        v-model="batchTags"
        multiple
        collapse-tags
        clearable
        placeholder="业务方向（留空=全部）"
        style="width: 100%; margin-bottom: 12px"
      >
        <el-option v-for="tag in JOB_BUSINESS_TAGS" :key="tag" :label="tag" :value="tag" />
      </el-select>

      <el-checkbox-group v-model="batchSelected" class="batch-list">
        <el-checkbox
          v-for="item in doneAnalyses"
          :key="item.id"
          :value="item.id"
          class="batch-item"
        >
          {{ new Date(item.createdAt).toLocaleString('zh-CN', { hour12: false }) }} ·
          {{ item.jobCount }} 岗 · {{ item.id }}
        </el-checkbox>
      </el-checkbox-group>

      <div v-if="batchResults.length > 0" class="batch-results">
        <div v-for="item in batchResults" :key="item.analysisId" class="batch-result">
          <el-tag :type="item.ok ? 'success' : 'danger'" size="small" effect="plain">
            {{ item.ok ? '成功' : '失败' }}
          </el-tag>
          <span class="mono-num small">{{ item.analysisId }}</span>
          <span class="muted small">{{ item.ok ? `${item.gaps} 个缺口` : item.error }}</span>
        </div>
      </div>

      <template #footer>
        <el-button @click="batchVisible = false">关闭</el-button>
        <el-button type="primary" :loading="batchRunning" @click="runBatch">
          重新生成选中的 {{ batchSelected.length }} 个
        </el-button>
      </template>
    </el-dialog>
  </section>
</template>

<style scoped>
/* 这个页面的操作区很宽（批次/方向/业务方向/三个按钮）：
   允许换行，标题不许被挤成竖排 */
.page-head {
  flex-wrap: wrap;
  row-gap: 10px;
}

.page-title {
  white-space: nowrap;
  flex: none;
}

.head-actions {
  margin-left: auto;
  display: flex;
  flex-wrap: wrap;
  gap: 8px;
  align-items: center;
}

.w-320 {
  width: 320px;
}

.summary-card {
  margin-bottom: 16px;
}

.charts {
  margin-bottom: 16px;
}

.summary-head {
  display: flex;
  justify-content: space-between;
  gap: 24px;
  flex-wrap: wrap;
}

.summary-label {
  font-size: 12px;
  color: var(--el-text-color-secondary);
  margin-bottom: 6px;
}

.headline {
  font-size: 20px;
  font-weight: 600;
  line-height: 1.5;
  max-width: 620px;
}

.summary-scope {
  margin-top: 6px;
}

.summary-stats {
  display: flex;
  gap: 28px;
  align-items: center;
}

.stat {
  display: flex;
  flex-direction: column;
  align-items: flex-end;
}

.stat-value {
  font-size: 20px;
  font-weight: 600;
}

.stat-label {
  font-size: 12px;
  color: var(--el-text-color-secondary);
}

.card-header {
  display: flex;
  justify-content: space-between;
  align-items: baseline;
}

.skill-name {
  font-weight: 500;
}

.transfer-tag {
  margin-left: 6px;
}

.batch-alert {
  margin-bottom: 10px;
}

.batch-keyword {
  margin-bottom: 8px;
}

.batch-toolbar {
  display: flex;
  align-items: center;
  gap: 12px;
  margin-bottom: 8px;
}

.batch-list {
  display: flex;
  flex-direction: column;
  max-height: 280px;
  overflow: auto;
}

.batch-item {
  margin-right: 0;
}

.batch-results {
  margin-top: 12px;
  border-top: 1px solid var(--el-border-color-lighter);
  padding-top: 8px;
}

.batch-result {
  display: flex;
  align-items: center;
  gap: 8px;
  padding: 3px 0;
}

.rate-cell {
  display: flex;
  align-items: center;
  gap: 8px;
}

.rate-bar {
  flex: 1;
}

.tier-tag {
  margin-right: 6px;
}

.priority {
  font-weight: 600;
}

.explain {
  margin-top: 12px;
}

.formula {
  margin: 0;
  padding-left: 18px;
  font-size: 13px;
  line-height: 1.9;
  color: var(--el-text-color-regular);
}

.suggest-card {
  /* 不再撑满整列：下面还要接「时代技能性价比榜」 */
  height: auto;
}

.market-card {
  margin-top: 16px;
}

.market-item {
  padding: 8px 0;
  border-bottom: 1px dashed var(--el-border-color-lighter);
}

.market-item:last-of-type {
  border-bottom: none;
}

.market-title {
  display: flex;
  align-items: center;
  gap: 8px;
}

.market-skill {
  font-weight: 600;
}

.market-score {
  margin-left: auto;
  font-weight: 600;
  color: var(--el-color-primary);
}

.market-meta {
  margin-top: 4px;
  line-height: 1.7;
}

.market-tag {
  margin-right: 4px;
}

.market-note {
  margin-top: 4px;
  line-height: 1.6;
}

.market-disclaimer {
  margin-top: 10px;
  padding-top: 8px;
  border-top: 1px solid var(--el-border-color-lighter);
  line-height: 1.6;
}

.market-toolbar {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 8px;
  margin-bottom: 4px;
}

.market-hint {
  line-height: 1.6;
  margin-bottom: 6px;
}

.market-reason {
  display: block;
  margin-top: 2px;
  color: var(--el-color-primary);
}

.market-blind {
  margin-top: 12px;
  padding-top: 10px;
  border-top: 1px solid var(--el-border-color-lighter);
}

.market-blind-item {
  display: flex;
  justify-content: space-between;
  gap: 8px;
  padding: 3px 0;
  font-size: 13px;
}

.market-blind-hint {
  margin-top: 6px;
  line-height: 1.6;
}

.suggestion {
  padding: 10px 0;
  border-bottom: 1px dashed var(--el-border-color-lighter);
}

.suggestion:last-child {
  border-bottom: none;
}

.suggestion-title {
  display: flex;
  align-items: center;
  gap: 8px;
  font-weight: 600;
  margin-bottom: 6px;
}

.rank {
  display: inline-flex;
  align-items: center;
  justify-content: center;
  width: 20px;
  height: 20px;
  border-radius: 50%;
  background: var(--el-color-primary);
  color: #fff;
  font-size: 12px;
}

.suggestion-line {
  margin: 0 0 4px;
  font-size: 13px;
  line-height: 1.7;
}

.suggestion-line b {
  margin-right: 6px;
  color: var(--el-text-color-primary);
}

.muted {
  color: var(--el-text-color-secondary);
}

.small {
  font-size: 12px;
}
</style>
