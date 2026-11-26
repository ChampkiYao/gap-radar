<script setup lang="ts">
/**
 * 投递跟踪页：漏斗统计 + 状态流转 + 跟进提醒。
 *
 * 交互取舍：
 * - 状态/日期/备注都行内编辑，改完立即保存（个人工具不值得再加一层「编辑弹窗」）；
 * - 筛选只按状态，避免做一堆没人用的组合条件；
 * - 删除只是删跟踪记录，岗位本身不动。
 */
import { computed, onMounted, ref } from 'vue';
import { ElMessage, ElMessageBox } from 'element-plus';
import type {
  Application,
  ApplicationStats,
  ApplicationStatus,
  ApplicationTier,
  ChatReplyResult,
  TargetCompany,
} from '@gap/shared';
import {
  fetchApplicationStats,
  fetchApplications,
  removeApplication,
  updateApplication,
} from '@/api/applications';
import {
  addTargetCompany,
  fetchTargetCompanies,
  removeTargetCompany,
} from '@/api/targets';
import { generateChatReply } from '@/api/chat';

const TIER_META: Array<{ value: ApplicationTier; label: string }> = [
  { value: 'recon', label: '侦察' },
  { value: 'trial', label: '试水' },
  { value: 'formal', label: '正式' },
];

const STATUS_META: Array<{ value: ApplicationStatus; label: string; type: string }> = [
  { value: 'todo', label: '待投', type: 'info' },
  { value: 'applied', label: '已投', type: 'primary' },
  { value: 'read', label: '已读', type: 'warning' },
  { value: 'interview', label: '面试中', type: 'warning' },
  { value: 'offer', label: 'Offer', type: 'success' },
  { value: 'rejected', label: '已拒', type: 'danger' },
  { value: 'withdrawn', label: '已放弃', type: 'info' },
];

const items = ref<Application[]>([]);
const stats = ref<ApplicationStats | null>(null);
const loading = ref(false);
const filter = ref<'' | ApplicationStatus>('');

/** 目标公司。 */
const targets = ref<TargetCompany[]>([]);
const newTarget = ref('');
const targetSaving = ref(false);

/** HR 话术建议。 */
const chatVisible = ref(false);
const chatJob = ref<Application | null>(null);
const chatMessage = ref('');
const chatLoading = ref(false);
const chatResult = ref<ChatReplyResult | null>(null);

function openChat(row: Application): void {
  chatJob.value = row;
  chatMessage.value = '';
  chatResult.value = null;
  chatVisible.value = true;
}

async function generateReply(): Promise<void> {
  if (chatMessage.value.trim().length === 0) {
    ElMessage.warning('先把 HR 的消息粘进来');
    return;
  }

  chatLoading.value = true;
  try {
    chatResult.value = await generateChatReply(chatMessage.value, chatJob.value?.jobId ?? null);
  } catch (error) {
    ElMessage.error(error instanceof Error ? error.message : '生成失败');
  } finally {
    chatLoading.value = false;
  }
}

async function copyReply(text: string): Promise<void> {
  try {
    await navigator.clipboard.writeText(text);
    ElMessage.success('已复制');
  } catch {
    ElMessage.warning('复制失败，请手动选中');
  }
}

const tierCounts = computed(() => {
  const counts: Record<ApplicationTier, number> = { recon: 0, trial: 0, formal: 0 };
  for (const item of items.value) counts[item.tier] += 1;
  return counts;
});

const filterOptions = computed(() => [
  { value: '' as const, label: '全部' },
  ...STATUS_META.filter((meta) => meta.value !== 'todo').map((meta) => ({
    value: meta.value,
    label: meta.label,
  })),
]);

function statusLabel(status: ApplicationStatus): string {
  return STATUS_META.find((meta) => meta.value === status)?.label ?? status;
}

function percent(value: number | null): string {
  return value === null ? '—' : `${Math.round(value * 100)}%`;
}

async function load(): Promise<void> {
  loading.value = true;
  try {
    const [list, summary] = await Promise.all([
      fetchApplications(filter.value === '' ? undefined : filter.value),
      fetchApplicationStats(),
    ]);
    items.value = list;
    stats.value = summary;
  } catch (error) {
    ElMessage.error(error instanceof Error ? error.message : '加载投递记录失败');
  } finally {
    loading.value = false;
  }
}

async function loadTargets(): Promise<void> {
  try {
    targets.value = await fetchTargetCompanies();
  } catch {
    targets.value = [];
  }
}

async function addTarget(): Promise<void> {
  const name = newTarget.value.trim();
  if (!name) return;

  targetSaving.value = true;
  try {
    await addTargetCompany(name);
    newTarget.value = '';
    await loadTargets();
    ElMessage.success('已加入目标公司');
  } catch (error) {
    ElMessage.error(error instanceof Error ? error.message : '添加失败');
  } finally {
    targetSaving.value = false;
  }
}

async function removeTarget(name: string): Promise<void> {
  try {
    await removeTargetCompany(name);
    await loadTargets();
    ElMessage.success('已移除');
  } catch (error) {
    ElMessage.error(error instanceof Error ? error.message : '移除失败');
  }
}

function isTarget(company: string): boolean {
  return targets.value.some((item) => item.name === company);
}

async function changeTier(row: Application, tier: ApplicationTier): Promise<void> {
  try {
    const saved = await updateApplication(row.jobId, { tier });
    Object.assign(row, saved);
    await load();
  } catch (error) {
    ElMessage.error(error instanceof Error ? error.message : '保存失败');
  }
}

async function changeStatus(row: Application, status: ApplicationStatus): Promise<void> {
  try {
    const saved = await updateApplication(row.jobId, { status });
    Object.assign(row, saved);
    await load();
    ElMessage.success(`已标记为「${statusLabel(status)}」`);
  } catch (error) {
    ElMessage.error(error instanceof Error ? error.message : '保存失败');
  }
}

async function changeApplied(row: Application, value: string): Promise<void> {
  try {
    const saved = await updateApplication(row.jobId, { appliedAt: value });
    Object.assign(row, saved);
  } catch (error) {
    ElMessage.error(error instanceof Error ? error.message : '保存失败');
  }
}

async function changeFollowUp(row: Application, value: string): Promise<void> {
  try {
    const saved = await updateApplication(row.jobId, { followUpAt: value });
    Object.assign(row, saved);
  } catch (error) {
    ElMessage.error(error instanceof Error ? error.message : '保存失败');
  }
}

async function changeNote(row: Application): Promise<void> {
  try {
    const saved = await updateApplication(row.jobId, { note: row.note });
    Object.assign(row, saved);
  } catch (error) {
    ElMessage.error(error instanceof Error ? error.message : '保存失败');
  }
}

async function remove(row: Application): Promise<void> {
  try {
    await ElMessageBox.confirm(
      `删除「${row.job.title}」的投递记录？岗位本身不会被删除。`,
      '删除记录',
      { type: 'warning', confirmButtonText: '删除', cancelButtonText: '取消' },
    );
  } catch {
    return;
  }

  try {
    await removeApplication(row.jobId);
    ElMessage.success('已删除');
    await load();
  } catch (error) {
    ElMessage.error(error instanceof Error ? error.message : '删除失败');
  }
}

onMounted(async () => {
  await Promise.all([load(), loadTargets()]);
});
</script>

<template>
  <section class="page">
    <div class="page-head">
      <h1>投递跟踪</h1>
      <span class="muted small">记录投了谁、到哪一步、什么时候该跟进</span>
    </div>

    <el-row :gutter="12" class="stats-row">
      <el-col :span="4">
        <el-card shadow="never" class="stat">
          <div class="stat-num">{{ stats?.appliedTotal ?? 0 }}</div>
          <div class="muted small">已投</div>
        </el-card>
      </el-col>
      <el-col :span="4">
        <el-card shadow="never" class="stat">
          <div class="stat-num">{{ stats?.interviewTotal ?? 0 }}</div>
          <div class="muted small">进入面试</div>
        </el-card>
      </el-col>
      <el-col :span="4">
        <el-card shadow="never" class="stat">
          <div class="stat-num">{{ stats?.offerTotal ?? 0 }}</div>
          <div class="muted small">Offer</div>
        </el-card>
      </el-col>
      <el-col :span="4">
        <el-card shadow="never" class="stat">
          <div class="stat-num">{{ percent(stats?.applyToInterview ?? null) }}</div>
          <div class="muted small">投递 → 面试</div>
        </el-card>
      </el-col>
      <el-col :span="4">
        <el-card shadow="never" class="stat">
          <div class="stat-num">{{ percent(stats?.interviewToOffer ?? null) }}</div>
          <div class="muted small">面试 → Offer</div>
        </el-card>
      </el-col>
      <el-col :span="4">
        <el-card shadow="never" class="stat">
          <div class="stat-num" :class="{ warn: (stats?.dueFollowUps.length ?? 0) > 0 }">
            {{ stats?.dueFollowUps.length ?? 0 }}
          </div>
          <div class="muted small">待跟进</div>
        </el-card>
      </el-col>
    </el-row>

    <el-card shadow="never" class="target-card">
      <div class="target-head">
        <span>目标公司（一次性资源，正式阶段再投）</span>
        <span class="muted small">已收藏 {{ targets.length }} 家</span>
      </div>
      <div class="target-row">
        <el-input
          v-model="newTarget"
          placeholder="公司名，如 腾讯 / 网易"
          style="width: 240px"
          @keyup.enter="addTarget"
        />
        <el-button type="primary" :loading="targetSaving" @click="addTarget">添加</el-button>
      </div>
      <div class="target-tags">
        <el-tag
          v-for="item in targets"
          :key="item.name"
          closable
          type="warning"
          effect="plain"
          @close="removeTarget(item.name)"
        >
          {{ item.name }}
        </el-tag>
        <span v-if="targets.length === 0" class="muted small">还没有目标公司</span>
      </div>
    </el-card>

    <el-alert
      v-if="(stats?.dueFollowUps.length ?? 0) > 0"
      type="warning"
      show-icon
      :closable="false"
      class="due-alert"
      title="这些岗位到了跟进日期还没结果，建议今天问一句"
    >
      <div v-for="item in stats?.dueFollowUps ?? []" :key="item.jobId" class="due-item">
        {{ item.job.title }} · {{ item.job.company }} —— 跟进日期 {{ item.followUpAt }}
      </div>
    </el-alert>

    <el-card shadow="never">
      <div class="toolbar">
        <el-radio-group v-model="filter" @change="load">
          <el-radio-button v-for="option in filterOptions" :key="option.value" :value="option.value">
            {{ option.label }}
          </el-radio-button>
        </el-radio-group>
        <span class="muted small">
          侦察 {{ tierCounts.recon }} · 试水 {{ tierCounts.trial }} · 正式 {{ tierCounts.formal }}
        </span>
        <span class="muted small">
          去「岗位库」点某行的「投递」即可开始跟踪
        </span>
      </div>

      <el-table v-loading="loading" :data="items" stripe>
        <el-table-column label="岗位 / 公司" min-width="240">
          <template #default="{ row }: { row: Application }">
            <div class="job-title">{{ row.job.title }}</div>
            <div class="muted small">
              {{ row.job.company }} · {{ row.job.city }} · {{ row.job.salaryText || '薪资未标' }}
              <el-tag v-if="isTarget(row.job.company)" size="small" type="warning" effect="plain">
                目标
              </el-tag>
              <el-tag v-if="row.job.archived" size="small" type="info" effect="plain">已归档</el-tag>
            </div>
          </template>
        </el-table-column>

        <el-table-column label="分数" width="80" align="center">
          <template #default="{ row }: { row: Application }">
            <el-tag v-if="row.job.bestScore !== null" effect="light">
              {{ row.job.bestScore.toFixed(0) }}
            </el-tag>
            <span v-else class="muted">—</span>
          </template>
        </el-table-column>

        <el-table-column label="层级" width="110">
          <template #default="{ row }: { row: Application }">
            <el-select
              :model-value="row.tier"
              size="small"
              @change="(value: ApplicationTier) => changeTier(row, value)"
            >
              <el-option
                v-for="meta in TIER_META"
                :key="meta.value"
                :label="meta.label"
                :value="meta.value"
              />
            </el-select>
          </template>
        </el-table-column>

        <el-table-column label="状态" width="120">
          <template #default="{ row }: { row: Application }">
            <el-select
              :model-value="row.status"
              size="small"
              @change="(value: ApplicationStatus) => changeStatus(row, value)"
            >
              <el-option
                v-for="meta in STATUS_META"
                :key="meta.value"
                :label="meta.label"
                :value="meta.value"
              />
            </el-select>
          </template>
        </el-table-column>

        <el-table-column label="投递日期" width="150">
          <template #default="{ row }: { row: Application }">
            <el-date-picker
              :model-value="row.appliedAt.slice(0, 10)"
              type="date"
              size="small"
              value-format="YYYY-MM-DD"
              placeholder="未设置"
              style="width: 130px"
              @update:model-value="(value: string) => changeApplied(row, value)"
            />
          </template>
        </el-table-column>

        <el-table-column label="跟进日期" width="150">
          <template #default="{ row }: { row: Application }">
            <el-date-picker
              :model-value="row.followUpAt"
              type="date"
              size="small"
              value-format="YYYY-MM-DD"
              placeholder="设置提醒"
              style="width: 130px"
              @update:model-value="(value: string) => changeFollowUp(row, value)"
            />
          </template>
        </el-table-column>

        <el-table-column label="备注" min-width="200">
          <template #default="{ row }: { row: Application }">
            <el-input
              v-model="row.note"
              size="small"
              placeholder="一面问了什么 / HR 说什么时候回复"
              @change="changeNote(row)"
            />
          </template>
        </el-table-column>

        <el-table-column label="操作" width="120" align="center">
          <template #default="{ row }: { row: Application }">
            <el-button link type="primary" @click="openChat(row)">话术</el-button>
            <el-button link type="danger" @click="remove(row)">删除</el-button>
          </template>
        </el-table-column>
      </el-table>

      <el-empty v-if="!loading && items.length === 0" description="还没有投递记录" />
    </el-card>

    <el-dialog v-model="chatVisible" title="HR 话术建议" width="760px">
      <div class="muted small chat-job">
        {{ chatJob?.job.title }} · {{ chatJob?.job.company }} ·
        {{ chatJob?.job.salaryText || '薪资未标' }}
      </div>

      <el-input
        v-model="chatMessage"
        type="textarea"
        :rows="5"
        placeholder="把 HR 刚发的消息粘进来，例如：『你好，看你的经历挺匹配的，期望薪资多少？方便什么时候面试？』"
      />
      <div class="chat-actions">
        <el-button type="primary" :loading="chatLoading" @click="generateReply">
          生成 3 条回复
        </el-button>
        <span class="muted small">不自动发送，复制后自己发</span>
      </div>

      <template v-if="chatResult">
        <div v-for="item in chatResult.replies" :key="item.tone" class="chat-reply">
          <div class="chat-reply-head">
            <el-tag size="small" effect="plain">{{ item.tone }}</el-tag>
            <el-button text type="primary" size="small" @click="copyReply(item.text)">复制</el-button>
          </div>
          <div class="chat-reply-text">{{ item.text }}</div>
        </div>

        <el-alert
          v-if="chatResult.tips.length > 0"
          type="info"
          :closable="false"
          show-icon
          title="发之前注意"
          class="chat-tips"
        >
          <ul class="chat-tip-list">
            <li v-for="tip in chatResult.tips" :key="tip">{{ tip }}</li>
          </ul>
        </el-alert>
      </template>
    </el-dialog>
  </section>
</template>

<style scoped>
.page-head {
  display: flex;
  align-items: baseline;
  gap: 12px;
  margin-bottom: 12px;
}

.page-head h1 {
  margin: 0;
  font-size: 22px;
}

.stats-row {
  margin-bottom: 12px;
}

.stat {
  text-align: center;
}

.stat-num {
  font-size: 22px;
  font-weight: 600;
}

.stat-num.warn {
  color: var(--el-color-warning);
}

.due-alert {
  margin-bottom: 12px;
}

.target-card {
  margin-bottom: 12px;
}

.target-head {
  display: flex;
  justify-content: space-between;
  align-items: baseline;
  gap: 12px;
  margin-bottom: 8px;
}

.target-row {
  display: flex;
  gap: 10px;
  margin-bottom: 8px;
}

.target-tags {
  display: flex;
  gap: 8px;
  flex-wrap: wrap;
}

.chat-job {
  margin-bottom: 8px;
}

.chat-actions {
  display: flex;
  align-items: center;
  gap: 10px;
  margin: 10px 0;
}

.chat-reply {
  padding: 10px;
  border: 1px solid var(--el-border-color-lighter);
  border-radius: 6px;
  margin-bottom: 8px;
}

.chat-reply-head {
  display: flex;
  justify-content: space-between;
  align-items: center;
  margin-bottom: 6px;
}

.chat-reply-text {
  line-height: 1.6;
  white-space: pre-wrap;
}

.chat-tips {
  margin-top: 10px;
}

.chat-tip-list {
  margin: 4px 0 0;
  padding-left: 18px;
}

.due-item {
  font-size: 13px;
  margin-top: 4px;
}

.toolbar {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 12px;
  margin-bottom: 12px;
  flex-wrap: wrap;
}
</style>
