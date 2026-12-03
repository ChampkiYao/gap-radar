<script setup lang="ts">
/**
 * 匹配工作台：选简历 → 起批次 → 轮询进度 → 看结果。
 *
 * 轮询而不是 WebSocket：进度一秒一次、数据结构简单，
 * 轮询在本地单机场景更省事，也不会因为断网留下半开连接。
 */
import { computed, onMounted, onUnmounted, ref } from 'vue';
import { useRouter } from 'vue-router';
import { ElMessage, ElMessageBox } from 'element-plus';
import type {
  AnalysisDetail,
  CounterfactualResult,
  MatchListItem,
  Resume,
  ResumeTailorResult,
} from '@gap/shared';
import type { EChartsOption } from 'echarts';
import EChart from '@/components/EChart.vue';
import {
  cancelAnalysis,
  createAnalysis,
  deleteAnalysis,
  fetchAnalyses,
  fetchAnalysis,
  fetchCounterfactual,
  fetchMatches,
  generateGreeting,
  resumeAnalysis,
} from '@/api/analyses';
import { fetchResumes, tailorResume } from '@/api/resumes';
import { fetchProfileSettings } from '@/api/settings';
import { fetchJobs } from '@/api/jobs';

const resumes = ref<Resume[]>([]);
const history = ref<AnalysisDetail[]>([]);

/** 单岗/小批次是「匹配这个岗位看看」的试算，默认不挂到工作台，避免只剩 1 条结果。 */
const MIN_BATCH_JOBS = 5;
const selectedResumeId = ref('');
const onlyUnmatched = ref(true);
const unmatchedCount = ref(0);
/** 求职方向：匹配时只跑该方向的岗位，避免给后端岗白花钱。 */
const direction = ref('');
const onlyDirection = ref(true);
const concurrency = ref(3);
const starting = ref(false);
const resuming = ref(false);

const current = ref<AnalysisDetail | null>(null);
const items = ref<MatchListItem[]>([]);
const selectedMatch = ref<MatchListItem | null>(null);
const regenerating = ref(false);

/** 简历针对性改写。 */
const tailorVisible = ref(false);
const tailorLoading = ref(false);
const tailorResult = ref<ResumeTailorResult | null>(null);

async function openTailor(): Promise<void> {
  const analysis = current.value;
  const match = selectedMatch.value;
  if (!analysis || !match) return;

  tailorVisible.value = true;
  tailorLoading.value = true;
  tailorResult.value = null;

  try {
    tailorResult.value = await tailorResume(analysis.resumeId, match.job.id);
  } catch (error) {
    ElMessage.error(error instanceof Error ? error.message : '简历改写失败');
  } finally {
    tailorLoading.value = false;
  }
}

async function copyTailor(): Promise<void> {
  const result = tailorResult.value;
  if (!result) return;

  const text = [result.summary, '', ...result.bullets.map((item) => `- ${item}`)].join('\n');

  try {
    await navigator.clipboard.writeText(text);
    ElMessage.success('已复制摘要和要点');
  } catch {
    ElMessage.error('复制失败，请手动选中');
  }
}

/** 反事实模拟：补技能后的分数。 */
const counterVisible = ref(false);
const counterLoading = ref(false);
const counter = ref<CounterfactualResult | null>(null);

async function openCounter(): Promise<void> {
  const analysis = current.value;
  const match = selectedMatch.value;
  if (!analysis || !match) return;

  counterVisible.value = true;
  counterLoading.value = true;
  counter.value = null;

  try {
    counter.value = await fetchCounterfactual(analysis.id, match.job.id);
  } catch (error) {
    ElMessage.error(error instanceof Error ? error.message : '模拟失败');
  } finally {
    counterLoading.value = false;
  }
}

function learnCostText(cost: number): string {
  if (cost === 1) return '约 1 周';
  if (cost === 2) return '约 1 个月';
  return '约 3 个月';
}

/** 用招呼语专用温度重新生成。 */
async function regenerateGreeting(): Promise<void> {
  const match = selectedMatch.value;
  const analysis = current.value;
  if (!match || !analysis) return;

  regenerating.value = true;
  try {
    const result = await generateGreeting(analysis.id, match.job.id);
    match.greeting = result.greeting;

    const hit = items.value.find((item) => item.job.id === match.job.id);
    if (hit) hit.greeting = result.greeting;

    ElMessage.success(`招呼语已生成（${result.tokens} tokens）`);
  } catch (error) {
    ElMessage.error(error instanceof Error ? error.message : '生成失败');
  } finally {
    regenerating.value = false;
  }
}
const dialogVisible = ref(false);

let timer: number | null = null;

const router = useRouter();

const running = computed(
  () => current.value?.status === 'running' || current.value?.status === 'pending',
);

const percent = computed(() => {
  const detail = current.value;
  if (!detail || detail.jobCount === 0) return 0;
  return Math.min(Math.round(((detail.doneCount + detail.failedCount) / detail.jobCount) * 100), 100);
});

const costText = computed(() => `$${(current.value?.costUsd ?? 0).toFixed(4)}`);

/** 分数-薪资散点：一眼看出「钱多分低」和「分高钱少」的分布。 */
const scatterOption = computed<EChartsOption>(() => {
  const points = items.value
    .filter((item) => item.job.salaryMax !== null)
    .map((item) => [item.job.salaryMax ?? 0, item.score, item.job.title] as const);

  return {
    grid: { left: 50, right: 30, top: 24, bottom: 40 },
    xAxis: { type: 'value', name: '月薪上限 K', min: 0 },
    yAxis: { type: 'value', name: '匹配分', min: 0, max: 100 },
    tooltip: {
      trigger: 'item',
      formatter: (params) => {
        if (typeof params !== 'object' || params === null) return '';
        const value = (params as { value?: unknown }).value;
        if (!Array.isArray(value)) return '';
        return `${String(value[2])}<br/>薪资 ${String(value[0])}K · 分数 ${String(value[1])}`;
      },
    },
    series: [
      {
        type: 'scatter',
        symbolSize: 10,
        data: points.map((point) => [point[0], point[1], point[2]]),
        itemStyle: { color: '#5b8ff9', opacity: 0.75 },
      },
    ],
  };
});

onMounted(async () => {
  await loadResumes();
  await loadHistory();
  void loadUnmatched();

  try {
    direction.value = (await fetchProfileSettings()).targetDirections;
  } catch {
    direction.value = '';
  }
});

onUnmounted(stopPolling);

async function loadResumes(): Promise<void> {
  try {
    resumes.value = await fetchResumes();
    const preferred = resumes.value.find((item) => item.isActive) ?? resumes.value[0];
    selectedResumeId.value = preferred?.id ?? '';
  } catch (error) {
    ElMessage.error(error instanceof Error ? error.message : '加载简历失败');
  }
}

async function loadHistory(): Promise<void> {
  try {
    history.value = await fetchAnalyses();
    const preferred =
      history.value.find((item) => item.jobCount >= MIN_BATCH_JOBS) ?? history.value[0];
    if (preferred) {
      await attach(preferred.id);
      if (preferred.status === 'running' || preferred.status === 'pending') startPolling();
      else items.value = (await fetchMatches(preferred.id)).items;
    }
  } catch {
    // 历史加载失败不影响开新批次
  }
}

async function attach(id: string): Promise<void> {
  current.value = await fetchAnalysis(id);
}

/** 拉一下「还没匹配过的岗位」有多少，给用户一个明确的下一步。 */
async function loadUnmatched(): Promise<void> {
  try {
    const page = await fetchJobs({
      onlyUnmatched: true,
      page: 1,
      pageSize: 1,
      sort: 'fetched_desc',
    });
    unmatchedCount.value = page.total;
  } catch {
    // 统计失败不影响主流程
  }
}

async function start(): Promise<void> {
  if (!selectedResumeId.value) {
    ElMessage.warning('先到「简历」页填一份并保存');
    return;
  }

  starting.value = true;
  try {
    const firstDirection = direction.value.split(/[/、,，]/)[0]?.trim() ?? '';

    const created = await createAnalysis({
      resumeId: selectedResumeId.value,
      onlyUnmatched: onlyUnmatched.value,
      concurrency: concurrency.value,
      ...(onlyDirection.value && firstDirection ? { filter: { q: firstDirection } } : {}),
    });

    items.value = [];
    await attach(created.analysisId);
    startPolling();
    void loadUnmatched();
    ElMessage.success(`已开始匹配 ${created.jobCount} 个岗位`);
  } catch (error) {
    ElMessage.error(error instanceof Error ? error.message : '启动失败');
  } finally {
    starting.value = false;
  }
}

const remainingCount = computed(() =>
  current.value
    ? Math.max(current.value.jobCount - current.value.doneCount - current.value.failedCount, 0)
    : 0,
);

/** 继续已暂停的批次：已跑过的命中缓存，基本只补剩下的。 */
async function resumeCurrent(): Promise<void> {
  if (!current.value || current.value.status !== 'paused') return;

  resuming.value = true;
  try {
    await resumeAnalysis(current.value.id, concurrency.value);
    await attach(current.value.id);
    startPolling();
    ElMessage.success('已继续，跑过的会走缓存');
  } catch (error) {
    ElMessage.error(error instanceof Error ? error.message : '继续失败');
  } finally {
    resuming.value = false;
  }
}

function startPolling(): void {
  stopPolling();
  timer = window.setInterval(() => {
    void poll();
  }, 1500);
  void poll();
}

function stopPolling(): void {
  if (timer !== null) {
    window.clearInterval(timer);
    timer = null;
  }
}

async function poll(): Promise<void> {
  if (!current.value) return;
  try {
    const detail = await fetchAnalysis(current.value.id);
    current.value = detail;

    if (detail.status !== 'running' && detail.status !== 'pending') {
      stopPolling();
      items.value = (await fetchMatches(detail.id)).items;
      await loadHistoryQuietly();
    }
  } catch {
    stopPolling();
  }
}

async function loadHistoryQuietly(): Promise<void> {
  try {
    history.value = await fetchAnalyses();
  } catch {
    // 忽略
  }
}

async function cancel(): Promise<void> {
  if (!current.value) return;
  try {
    await cancelAnalysis(current.value.id);
    ElMessage.success('已请求取消，进行中的岗位会跑完');
  } catch (error) {
    ElMessage.error(error instanceof Error ? error.message : '取消失败');
  }
}

async function switchAnalysis(id: string): Promise<void> {
  try {
    stopPolling();
    await attach(id);
    items.value = (await fetchMatches(id)).items;
    if (running.value) startPolling();
  } catch (error) {
    ElMessage.error(error instanceof Error ? error.message : '加载失败');
  }
}

/** 删除当前批次（连带结果），需要二次确认。 */
async function removeAnalysis(): Promise<void> {
  if (!current.value) return;

  try {
    await ElMessageBox.confirm(
      `删除批次 ${current.value.id} 及其 ${current.value.doneCount} 条匹配结果？此操作不可恢复。`,
      '确认删除',
      { type: 'warning', confirmButtonText: '删除', cancelButtonText: '取消' },
    );
  } catch {
    return;
  }

  try {
    await deleteAnalysis(current.value.id);
    stopPolling();
    current.value = null;
    items.value = [];
    ElMessage.success('已删除');
    await loadHistoryQuietly();
  } catch (error) {
    ElMessage.error(error instanceof Error ? error.message : '删除失败');
  }
}

function openMatch(match: MatchListItem): void {
  selectedMatch.value = match;
  dialogVisible.value = true;
}

/** 跳到缺口报告页，并带上当前批次 id。 */
function goGap(): void {
  if (!current.value) return;
  void router.push({ path: '/gap', query: { analysisId: current.value.id } });
}

/** 复制招呼语到剪贴板。 */
async function copyGreeting(): Promise<void> {
  const text = selectedMatch.value?.greeting;
  if (!text) return;

  try {
    await navigator.clipboard.writeText(text);
    ElMessage.success('招呼语已复制，去 BOSS 粘贴给 HR');
  } catch {
    ElMessage.error('复制失败，请手动选中复制');
  }
}

function formatEta(seconds: number | null): string {
  if (seconds === null) return '—';
  if (seconds < 60) return `${seconds} 秒`;
  return `${Math.round(seconds / 60)} 分钟`;
}

function statusType(status: AnalysisDetail['status']): 'success' | 'warning' | 'danger' | 'info' | 'primary' {
  if (status === 'done') return 'success';
  if (status === 'running' || status === 'pending') return 'primary';
  if (status === 'failed') return 'danger';
  if (status === 'cancelled') return 'warning';
  return 'info';
}

function statusText(status: AnalysisDetail['status']): string {
  const map: Record<AnalysisDetail['status'], string> = {
    pending: '排队中',
    running: '进行中',
    paused: '已暂停',
    done: '已完成',
    failed: '失败',
    cancelled: '已取消',
  };
  return map[status];
}
</script>

<template>
  <section class="page">
    <header class="page-head">
      <h1 class="page-title">匹配工作台</h1>
      <el-tag v-if="current" :type="statusType(current.status)" effect="plain">
        {{ statusText(current.status) }}
      </el-tag>
    </header>

    <el-card shadow="never" class="control-card">
      <div class="controls">
        <el-select v-model="selectedResumeId" placeholder="选择简历" class="w-240">
          <el-option
            v-for="resume in resumes"
            :key="resume.id"
            :label="`${resume.name}${resume.isActive ? '（当前）' : ''}`"
            :value="resume.id"
          />
        </el-select>

        <el-checkbox v-model="onlyUnmatched">
          只匹配没匹配过的岗位（剩 {{ unmatchedCount }} 个）
        </el-checkbox>
        <el-checkbox v-if="direction" v-model="onlyDirection">
          只匹配「{{ direction }}」方向
        </el-checkbox>
        <span class="muted small">
          分析是快照：新采集的岗位不会自动进旧批次，勾上这个再点「开始匹配」即可。
        </span>

        <el-select v-model="concurrency" class="w-130">
          <el-option :value="1" label="并发 1（稳）" />
          <el-option :value="2" label="并发 2" />
          <el-option :value="3" label="并发 3（快）" />
        </el-select>
        <span class="muted small">并发越高越快，但更容易被限流；报 429 就降到 2 或 1</span>

        <el-button type="primary" :loading="starting" :disabled="running" @click="start">
          开始匹配
        </el-button>

        <el-select
          v-if="history.length > 0"
          :model-value="current?.id"
          placeholder="历史批次"
          class="w-240 history"
          @update:model-value="(value: string) => switchAnalysis(value)"
        >
          <el-option
            v-for="item in history"
            :key="item.id"
            :label="`${new Date(item.createdAt).toLocaleString('zh-CN', { hour12: false })} · ${statusText(item.status)} · ${item.jobCount} 岗${item.jobCount < MIN_BATCH_JOBS ? '（试算）' : ''}`"
            :value="item.id"
          />
        </el-select>
      </div>
    </el-card>

    <el-card v-if="current" shadow="never" class="progress-card">
      <div class="progress-head">
        <div>
          <span class="mono-num done">{{ current.doneCount }}</span>
          <span class="muted"> / {{ current.jobCount }} 已完成</span>
          <span v-if="current.failedCount > 0" class="failed">· 失败 {{ current.failedCount }}</span>
        </div>
        <div class="progress-stats">
          <span>tokens <b class="mono-num">{{ current.costTokens }}</b></span>
          <span>花费 <b class="mono-num">{{ costText }}</b></span>
          <span>最高分 <b class="mono-num">{{ current.topScore?.toFixed(0) ?? '—' }}</b></span>
          <span v-if="running">预计剩余 <b class="mono-num">{{ formatEta(current.etaSeconds) }}</b></span>
        </div>
      </div>

      <el-progress :percentage="percent" :status="running ? undefined : 'success'" :stroke-width="10" />

      <div class="progress-foot">
        <span class="muted small">
          批次 {{ current.id }} · {{ current.model }} · prompt {{ current.promptVersion }}
        </span>
        <el-button
          v-if="current.status === 'paused'"
          type="primary"
          :loading="resuming"
          @click="resumeCurrent"
        >
          继续匹配（剩 {{ remainingCount }}）
        </el-button>
        <el-button v-if="current.status === 'done' && current.doneCount > 0" text type="primary" @click="goGap">
          查看缺口报告
        </el-button>
        <el-button v-if="!running" text type="danger" @click="removeAnalysis">删除批次</el-button>
        <el-button v-if="running" text type="danger" @click="cancel">取消</el-button>
      </div>

      <el-alert
        v-if="current.error"
        :title="current.error"
        type="warning"
        show-icon
        :closable="false"
        class="error-alert"
      />
    </el-card>

    <el-card shadow="never" class="result-card">
      <template #header>
        <div class="result-header">
          <span>匹配结果</span>
          <span class="muted small">点击行查看详情 · 按分数排序</span>
        </div>
      </template>

      <el-empty v-if="items.length === 0" description="还没有结果：先选简历点「开始匹配」" :image-size="90" />

      <el-table v-else :data="items" stripe @row-click="openMatch">
        <el-table-column label="分数" width="80" align="center">
          <template #default="{ row }: { row: MatchListItem }">
            <el-tag :type="row.score >= 80 ? 'success' : row.score >= 60 ? 'primary' : 'info'" effect="light">
              {{ row.score.toFixed(0) }}
            </el-tag>
          </template>
        </el-table-column>

        <el-table-column label="岗位 / 公司" min-width="260">
          <template #default="{ row }: { row: MatchListItem }">
            <div class="job-title">{{ row.job.title }}</div>
            <div class="job-meta">{{ row.job.company }} · {{ row.job.city }} · {{ row.job.salaryText }}</div>
          </template>
        </el-table-column>

        <el-table-column label="缺口技能" min-width="220">
          <template #default="{ row }: { row: MatchListItem }">
            <div class="skills">
              <el-tag
                v-for="skill in row.missingSkills.slice(0, 4)"
                :key="skill"
                size="small"
                type="danger"
                effect="plain"
              >
                {{ skill }}
              </el-tag>
              <span v-if="row.missingSkills.length === 0" class="muted small">无</span>
            </div>
          </template>
        </el-table-column>

        <el-table-column label="结论" min-width="200">
          <template #default="{ row }: { row: MatchListItem }">
            <span class="small">{{ row.verdict }}</span>
          </template>
        </el-table-column>
      </el-table>
    </el-card>

    <el-card v-if="items.length > 0" shadow="never" class="chart-card">
      <template #header>
        <div class="result-header">
          <span>分数 - 薪资分布</span>
          <span class="muted small">横轴薪资上限（K），纵轴匹配分；悬停看岗位</span>
        </div>
      </template>
      <EChart :option="scatterOption" height="320px" />
    </el-card>

    <el-dialog v-model="dialogVisible" title="匹配详情" width="640px">
      <template v-if="selectedMatch">
        <div class="dialog-head">
          <div>
            <div class="job-title">{{ selectedMatch.job.title }}</div>
            <div class="job-meta">{{ selectedMatch.job.company }} · {{ selectedMatch.job.salaryText }}</div>
          </div>
          <el-tag size="large" type="primary" effect="dark">{{ selectedMatch.score.toFixed(1) }}</el-tag>
        </div>

        <div class="scores">
          <div v-for="(value, key) in selectedMatch.subScores" :key="key" class="score-row">
            <span class="score-label">{{ key }}</span>
            <el-progress :percentage="value" :show-text="false" class="score-bar" />
            <span class="mono-num">{{ value }}</span>
          </div>
        </div>

        <div class="dialog-section">
          <div class="section-label">缺失技能</div>
          <el-tag
            v-for="skill in selectedMatch.missingSkills"
            :key="skill"
            type="danger"
            effect="plain"
            size="small"
            class="chip"
          >
            {{ skill }}
          </el-tag>
          <span v-if="selectedMatch.missingSkills.length === 0" class="muted small">无</span>
        </div>

        <div class="dialog-section">
          <div class="section-label">优势 / 劣势</div>
          <ul class="list">
            <li v-for="pro in selectedMatch.pros" :key="pro" class="pro">{{ pro }}</li>
            <li v-for="con in selectedMatch.cons" :key="con" class="con">{{ con }}</li>
          </ul>
        </div>

        <div class="dialog-section">
          <div class="section-label">
            招呼语
            <span>
              <el-button text type="primary" size="small" @click="copyGreeting">复制</el-button>
              <el-button
                text
                type="primary"
                size="small"
                :loading="regenerating"
                @click="regenerateGreeting"
              >
                {{ selectedMatch.greeting ? '重新生成' : '生成' }}
              </el-button>
            </span>
          </div>
          <p class="greeting">{{ selectedMatch.greeting || '（还没有招呼语，点「生成」）' }}</p>
        </div>

        <div class="dialog-section">
          <div class="section-label">
            建议
            <el-button text type="primary" size="small" :loading="counterLoading" @click="openCounter">
              反事实
            </el-button>
            <el-button text type="primary" size="small" :loading="tailorLoading" @click="openTailor">
              简历改写
            </el-button>
          </div>
          <p class="advice">{{ selectedMatch.advice }}</p>
        </div>
      </template>
    </el-dialog>

    <el-dialog v-model="tailorVisible" title="针对这个岗位改写简历" width="680px">
      <div v-loading="tailorLoading" class="tailor-box">
        <template v-if="tailorResult">
          <div class="coverage">
            <el-progress :percentage="tailorResult.coverage" :stroke-width="10" />
            <span class="muted small">
              岗位关键词覆盖 {{ tailorResult.matchedKeywords.length }} /
              {{ tailorResult.matchedKeywords.length + tailorResult.missingKeywords.length }}
            </span>
          </div>

          <div v-if="tailorResult.missingKeywords.length > 0" class="dialog-section">
            <div class="section-label">简历里还缺的关键词</div>
            <el-tag
              v-for="keyword in tailorResult.missingKeywords"
              :key="keyword"
              size="small"
              type="danger"
              effect="plain"
              class="chip"
            >
              {{ keyword }}
            </el-tag>
          </div>

          <div class="dialog-section">
            <div class="section-label">
              一岗一版摘要
              <el-button text type="primary" size="small" @click="copyTailor">复制全部</el-button>
            </div>
            <p class="greeting">{{ tailorResult.summary }}</p>
          </div>

          <div class="dialog-section">
            <div class="section-label">可替换到简历里的项目要点</div>
            <ul class="tailor-list">
              <li v-for="item in tailorResult.bullets" :key="item">{{ item }}</li>
            </ul>
          </div>

          <div class="dialog-section">
            <div class="section-label">针对缺口的建议</div>
            <ul class="tailor-list">
              <li v-for="item in tailorResult.tips" :key="item">{{ item }}</li>
            </ul>
          </div>
        </template>
      </div>
    </el-dialog>

    <el-dialog v-model="counterVisible" title="补技能能到多少分" width="620px">
      <div v-loading="counterLoading" class="counter-box">
        <template v-if="counter">
          <el-alert
            :title="`当前 ${counter.currentScore} 分；补齐所有缺口约 ${counter.allDone.newScore} 分（+${counter.allDone.delta}）`"
            type="info"
            :closable="false"
            show-icon
          />

          <el-table :data="counter.options" size="small" class="counter-table">
            <el-table-column prop="skill" label="补这个技能" />
            <el-table-column label="学习成本" width="110">
              <template #default="{ row }: { row: CounterfactualResult['options'][number] }">
                {{ learnCostText(row.learnCost) }}
              </template>
            </el-table-column>
            <el-table-column label="新分数" width="90" align="center">
              <template #default="{ row }: { row: CounterfactualResult['options'][number] }">
                {{ row.newScore.toFixed(1) }}
              </template>
            </el-table-column>
            <el-table-column label="提升" width="90" align="center">
              <template #default="{ row }: { row: CounterfactualResult['options'][number] }">
                <el-tag :type="row.delta > 0 ? 'success' : 'info'" effect="light">
                  +{{ row.delta.toFixed(1) }}
                </el-tag>
              </template>
            </el-table-column>
          </el-table>

          <div class="muted small counter-note">
            线性推演：技能子分占 40% 权重，补一个缺口按缺口数量均摊提升空间。用于比较「学什么最值」，不是精确预测。
          </div>
        </template>
      </div>
    </el-dialog>
  </section>
</template>

<style scoped>
.control-card {
  margin-bottom: 12px;
}

.controls {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  gap: 10px;
}

.history {
  margin-left: auto;
}

.w-240 {
  width: 240px;
}

.tailor-box {
  min-height: 160px;
}

.counter-box {
  min-height: 120px;
}

.counter-table {
  margin-top: 12px;
}

.counter-note {
  margin-top: 10px;
}

.coverage {
  display: flex;
  align-items: center;
  gap: 12px;
}

.coverage :deep(.el-progress) {
  flex: 1;
}

.tailor-list {
  margin: 0;
  padding-left: 20px;
  line-height: 1.8;
  font-size: 14px;
}

.w-130 {
  width: 130px;
}

.progress-card {
  margin-bottom: 12px;
}

.progress-head {
  display: flex;
  justify-content: space-between;
  align-items: baseline;
  margin-bottom: 8px;
  flex-wrap: wrap;
  gap: 8px;
}

.done {
  font-size: 22px;
  font-weight: 600;
}

.failed {
  color: var(--el-color-danger);
  margin-left: 8px;
  font-size: 13px;
}

.progress-stats {
  display: flex;
  gap: 16px;
  font-size: 13px;
  color: var(--el-text-color-secondary);
}

.progress-foot {
  display: flex;
  justify-content: space-between;
  align-items: center;
  margin-top: 8px;
}

.error-alert {
  margin-top: 10px;
}

.result-header {
  display: flex;
  justify-content: space-between;
  align-items: baseline;
}

.chart-card {
  margin-top: 12px;
}

.job-title {
  font-weight: 500;
}

.job-meta {
  font-size: 12px;
  color: var(--el-text-color-secondary);
  margin-top: 2px;
}

.skills {
  display: flex;
  flex-wrap: wrap;
  gap: 4px;
}

.muted {
  color: var(--el-text-color-secondary);
}

.small {
  font-size: 12px;
}

.dialog-head {
  display: flex;
  justify-content: space-between;
  align-items: flex-start;
  margin-bottom: 14px;
}

.scores {
  display: flex;
  flex-direction: column;
  gap: 6px;
  margin-bottom: 16px;
}

.score-row {
  display: flex;
  align-items: center;
  gap: 10px;
}

.score-label {
  width: 80px;
  font-size: 12px;
  color: var(--el-text-color-secondary);
}

.score-bar {
  flex: 1;
}

.dialog-section {
  margin-bottom: 14px;
}

.section-label {
  font-size: 13px;
  color: var(--el-text-color-secondary);
  margin-bottom: 6px;
}

.chip {
  margin: 0 4px 4px 0;
}

.list {
  margin: 0;
  padding-left: 18px;
  font-size: 13px;
  line-height: 1.8;
}

.pro {
  color: var(--el-color-success);
}

.con {
  color: var(--el-color-danger);
}

.advice {
  margin: 0;
  font-size: 13px;
  line-height: 1.7;
}

.greeting {
  margin: 0;
  padding: 10px 12px;
  background: var(--el-color-primary-light-9);
  border-radius: 6px;
  font-size: 13px;
  line-height: 1.8;
}
</style>
