<script setup lang="ts">
/**
 * 岗位整理页：过期清理 + 按匹配结果分档归档。
 *
 * 安全设计：
 * - 只做「归档」（软删除，数据还在），不做物理删除；
 * - 「可转岗」单独一档，永远不会被批量归档；
 * - 归档前必须二次确认，并明确列出数量。
 */
import { computed, onMounted, ref } from 'vue';
import { ElMessage, ElMessageBox } from 'element-plus';
import type { AnalysisDetail, Job, StalePreview, TriageJob, TriageResult } from '@gap/shared';
import { fetchAnalyses } from '@/api/analyses';
import { fetchProfileSettings } from '@/api/settings';
import {
  archiveJobs,
  archiveStaleJobs,
  classifyIndustries,
  fetchIndustryProgress,
  fetchJob,
  fetchStaleJobs,
  fetchTriage,
} from '@/api/jobs';
import type { IndustryBatchResult, IndustryProgress } from '@/api/jobs';

const analyses = ref<AnalysisDetail[]>([]);
const selectedAnalysisId = ref('');
const minScore = ref(55);
const minSalary = ref(11);
const keyword = ref('');
const triage = ref<TriageResult | null>(null);
const loading = ref(false);
const archiving = ref(false);
const reviewVisible = ref(false);

const staleDays = ref(30);
const stale = ref<StalePreview | null>(null);
const staleLoading = ref(false);

/** 行业标签补齐：规则判不出标签的岗位交给模型猜行业。 */
const industryProgress = ref<IndustryProgress>({ pending: 0, judged: 0 });
const industryRunning = ref(false);
const industryLast = ref<IndustryBatchResult | null>(null);
const industryTotal = ref(0);

async function loadIndustryProgress(): Promise<void> {
  try {
    industryProgress.value = await fetchIndustryProgress();
  } catch {
    // 进度拿不到不影响整理页其他功能，静默即可
  }
}

/**
 * 循环调用直到判完：每批 20 个，前端逐批更新进度，避免一个长请求超时。
 * 某批全失败（judged 为 0）也停下，避免模型不可用时无限重试烧钱。
 */
async function runIndustryClassify(): Promise<void> {
  industryRunning.value = true;
  industryTotal.value = 0;
  try {
    for (;;) {
      const batch = await classifyIndustries(20);
      industryLast.value = batch;
      industryTotal.value += batch.judged;
      industryProgress.value = { pending: batch.pending, judged: industryProgress.value.judged + batch.judged };

      if (batch.pending === 0 || batch.processed === 0 || batch.judged === 0) break;
    }

    if (industryTotal.value > 0) {
      ElMessage.success(`本轮补了 ${industryTotal.value} 个岗位的行业标签`);
    } else {
      ElMessage.warning('这批岗位没判出来，看看模型是否可用');
    }
  } catch (error) {
    ElMessage.error(error instanceof Error ? error.message : '行业补齐失败');
  } finally {
    industryRunning.value = false;
    await loadIndustryProgress();
  }
}

/** 岗位详情弹窗。 */
const detailVisible = ref(false);
const detailLoading = ref(false);
const detail = ref<Job | null>(null);
const detailRow = ref<TriageJob | null>(null);

async function openDetail(row: TriageJob): Promise<void> {
  detailRow.value = row;
  detailVisible.value = true;
  detailLoading.value = true;
  detail.value = null;

  try {
    detail.value = await fetchJob(row.jobId);
  } catch (error) {
    ElMessage.error(error instanceof Error ? error.message : '加载详情失败');
  } finally {
    detailLoading.value = false;
  }
}

const tabs = [
  { name: 'recommended', label: '推荐', hint: '分数够、薪资够，优先投' },
  { name: 'transferable', label: '可转岗', hint: '方向对但缺技能，一周内能补；不会被批量归档' },
  { name: 'lowValue', label: '转岗成本高', hint: '降薪/降级/换方向代价大，建议逐条确认' },
  { name: 'mismatch', label: '不匹配', hint: '方向和技能都不相关，可一键归档' },
] as const;

/** 当前标签页：必须显式给 v-model，否则 Element Plus 不会激活任何面板。 */
const activeTab = ref<(typeof tabs)[number]['name']>('recommended');

/** 表内搜索：用来找回被排序淹没的单个岗位。 */
const search = ref('');

function rowsOf(name: (typeof tabs)[number]['name']): TriageJob[] {
  const rows = triage.value?.buckets[name] ?? [];
  const keyword = search.value.trim().toLowerCase();
  if (!keyword) return rows;

  return rows.filter(
    (row) =>
      row.title.toLowerCase().includes(keyword) ||
      row.company.toLowerCase().includes(keyword),
  );
}

/** 单条归档（任意档位都可以，二次确认）。 */
async function archiveOne(row: TriageJob): Promise<void> {
  try {
    await ElMessageBox.confirm(
      `归档「${row.title}」？归档是软删除，可在岗位库回收站恢复。`,
      '归档岗位',
      { type: 'warning', confirmButtonText: '归档', cancelButtonText: '取消' },
    );
  } catch {
    return;
  }

  try {
    await archiveJobs([row.jobId]);
    ElMessage.success('已归档');
    await loadTriage();
  } catch (error) {
    ElMessage.error(error instanceof Error ? error.message : '归档失败');
  }
}

const archiveCount = computed(
  () => (triage.value?.archiveCandidates.lowValue.length ?? 0) + (triage.value?.archiveCandidates.mismatch.length ?? 0),
);

/** 方向外岗位（已包含在分档里，这里只做查看）。 */
const excludedVisible = ref(false);

onMounted(async () => {
  void loadIndustryProgress();

  try {
    keyword.value = (await fetchProfileSettings()).targetDirections;
  } catch {
    // 没配置方向就按全部岗位
  }

  try {
    analyses.value = (await fetchAnalyses()).filter((item) => item.status === 'done');
    // 默认看「全部批次（合并）」：按当前在库状态整理，而不是某一个快照
    selectedAnalysisId.value = 'all';
    await loadTriage();
  } catch (error) {
    ElMessage.error(error instanceof Error ? error.message : '加载批次失败');
  }
});

async function loadTriage(): Promise<void> {
  if (!selectedAnalysisId.value) return;

  loading.value = true;
  try {
    triage.value = await fetchTriage({
      analysisId: selectedAnalysisId.value,
      minScore: minScore.value,
      minSalary: minSalary.value,
      keyword: keyword.value,
    });
  } catch (error) {
    ElMessage.error(error instanceof Error ? error.message : '整理失败');
  } finally {
    loading.value = false;
  }
}

async function archiveMismatch(): Promise<void> {
  const ids = triage.value?.archiveCandidates.mismatch ?? [];
  if (ids.length === 0) return;

  try {
    await ElMessageBox.confirm(
      `归档 ${ids.length} 个「不匹配」岗位？归档是软删除，可在岗位库回收站恢复。`,
      '归档不匹配',
      { type: 'warning', confirmButtonText: '归档', cancelButtonText: '取消' },
    );
  } catch {
    return;
  }

  archiving.value = true;
  try {
    const result = await archiveJobs(ids);
    ElMessage.success(`已归档 ${result.archived} 个岗位`);
    await loadTriage();
  } catch (error) {
    ElMessage.error(error instanceof Error ? error.message : '归档失败');
  } finally {
    archiving.value = false;
  }
}

/** 归档「转岗成本高」：先看清单再决定。 */
async function archiveLowValue(): Promise<void> {
  const ids = triage.value?.archiveCandidates.lowValue ?? [];
  if (ids.length === 0) return;

  try {
    await ElMessageBox.confirm(
      `确认归档这 ${ids.length} 个「转岗成本高」岗位？它们可能只是降薪/降级，不是完全不能尝试。归档后可在回收站恢复。`,
      '确认放弃这些岗位',
      { type: 'warning', confirmButtonText: '确认归档', cancelButtonText: '再想想' },
    );
  } catch {
    return;
  }

  archiving.value = true;
  try {
    const result = await archiveJobs(ids);
    ElMessage.success(`已归档 ${result.archived} 个岗位`);
    reviewVisible.value = false;
    await loadTriage();
  } catch (error) {
    ElMessage.error(error instanceof Error ? error.message : '归档失败');
  } finally {
    archiving.value = false;
  }
}

async function previewStale(): Promise<void> {
  staleLoading.value = true;
  try {
    stale.value = await fetchStaleJobs(staleDays.value);
  } catch (error) {
    ElMessage.error(error instanceof Error ? error.message : '预览失败');
  } finally {
    staleLoading.value = false;
  }
}

async function archiveStale(): Promise<void> {
  if (!stale.value || stale.value.count === 0) return;

  try {
    await ElMessageBox.confirm(
      `将归档 ${stale.value.count} 个超过 ${staleDays.value} 天没更新的岗位（软删除）。`,
      '确认清理',
      { type: 'warning', confirmButtonText: '归档', cancelButtonText: '取消' },
    );
  } catch {
    return;
  }

  try {
    const result = await archiveStaleJobs(staleDays.value);
    ElMessage.success(`已归档 ${result.archived} 个过期岗位`);
    stale.value = null;
    await loadTriage();
  } catch (error) {
    ElMessage.error(error instanceof Error ? error.message : '清理失败');
  }
}

function bucketType(name: (typeof tabs)[number]['name']): 'success' | 'warning' | 'danger' | 'info' {
  if (name === 'recommended') return 'success';
  if (name === 'transferable') return 'warning';
  if (name === 'lowValue') return 'info';
  return 'danger';
}

function rowTagType(name: (typeof tabs)[number]['name']): 'success' | 'warning' | 'danger' | 'info' {
  return bucketType(name);
}
</script>

<template>
  <section class="page">
    <header class="page-head">
      <h1 class="page-title">整理</h1>
      <el-tag type="info" effect="plain">软删除 · 可恢复</el-tag>
    </header>

    <el-card shadow="never" class="stale-card">
      <template #header>
        <div class="card-head">
          <span>过期岗位清理</span>
          <span class="muted small">超过指定天数没再抓到的岗位，可以归档掉</span>
        </div>
      </template>

      <div class="stale-row">
        <el-input-number v-model="staleDays" :min="1" :max="365" />
        <span class="muted small">天没更新</span>
        <el-button :loading="staleLoading" @click="previewStale">预览</el-button>
        <el-button v-if="stale && stale.count > 0" type="danger" plain @click="archiveStale">
          归档 {{ stale.count }} 个
        </el-button>

        <span v-if="stale" class="muted small">
          {{ stale.count === 0 ? '没有过期岗位' : `样例：${stale.samples[0]?.title ?? ''} 等` }}
        </span>
      </div>
    </el-card>

    <el-card shadow="never" class="industry-card">
      <template #header>
        <div class="card-head">
          <span>行业标签补齐</span>
          <span class="muted small">
            规则判不出标签的岗位，交给模型从岗位描述猜一个行业；置信度低于 0.5 只展示、不进筛选
          </span>
        </div>
      </template>

      <div class="controls">
        <el-button
          type="primary"
          :loading="industryRunning"
          :disabled="industryRunning || industryProgress.pending === 0"
          @click="runIndustryClassify"
        >
          {{ industryRunning ? '处理中…' : '补齐行业标签' }}
        </el-button>

        <span class="muted small">
          待判 {{ industryProgress.pending }} 个 · 已判 {{ industryProgress.judged }} 个
        </span>

        <span v-if="industryRunning && industryTotal > 0" class="muted small">
          本轮已补 {{ industryTotal }} 个
        </span>

        <span v-if="industryLast" class="muted small">
          上批：成功 {{ industryLast.judged }} · 失败 {{ industryLast.failed }} · 缓存命中
          {{ industryLast.cached }} · 花费 ${{ industryLast.costUsd.toFixed(4) }}
        </span>
      </div>
    </el-card>

    <el-card shadow="never">
      <template #header>
        <div class="card-head">
          <span>按匹配结果整理</span>
          <span class="muted small">
            推荐与可转岗保留；「转岗成本高」= 方向能转，但补技能/降级/降薪超过 20%，代价太大；
            它与不匹配可归档，但「可转岗」永远不会被批量归档
          </span>
        </div>
      </template>

      <div class="controls">
        <el-select v-model="selectedAnalysisId" placeholder="选择匹配批次" class="w-320" @change="loadTriage">
          <el-option label="全部批次（合并，每岗取最高分）" value="all" />
          <el-option
            v-for="item in analyses"
            :key="item.id"
            :label="`${new Date(item.createdAt).toLocaleString('zh-CN', { hour12: false })} · ${item.jobCount} 岗`"
            :value="item.id"
          />
        </el-select>

        <span class="muted small">最低匹配分</span>
        <el-input-number v-model="minScore" :min="0" :max="100" :step="5" />
        <span class="muted small">目标月薪（低于 80% 算降薪）</span>
        <el-input-number v-model="minSalary" :min="0" :max="100" />
        <span class="muted small">K</span>
        <el-button type="primary" :loading="loading" :disabled="!selectedAnalysisId" @click="loadTriage">
          重新整理
        </el-button>
      </div>

      <el-empty
        v-if="analyses.length === 0"
        description="还没有已完成的匹配批次：先去「匹配工作台」跑一轮"
        :image-size="90"
      >
        <router-link to="/analysis">
          <el-button type="primary">去匹配</el-button>
        </router-link>
      </el-empty>

      <template v-else>
        <el-alert
          v-if="triage && triage.excluded.count > 0"
          type="info"
          :closable="false"
          show-icon
          class="excluded-alert"
        >
          <template #title>
            有 {{ triage.excluded.count }} 个岗位标题不在「{{ keyword || '当前方向' }}」内，
            已一并纳入分档并标注「方向外」，可以正常归档
            <el-button text type="primary" size="small" @click="excludedVisible = true">查看</el-button>
          </template>
        </el-alert>

        <el-input
          v-model="search"
          placeholder="在这个档位里搜岗位/公司，如「装配」"
          clearable
          style="width: 260px"
          class="triage-search"
        />

        <el-tabs v-model="activeTab" v-loading="loading" type="border-card">
        <el-tab-pane v-for="tab in tabs" :key="tab.name" :name="tab.name">
          <template #label>
            <span class="tab-label">
              <el-tooltip :content="tab.hint" placement="top">
                <span class="tab-name">{{ tab.label }}</span>
              </el-tooltip>
              <el-tag size="small" :type="bucketType(tab.name)" effect="plain">
                {{ triage?.counts[tab.name] ?? 0 }}
              </el-tag>
            </span>
          </template>

          <el-alert
            v-if="tab.name === 'transferable'"
            type="warning"
            :closable="false"
            show-icon
            title="这一档是「方向对但分数不够」的岗位：相邻职能，或缺的技能一周内能补。不会进入批量归档。"
            class="tab-alert"
          />

          <el-table :data="rowsOf(tab.name)" stripe max-height="620" @row-click="openDetail">
            <el-table-column label="分数" width="72" align="center">
              <template #default="{ row }: { row: TriageJob }">
                <el-tag :type="rowTagType(tab.name)" effect="light">{{ row.score.toFixed(0) }}</el-tag>
              </template>
            </el-table-column>
            <el-table-column label="岗位 / 公司" min-width="240">
              <template #default="{ row }: { row: TriageJob }">
                <div class="job-title">
                  {{ row.title }}
                  <el-tag v-if="row.outsideDirection" size="small" type="info" effect="plain">
                    方向外
                  </el-tag>
                </div>
                <div class="muted small">{{ row.company }} · {{ row.salaryText }}</div>
              </template>
            </el-table-column>
            <el-table-column label="缺口" min-width="180">
              <template #default="{ row }: { row: TriageJob }">
                <el-tag
                  v-for="skill in row.missingSkills.slice(0, 3)"
                  :key="skill"
                  size="small"
                  type="danger"
                  effect="plain"
                  class="chip"
                >
                  {{ skill }}
                </el-tag>
              </template>
            </el-table-column>
            <el-table-column label="判定理由" min-width="240">
              <template #default="{ row }: { row: TriageJob }">
                <span class="small">{{ row.reason }}</span>
              </template>
            </el-table-column>
            <el-table-column label="操作" width="130" align="center">
              <template #default="{ row }: { row: TriageJob }">
                <el-button link type="primary" @click.stop="openDetail(row)">详情</el-button>
                <el-button link type="danger" @click.stop="archiveOne(row)">归档</el-button>
              </template>
            </el-table-column>
          </el-table>
        </el-tab-pane>
      </el-tabs>
      </template>

      <div v-if="triage" class="footer">
        <span class="muted small">
          建议归档 {{ archiveCount }} 个（转岗成本高 {{ triage.counts.lowValue }} + 不匹配
          {{ triage.counts.mismatch }}）；可转岗 {{ triage.counts.transferable }} 个保留。
        </span>
        <el-button
          type="warning"
          plain
          :loading="archiving"
          :disabled="triage.counts.lowValue === 0"
          @click="reviewVisible = true"
        >
          先看转岗成本高（{{ triage.counts.lowValue }}）
        </el-button>
        <el-button
          type="danger"
          :loading="archiving"
          :disabled="triage.counts.mismatch === 0"
          @click="archiveMismatch"
        >
          归档不匹配（{{ triage.counts.mismatch }}）
        </el-button>
      </div>
    </el-card>

    <el-dialog v-model="reviewVisible" title="转岗成本高：确认是不是真的不能尝试" width="880px">
      <el-alert
        type="warning"
        :closable="false"
        show-icon
        title="这些岗位不是「完全不匹配」，而是降薪/降级/换方向代价大。逐个看理由，确认放弃再批量归档。"
        class="review-alert"
      />

      <el-table :data="triage?.buckets.lowValue ?? []" size="small" max-height="440">
        <el-table-column label="岗位 / 公司" min-width="220">
          <template #default="{ row }: { row: TriageJob }">
            <div class="job-title">{{ row.title }}</div>
            <div class="muted small">{{ row.company }} · {{ row.salaryText || '薪资未标' }}</div>
          </template>
        </el-table-column>
        <el-table-column label="分数" width="76" align="center">
          <template #default="{ row }: { row: TriageJob }">{{ row.score.toFixed(0) }}</template>
        </el-table-column>
        <el-table-column label="判定理由" min-width="260">
          <template #default="{ row }: { row: TriageJob }">
            <span class="small">{{ row.reason }}</span>
          </template>
        </el-table-column>
        <el-table-column label="操作" width="120" align="center">
          <template #default="{ row }: { row: TriageJob }">
            <el-button link type="primary" @click="openDetail(row)">详情</el-button>
            <el-button link type="danger" @click="archiveOne(row)">归档</el-button>
          </template>
        </el-table-column>
      </el-table>

      <template #footer>
        <el-button @click="reviewVisible = false">再想想</el-button>
        <el-button
          type="danger"
          :loading="archiving"
          :disabled="(triage?.archiveCandidates.lowValue.length ?? 0) === 0"
          @click="archiveLowValue"
        >
          确认全部归档（{{ triage?.archiveCandidates.lowValue.length ?? 0 }}）
        </el-button>
      </template>
    </el-dialog>

    <el-dialog v-model="detailVisible" width="720px" title="岗位详情">
      <div v-loading="detailLoading" class="detail-box">
        <template v-if="detail">
          <div class="detail-head">
            <div>
              <div class="job-title">{{ detail.title }}</div>
              <div class="muted small">
                {{ detail.company }} · {{ detail.city }}{{ detail.area ? `·${detail.area}` : '' }}
                · {{ detail.salaryText || '薪资未标' }}
              </div>
            </div>
            <el-tag v-if="detailRow" :type="rowTagType(activeTab)" effect="light">
              {{ detailRow.score.toFixed(0) }} 分
            </el-tag>
          </div>

          <div class="detail-meta">
            <span>经验：{{ detail.experience || '不限' }}</span>
            <span>学历：{{ detail.degree || '不限' }}</span>
            <span v-if="detail.url">
              <a :href="detail.url" target="_blank" rel="noreferrer">原始链接</a>
            </span>
          </div>

          <el-alert
            v-if="detailRow"
            :title="detailRow.reason"
            type="info"
            :closable="false"
            show-icon
            class="detail-reason"
          />

          <div v-if="detailRow && detailRow.missingSkills.length > 0" class="detail-section">
            <div class="section-label">这个岗位的缺口</div>
            <el-tag
              v-for="skill in detailRow.missingSkills"
              :key="skill"
              size="small"
              type="danger"
              effect="plain"
              class="chip"
            >
              {{ skill }}
            </el-tag>
          </div>

          <div v-if="detail.skills.length > 0" class="detail-section">
            <div class="section-label">岗位要求技能</div>
            <el-tag v-for="skill in detail.skills" :key="skill" size="small" effect="plain" class="chip">
              {{ skill }}
            </el-tag>
          </div>

          <div class="detail-section">
            <div class="section-label">JD 全文</div>
            <div class="jd-text">{{ detail.jdText || '（没有抓到 JD 正文）' }}</div>
          </div>
        </template>
      </div>
    </el-dialog>

    <el-dialog v-model="excludedVisible" title="方向外岗位" width="720px">
      <el-alert
        type="warning"
        :closable="false"
        show-icon
        title="这些岗位不在当前求职方向内，没有参与分档；归档前请确认没有你想探索的机会"
        class="excluded-dialog-alert"
      />
      <el-table :data="triage?.excluded.jobs ?? []" size="small" max-height="420">
        <el-table-column label="岗位 / 公司" min-width="220">
          <template #default="{ row }">
            <div>{{ row.title }}</div>
            <div class="muted small">{{ row.company }} · {{ row.salaryText || '薪资未标' }}</div>
          </template>
        </el-table-column>
        <el-table-column label="最高分" width="90" align="center">
          <template #default="{ row }">
            {{ row.bestScore === null ? '—' : row.bestScore.toFixed(0) }}
          </template>
        </el-table-column>
      </el-table>
      <div v-if="(triage?.excluded.count ?? 0) > 50" class="muted small excluded-more">
        仅展示前 50 条，共 {{ triage?.excluded.count }} 条；「全部归档」会归档全部。
      </div>

      <template #footer>
        <el-button @click="excludedVisible = false">关闭</el-button>
      </template>
    </el-dialog>
  </section>
</template>

<style scoped>
.stale-card {
  margin-bottom: 12px;
}

.detail-box {
  min-height: 160px;
}

.detail-head {
  display: flex;
  justify-content: space-between;
  align-items: flex-start;
  gap: 12px;
}

.detail-meta {
  display: flex;
  gap: 16px;
  flex-wrap: wrap;
  margin: 10px 0;
  color: var(--el-text-color-secondary);
  font-size: 13px;
}

.detail-reason {
  margin: 8px 0 4px;
}

.detail-section {
  margin-top: 14px;
}

.section-label {
  font-weight: 600;
  margin-bottom: 6px;
}

.jd-text {
  max-height: 320px;
  overflow: auto;
  white-space: pre-wrap;
  line-height: 1.7;
  font-size: 13px;
  padding: 10px 12px;
  background: var(--el-fill-color-lighter);
  border-radius: 6px;
}

.card-head {
  display: flex;
  justify-content: space-between;
  align-items: baseline;
  gap: 12px;
  flex-wrap: wrap;
}

.stale-row {
  display: flex;
  align-items: center;
  gap: 10px;
  flex-wrap: wrap;
}

.controls {
  display: flex;
  align-items: center;
  gap: 8px;
  flex-wrap: wrap;
  margin-bottom: 12px;
}

.w-320 {
  width: 320px;
}

.tab-label {
  display: inline-flex;
  align-items: center;
  gap: 6px;
}

.tab-alert {
  margin-bottom: 10px;
}

.job-title {
  font-weight: 500;
}

.chip {
  margin-right: 4px;
}

.footer {
  display: flex;
  justify-content: space-between;
  align-items: center;
  margin-top: 12px;
  padding-top: 12px;
  border-top: 1px solid var(--el-border-color-lighter);
}

.muted {
  color: var(--el-text-color-secondary);
}

.small {
  font-size: 12px;
}

.excluded-alert {
  margin-bottom: 12px;
}

.triage-search {
  margin-bottom: 10px;
}

.review-alert {
  margin-bottom: 10px;
}

.excluded-dialog-alert {
  margin-bottom: 10px;
}

.excluded-more {
  margin-top: 8px;
}
</style>
