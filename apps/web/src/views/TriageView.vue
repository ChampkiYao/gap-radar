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
import type { AnalysisDetail, StalePreview, TriageJob, TriageResult } from '@gap/shared';
import { fetchAnalyses } from '@/api/analyses';
import {
  archiveJobs,
  archiveStaleJobs,
  fetchStaleJobs,
  fetchTriage,
} from '@/api/jobs';

const analyses = ref<AnalysisDetail[]>([]);
const selectedAnalysisId = ref('');
const minScore = ref(45);
const minSalary = ref(12);
const triage = ref<TriageResult | null>(null);
const loading = ref(false);
const archiving = ref(false);

const staleDays = ref(30);
const stale = ref<StalePreview | null>(null);
const staleLoading = ref(false);

const tabs = [
  { name: 'recommended', label: '推荐' },
  { name: 'transferable', label: '可转岗' },
  { name: 'lowValue', label: '转岗成本高' },
  { name: 'mismatch', label: '不匹配' },
] as const;

/** 当前标签页：必须显式给 v-model，否则 Element Plus 不会激活任何面板。 */
const activeTab = ref<(typeof tabs)[number]['name']>('recommended');

const archiveCount = computed(() => triage.value?.archiveCandidateIds.length ?? 0);

onMounted(async () => {
  try {
    analyses.value = (await fetchAnalyses()).filter((item) => item.status === 'done');
    // 默认选样本最大的批次：整理这件事，样本越大越有意义
    const preferred = [...analyses.value].sort((a, b) => b.jobCount - a.jobCount)[0];
    if (preferred) {
      selectedAnalysisId.value = preferred.id;
      await loadTriage();
    }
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
    });
  } catch (error) {
    ElMessage.error(error instanceof Error ? error.message : '整理失败');
  } finally {
    loading.value = false;
  }
}

async function archiveSuggested(): Promise<void> {
  if (!triage.value || archiveCount.value === 0) return;

  try {
    await ElMessageBox.confirm(
      `将归档 ${archiveCount.value} 个岗位（转岗成本高 + 不匹配），可转岗的 ${triage.value.counts.transferable} 个不会动。归档是软删除，数据仍保留。`,
      '确认归档',
      { type: 'warning', confirmButtonText: '归档', cancelButtonText: '取消' },
    );
  } catch {
    return;
  }

  archiving.value = true;
  try {
    const result = await archiveJobs(triage.value.archiveCandidateIds);
    ElMessage.success(`已归档 ${result.archived} 个岗位`);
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

      <el-empty v-if="analyses.length === 0" description="还没有已完成的匹配批次，先去「匹配工作台」跑一轮" :image-size="90" />

      <el-tabs v-else v-model="activeTab" v-loading="loading" type="border-card">
        <el-tab-pane v-for="tab in tabs" :key="tab.name" :name="tab.name">
          <template #label>
            <span class="tab-label">
              {{ tab.label }}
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

          <el-table :data="triage?.buckets[tab.name] ?? []" stripe>
            <el-table-column label="分数" width="72" align="center">
              <template #default="{ row }: { row: TriageJob }">
                <el-tag :type="rowTagType(tab.name)" effect="light">{{ row.score.toFixed(0) }}</el-tag>
              </template>
            </el-table-column>
            <el-table-column label="岗位 / 公司" min-width="240">
              <template #default="{ row }: { row: TriageJob }">
                <div class="job-title">{{ row.title }}</div>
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
          </el-table>
        </el-tab-pane>
      </el-tabs>

      <div v-if="triage" class="footer">
        <span class="muted small">
          建议归档 {{ archiveCount }} 个（转岗成本高 {{ triage.counts.lowValue }} + 不匹配
          {{ triage.counts.mismatch }}）；可转岗 {{ triage.counts.transferable }} 个保留。
        </span>
        <el-button type="danger" :loading="archiving" :disabled="archiveCount === 0" @click="archiveSuggested">
          归档转岗成本高 + 不匹配
        </el-button>
      </div>
    </el-card>
  </section>
</template>

<style scoped>
.stale-card {
  margin-bottom: 12px;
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
</style>
