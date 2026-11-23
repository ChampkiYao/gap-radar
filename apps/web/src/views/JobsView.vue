<script setup lang="ts">
/**
 * 岗位库页：筛选栏 + 表格 + JD 详情抽屉 + JSON 导入。
 *
 * 页面自己不做数据请求，全部走 store —— 这样「筛选条件跨页面保留」是免费的。
 */
import { computed, onMounted, ref } from 'vue';
import { ElMessage } from 'element-plus';
import type { JobListItem } from '@gap/shared';
import { importJobs } from '@/api/jobs';
import { useJobsStore } from '@/stores/jobs';

const store = useJobsStore();
const fileInput = ref<HTMLInputElement | null>(null);
const importing = ref(false);

const salaryHint = computed(() => {
  const range = store.filters?.salaryRange;
  if (!range || range.min === null || range.max === null) return '';
  return `当前库：${range.min}K ~ ${range.max}K`;
});

onMounted(async () => {
  await Promise.all([store.load(), store.loadFilters()]);
});

/** 表格行点击 → 打开 JD 抽屉。 */
function onRowClick(row: JobListItem): void {
  void store.openDetail(row.id);
}

/** 分页变化：直接改 store 里的 page 再查。 */
async function onPageChange(page: number): Promise<void> {
  store.query.page = page;
  await store.load();
}

async function onPageSizeChange(size: number): Promise<void> {
  store.query.pageSize = size;
  store.query.page = 1;
  await store.load();
}

/** 选文件 → 解析 → 交给后端导入。 */
async function onFileChange(event: Event): Promise<void> {
  const target = event.target as HTMLInputElement;
  const file = target.files?.[0];
  if (!file) return;

  importing.value = true;
  try {
    const text = await file.text();
    const parsed: unknown = JSON.parse(text);

    const items =
      Array.isArray(parsed) ? parsed
      : typeof parsed === 'object' && parsed !== null && 'items' in parsed
        ? (parsed as { items: unknown }).items
        : null;

    if (!Array.isArray(items)) {
      ElMessage.error('文件结构不对：需要数组，或 { source, items[] }');
      return;
    }

    const summary = await importJobs(items);
    ElMessage.success(
      `导入完成：收到 ${summary.received}，新增 ${summary.inserted}，更新 ${summary.updated}` +
        (summary.invalid.length > 0 ? `，无效 ${summary.invalid.length}` : ''),
    );
    await store.refreshAfterImport();
  } catch (error) {
    ElMessage.error(error instanceof Error ? error.message : '导入失败');
  } finally {
    importing.value = false;
    target.value = '';
  }
}

/** 时间展示：ISO → 本地 `2026-11-20 21:56`。 */
function formatDate(iso: string): string {
  const date = new Date(iso);
  if (Number.isNaN(date.getTime())) return iso;
  return date.toLocaleString('zh-CN', { hour12: false, month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit' });
}

/** 分数染色：80+ 绿、60+ 蓝、其余灰。 */
function scoreType(score: number | null): 'success' | 'primary' | 'info' {
  if (score === null) return 'info';
  if (score >= 80) return 'success';
  if (score >= 60) return 'primary';
  return 'info';
}
</script>

<template>
  <section class="page">
    <header class="page-head">
      <h1 class="page-title">岗位库</h1>
      <el-tag type="info" effect="plain">共 {{ store.total }} 条</el-tag>
      <div class="head-actions">
        <el-button :loading="importing" @click="fileInput?.click()">导入 JSON</el-button>
        <input
          ref="fileInput"
          type="file"
          accept="application/json,.json"
          hidden
          @change="onFileChange"
        >
      </div>
    </header>

    <el-card shadow="never" class="filter-card">
      <div class="filters">
        <el-input
          v-model="store.query.q"
          placeholder="岗位 / 公司关键词"
          clearable
          class="w-240"
          @keyup.enter="store.applyFilters()"
        />
        <el-select
          v-model="store.query.exp"
          placeholder="经验"
          clearable
          class="w-140"
        >
          <el-option
            v-for="exp in store.filters?.experiences ?? []"
            :key="exp"
            :label="exp"
            :value="exp"
          />
        </el-select>
        <div class="salary-range">
          <el-input-number
            v-model="store.query.salaryMin"
            :min="0"
            :max="200"
            :controls="false"
            placeholder="最低"
            class="w-90"
          />
          <span class="dash">-</span>
          <el-input-number
            v-model="store.query.salaryMax"
            :min="0"
            :max="200"
            :controls="false"
            placeholder="最高"
            class="w-90"
          />
          <span class="unit">K</span>
        </div>
        <el-checkbox v-model="store.query.onlyUnmatched">仅未匹配</el-checkbox>
        <el-select v-model="store.query.sort" class="w-140">
          <el-option label="最新抓取" value="fetched_desc" />
          <el-option label="薪资最高" value="salary_desc" />
          <el-option label="匹配分" value="score_desc" />
        </el-select>
        <el-button type="primary" @click="store.applyFilters()">查询</el-button>
        <el-button @click="store.resetFilters()">重置</el-button>
        <span class="salary-hint">{{ salaryHint }}</span>
      </div>
    </el-card>

    <el-alert v-if="store.error" :title="store.error" type="error" show-icon :closable="false" />

    <el-card shadow="never" class="table-card">
      <el-table
        v-loading="store.loading"
        :data="store.items"
        row-key="id"
        stripe
        class="jobs-table"
        @row-click="onRowClick"
      >
        <el-table-column label="岗位 / 公司" min-width="260">
          <template #default="{ row }: { row: JobListItem }">
            <div class="job-title">{{ row.title }}</div>
            <div class="job-company">{{ row.company }} · {{ row.city }}{{ row.area ? `·${row.area}` : '' }}</div>
          </template>
        </el-table-column>

        <el-table-column label="薪资" width="140">
          <template #default="{ row }: { row: JobListItem }">
            <span class="mono-num salary">{{ row.salaryText || '未标' }}</span>
            <div v-if="row.salaryMonths > 12" class="small">{{ row.salaryMonths }} 薪</div>
          </template>
        </el-table-column>

        <el-table-column label="经验 / 学历" width="140">
          <template #default="{ row }: { row: JobListItem }">
            <div class="small">{{ row.experience || '不限' }}</div>
            <div class="small muted">{{ row.degree || '不限' }}</div>
          </template>
        </el-table-column>

        <el-table-column label="技能" min-width="220">
          <template #default="{ row }: { row: JobListItem }">
            <div class="skills">
              <el-tag
                v-for="skill in row.skills.slice(0, 3)"
                :key="skill"
                size="small"
                effect="plain"
                class="skill-tag"
              >
                {{ skill }}
              </el-tag>
              <el-tooltip
                v-if="row.skills.length > 3"
                :content="row.skills.slice(3).join('、')"
                placement="top"
              >
                <el-tag size="small" type="info" effect="plain">+{{ row.skills.length - 3 }}</el-tag>
              </el-tooltip>
            </div>
          </template>
        </el-table-column>

        <el-table-column label="匹配" width="90" align="center">
          <template #default="{ row }: { row: JobListItem }">
            <el-tag v-if="row.bestScore !== null" :type="scoreType(row.bestScore)" effect="light">
              {{ row.bestScore.toFixed(0) }}
            </el-tag>
            <span v-else class="muted">—</span>
          </template>
        </el-table-column>

        <el-table-column label="抓取" width="110" align="right">
          <template #default="{ row }: { row: JobListItem }">
            <span class="small muted mono-num">{{ formatDate(row.fetchedAt) }}</span>
          </template>
        </el-table-column>
      </el-table>

      <div class="pager">
        <el-pagination
          :current-page="store.query.page"
          :page-size="store.query.pageSize"
          :page-sizes="[10, 20, 50, 100]"
          :total="store.total"
          layout="total, sizes, prev, pager, next"
          background
          @current-change="onPageChange"
          @size-change="onPageSizeChange"
        />
      </div>
    </el-card>

    <el-drawer v-model="store.detailVisible" title="岗位详情" size="640px">
      <div v-loading="store.detailLoading" class="drawer-body">
        <template v-if="store.detail">
          <h2 class="drawer-title">{{ store.detail.title }}</h2>
          <div class="drawer-meta">
            <el-tag effect="plain">{{ store.detail.salaryText || '未标薪资' }}</el-tag>
            <el-tag type="info" effect="plain">{{ store.detail.experience || '经验不限' }}</el-tag>
            <el-tag type="info" effect="plain">{{ store.detail.degree || '学历不限' }}</el-tag>
            <el-tag type="info" effect="plain">{{ store.detail.city }}{{ store.detail.area }}</el-tag>
          </div>

          <div class="drawer-section">
            <div class="section-label">技能要求</div>
            <div class="skills">
              <el-tag
                v-for="skill in store.detail.skills"
                :key="skill"
                size="small"
                effect="plain"
                class="skill-tag"
              >
                {{ skill }}
              </el-tag>
              <span v-if="store.detail.skills.length === 0" class="muted">无技能标签</span>
            </div>
          </div>

          <div class="drawer-section">
            <div class="section-label">JD 原文</div>
            <pre class="jd-text">{{ store.detail.jdText || '（没有抓到 JD 正文）' }}</pre>
          </div>

          <div class="drawer-footer">
            <a :href="store.detail.url" target="_blank" rel="noreferrer">在 BOSS 打开</a>
            <span class="muted small">抓取于 {{ formatDate(store.detail.fetchedAt) }}</span>
          </div>
        </template>
      </div>
    </el-drawer>
  </section>
</template>

<style scoped>
.head-actions {
  margin-left: auto;
  display: flex;
  gap: 8px;
}

.filter-card {
  margin-bottom: 12px;
}

.filters {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  gap: 8px;
}

.w-240 {
  width: 240px;
}

.w-140 {
  width: 140px;
}

.w-90 {
  width: 90px;
}

.salary-range {
  display: flex;
  align-items: center;
  gap: 6px;
}

.dash,
.unit {
  color: var(--el-text-color-secondary);
  font-size: 13px;
}

.salary-hint {
  margin-left: auto;
  color: var(--el-text-color-secondary);
  font-size: 12px;
}

.table-card :deep(.el-table__row) {
  cursor: pointer;
}

.job-title {
  font-weight: 500;
  line-height: 1.4;
}

.job-company {
  font-size: 12px;
  color: var(--el-text-color-secondary);
  margin-top: 2px;
}

.salary {
  font-weight: 600;
}

.small {
  font-size: 12px;
}

.muted {
  color: var(--el-text-color-secondary);
}

.skills {
  display: flex;
  flex-wrap: wrap;
  gap: 4px;
}

.skill-tag {
  margin: 0;
}

.pager {
  display: flex;
  justify-content: flex-end;
  margin-top: 12px;
}

.drawer-body {
  min-height: 200px;
}

.drawer-title {
  margin: 0 0 10px;
  font-size: 18px;
}

.drawer-meta {
  display: flex;
  flex-wrap: wrap;
  gap: 6px;
  margin-bottom: 16px;
}

.drawer-section {
  margin-bottom: 16px;
}

.section-label {
  font-size: 13px;
  color: var(--el-text-color-secondary);
  margin-bottom: 6px;
}

.jd-text {
  margin: 0;
  padding: 12px;
  background: var(--el-fill-color-light);
  border-radius: 6px;
  font-size: 13px;
  line-height: 1.7;
  white-space: pre-wrap;
  word-break: break-word;
  max-height: 420px;
  overflow: auto;
  font-family: inherit;
}

.drawer-footer {
  display: flex;
  justify-content: space-between;
  align-items: center;
  border-top: 1px solid var(--el-border-color-lighter);
  padding-top: 10px;
}
</style>
