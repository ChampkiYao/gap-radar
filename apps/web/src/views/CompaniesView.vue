<script setup lang="ts">
/**
 * 公司聚合页：同公司多岗位、薪资区间、活跃度与真实性提示。
 *
 * 真实性只做「提醒」：外包、重复发布、长期不更新、JD 过短、批量挂岗。
 */
import { onMounted, ref } from 'vue';
import { ElMessage } from 'element-plus';
import type { CompanyDetail, CompanySummary } from '@gap/shared';
import { fetchCompanies, fetchCompanyDetail } from '@/api/companies';

const items = ref<CompanySummary[]>([]);
const loading = ref(false);
const keyword = ref('');

const detailVisible = ref(false);
const detailLoading = ref(false);
const detail = ref<CompanyDetail | null>(null);

async function load(): Promise<void> {
  loading.value = true;
  try {
    items.value = await fetchCompanies(keyword.value);
  } catch (error) {
    ElMessage.error(error instanceof Error ? error.message : '加载公司失败');
  } finally {
    loading.value = false;
  }
}

async function openDetail(row: CompanySummary): Promise<void> {
  detailVisible.value = true;
  detailLoading.value = true;
  detail.value = null;

  try {
    detail.value = await fetchCompanyDetail(row.name);
  } catch (error) {
    ElMessage.error(error instanceof Error ? error.message : '加载公司详情失败');
  } finally {
    detailLoading.value = false;
  }
}

function salaryText(row: CompanySummary): string {
  if (row.salaryMin === null && row.salaryMax === null) return '未标';
  return `${row.salaryMin ?? '?'}K ~ ${row.salaryMax ?? '?'}K`;
}

function formatDate(iso: string): string {
  if (!iso) return '';
  return new Date(iso).toLocaleString('zh-CN', {
    hour12: false,
    month: '2-digit',
    day: '2-digit',
    hour: '2-digit',
    minute: '2-digit',
  });
}

onMounted(load);
</script>

<template>
  <section class="page">
    <div class="page-head">
      <h1>公司</h1>
      <span class="muted small">同公司多岗位聚合 + 岗位真实性提示</span>
    </div>

    <el-card shadow="never">
      <div class="toolbar">
        <el-input
          v-model="keyword"
          placeholder="公司名关键词"
          clearable
          style="width: 240px"
          @keyup.enter="load"
        />
        <el-button type="primary" @click="load">查询</el-button>
        <span class="muted small">共 {{ items.length }} 家公司（按在招岗位数排序）</span>
      </div>

      <el-table v-loading="loading" :data="items" stripe @row-click="openDetail">
        <el-table-column label="公司" min-width="220">
          <template #default="{ row }: { row: CompanySummary }">
            <div class="company-name">
              {{ row.name }}
              <el-tag v-if="row.agency" size="small" type="danger" effect="plain">外包/人力</el-tag>
              <el-tag v-if="row.highVolume" size="small" type="warning" effect="plain">
                批量挂岗
              </el-tag>
            </div>
          </template>
        </el-table-column>

        <el-table-column label="在招" width="80" align="center">
          <template #default="{ row }: { row: CompanySummary }">
            <span class="mono-num">{{ row.jobCount }}</span>
          </template>
        </el-table-column>

        <el-table-column label="薪资区间" width="150">
          <template #default="{ row }: { row: CompanySummary }">
            <span class="mono-num">{{ salaryText(row) }}</span>
          </template>
        </el-table-column>

        <el-table-column label="技能" min-width="220">
          <template #default="{ row }: { row: CompanySummary }">
            <el-tag
              v-for="skill in row.topSkills.slice(0, 5)"
              :key="skill"
              size="small"
              effect="plain"
              class="chip"
            >
              {{ skill }}
            </el-tag>
          </template>
        </el-table-column>

        <el-table-column label="最近抓取" width="130" align="right">
          <template #default="{ row }: { row: CompanySummary }">
            <span class="small muted mono-num">{{ formatDate(row.lastFetchedAt) }}</span>
          </template>
        </el-table-column>
      </el-table>
    </el-card>

    <el-drawer v-model="detailVisible" size="720px" :title="detail?.summary.name ?? '公司详情'">
      <div v-loading="detailLoading">
        <template v-if="detail">
          <div class="detail-stats">
            <el-tag type="info" effect="plain">在招 {{ detail.summary.jobCount }}</el-tag>
            <el-tag type="info" effect="plain">{{ salaryText(detail.summary) }}</el-tag>
            <el-tag v-if="detail.summary.agency" type="danger" effect="plain">外包/人力</el-tag>
            <el-tag v-if="detail.summary.highVolume" type="warning" effect="plain">批量挂岗</el-tag>
          </div>

          <div v-if="detail.summary.topSkills.length > 0" class="detail-skills">
            <span class="muted small">高频技能：</span>
            <el-tag
              v-for="skill in detail.summary.topSkills"
              :key="skill"
              size="small"
              effect="plain"
              class="chip"
            >
              {{ skill }}
            </el-tag>
          </div>

          <el-table :data="detail.jobs" size="small" stripe>
            <el-table-column label="岗位" min-width="220">
              <template #default="{ row }: { row: CompanyDetail['jobs'][number] }">
                <div>{{ row.title }}</div>
                <div class="muted small">{{ row.salaryText || '薪资未标' }}</div>
              </template>
            </el-table-column>

            <el-table-column label="可信度" width="80" align="center">
              <template #default="{ row }: { row: CompanyDetail['jobs'][number] }">
                <el-tag
                  :type="row.authenticity.score >= 80 ? 'success' : row.authenticity.score >= 50 ? 'warning' : 'danger'"
                  effect="light"
                >
                  {{ row.authenticity.score }}
                </el-tag>
              </template>
            </el-table-column>

            <el-table-column label="提示" min-width="200">
              <template #default="{ row }: { row: CompanyDetail['jobs'][number] }">
                <el-tag
                  v-for="flag in row.authenticity.flags"
                  :key="flag.code"
                  size="small"
                  type="warning"
                  effect="plain"
                  class="chip"
                >
                  {{ flag.label }}
                </el-tag>
                <span v-if="row.authenticity.flags.length === 0" class="muted small">无明显问题</span>
              </template>
            </el-table-column>

            <el-table-column label="抓取" width="110" align="right">
              <template #default="{ row }: { row: CompanyDetail['jobs'][number] }">
                <span class="small muted mono-num">{{ formatDate(row.fetchedAt) }}</span>
              </template>
            </el-table-column>
          </el-table>
        </template>
      </div>
    </el-drawer>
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

.toolbar {
  display: flex;
  align-items: center;
  gap: 10px;
  margin-bottom: 12px;
  flex-wrap: wrap;
}

.company-name {
  display: flex;
  align-items: center;
  gap: 6px;
  font-weight: 500;
}

.detail-stats {
  display: flex;
  gap: 8px;
  flex-wrap: wrap;
  margin-bottom: 10px;
}

.detail-skills {
  display: flex;
  align-items: center;
  gap: 6px;
  flex-wrap: wrap;
  margin-bottom: 12px;
}
</style>
