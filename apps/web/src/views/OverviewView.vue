<script setup lang="ts">
/**
 * 概览页：一屏看清「有多少岗位、匹配了多少、最该补什么、采集在干嘛」。
 */
import { onMounted, ref } from 'vue';
import { useRouter } from 'vue-router';
import { ElMessage } from 'element-plus';
import type { DailyBrief, OverviewData } from '@gap/shared';
import { fetchOverview } from '@/api/overview';
import { fetchDailyBrief } from '@/api/settings';

const router = useRouter();
const data = ref<OverviewData | null>(null);
const brief = ref<DailyBrief | null>(null);
const loading = ref(false);

onMounted(async () => {
  await load();
  void loadBrief();
});

async function loadBrief(): Promise<void> {
  try {
    brief.value = await fetchDailyBrief();
  } catch {
    brief.value = null;
  }
}

async function load(): Promise<void> {
  loading.value = true;
  try {
    data.value = await fetchOverview();
  } catch (error) {
    ElMessage.error(error instanceof Error ? error.message : '加载概览失败');
  } finally {
    loading.value = false;
  }
}

function tierType(tier: string): 'danger' | 'warning' | 'info' {
  if (tier === 'P0') return 'danger';
  if (tier === 'P1') return 'warning';
  return 'info';
}
</script>

<template>
  <section v-loading="loading" class="page">
    <header class="page-head">
      <h1 class="page-title">概览</h1>
      <el-tag type="info" effect="plain">个人求职分析</el-tag>
      <div class="head-actions">
        <el-button @click="load">刷新</el-button>
      </div>
    </header>

    <el-card v-if="brief" shadow="never" class="brief-card">
      <template #header>
        <div class="brief-head">
          <span>今日简报</span>
          <span class="muted small">
            今天新增 {{ brief.newCount }} 个岗位，其中 {{ brief.highScoreCount }} 个 ≥ 80 分
          </span>
        </div>
      </template>

      <div v-for="job in brief.jobs.slice(0, 5)" :key="job.id" class="brief-item">
        <span class="brief-score">{{ job.score === null ? '—' : job.score.toFixed(0) }}</span>
        <span>{{ job.title }} · {{ job.company }}</span>
        <span class="muted small">{{ job.salaryText || '薪资未标' }}</span>
      </div>

      <div v-if="brief.jobs.length === 0" class="muted small">今天还没有新岗位</div>

      <div v-if="brief.dueFollowUps.length > 0" class="brief-due">
        待跟进：{{ brief.dueFollowUps.map((item) => item.title).join('、') }}
      </div>
    </el-card>

    <el-row :gutter="16" class="stats">
      <el-col :span="6">
        <el-card shadow="never" class="stat-card">
          <div class="stat-label">在库岗位</div>
          <div class="stat-value mono-num">{{ data?.jobs.total ?? 0 }}</div>
          <div class="stat-sub muted">
            手动 {{ data?.jobs.manual ?? 0 }} · 已归档 {{ data?.jobs.archived ?? 0 }}
          </div>
        </el-card>
      </el-col>
      <el-col :span="6">
        <el-card shadow="never" class="stat-card">
          <div class="stat-label">已匹配岗位</div>
          <div class="stat-value mono-num">{{ data?.matching.matchedJobs ?? 0 }}</div>
          <div class="stat-sub muted">共 {{ data?.matching.analyses ?? 0 }} 个批次</div>
        </el-card>
      </el-col>
      <el-col :span="6">
        <el-card shadow="never" class="stat-card">
          <div class="stat-label">平均匹配分</div>
          <div class="stat-value mono-num">{{ data?.matching.avgScore ?? '—' }}</div>
          <div class="stat-sub muted">越高越适合投</div>
        </el-card>
      </el-col>
      <el-col :span="6">
        <el-card shadow="never" class="stat-card">
          <div class="stat-label">累计花费</div>
          <div class="stat-value mono-num">${{ (data?.matching.costUsd ?? 0).toFixed(4) }}</div>
          <div class="stat-sub muted">按 .env 单价估算</div>
        </el-card>
      </el-col>
    </el-row>

    <el-row :gutter="16">
      <el-col :span="14">
        <el-card shadow="never">
          <template #header>
            <div class="card-head">
              <span>最该补的技能（来自最近一次缺口报告）</span>
              <el-button text type="primary" @click="router.push('/gap')">看完整报告</el-button>
            </div>
          </template>

          <el-empty
            v-if="!data || data.gaps.length === 0"
            description="还没有缺口报告：先去「匹配工作台」跑一轮，再生成报告"
            :image-size="80"
          />

          <div v-else class="gap-list">
            <div v-for="(gap, index) in data.gaps" :key="gap.skill" class="gap-row">
              <span class="gap-rank">{{ index + 1 }}</span>
              <span class="gap-skill">{{ gap.skill }}</span>
              <span class="mono-num small muted">出现率 {{ (gap.rate * 100).toFixed(1) }}%</span>
              <el-tag :type="tierType(gap.tier)" size="small" effect="plain">{{ gap.tier }}</el-tag>
              <span class="mono-num gap-priority">{{ gap.priority }}</span>
            </div>
          </div>
        </el-card>
      </el-col>

      <el-col :span="10">
        <el-card shadow="never" class="side-card">
          <template #header>采集状态</template>
          <div class="crawl-row">
            <span>任务总数</span>
            <b class="mono-num">{{ data?.crawl.tasks ?? 0 }}</b>
          </div>
          <div class="crawl-row">
            <span>正在运行</span>
            <b class="mono-num">{{ data?.crawl.running ?? 0 }}</b>
          </div>
          <div class="crawl-row">
            <span>最近状态</span>
            <el-tag size="small" effect="plain">{{ data?.crawl.lastStatus ?? '未运行' }}</el-tag>
          </div>
          <el-button class="full" @click="router.push('/crawl')">去采集</el-button>
        </el-card>

        <el-card shadow="never" class="side-card">
          <template #header>快捷入口</template>
          <el-button class="full" @click="router.push('/jobs')">粘贴 JD / 看岗位库</el-button>
          <el-button class="full" @click="router.push('/resume')">完善简历</el-button>
          <el-button class="full" @click="router.push('/analysis')">开始匹配</el-button>
        </el-card>
      </el-col>
    </el-row>
  </section>
</template>

<style scoped>
.brief-card {
  margin-bottom: 16px;
}

.brief-head {
  display: flex;
  justify-content: space-between;
  align-items: baseline;
  gap: 12px;
  flex-wrap: wrap;
}

.brief-item {
  display: flex;
  align-items: center;
  gap: 10px;
  padding: 4px 0;
  font-size: 14px;
}

.brief-score {
  min-width: 34px;
  text-align: center;
  font-weight: 600;
  color: var(--el-color-primary);
}

.brief-due {
  margin-top: 8px;
  font-size: 13px;
  color: var(--el-color-warning);
}

.head-actions {
  margin-left: auto;
}

.stats {
  margin-bottom: 16px;
}

.stat-card {
  height: 100%;
}

.stat-label {
  font-size: 12px;
  color: var(--el-text-color-secondary);
}

.stat-value {
  font-size: 28px;
  font-weight: 600;
  margin: 6px 0 2px;
}

.stat-sub {
  font-size: 12px;
}

.card-head {
  display: flex;
  justify-content: space-between;
  align-items: baseline;
}

.gap-list {
  display: flex;
  flex-direction: column;
}

.gap-row {
  display: flex;
  align-items: center;
  gap: 12px;
  padding: 10px 0;
  border-bottom: 1px dashed var(--el-border-color-lighter);
}

.gap-row:last-child {
  border-bottom: none;
}

.gap-rank {
  width: 22px;
  height: 22px;
  border-radius: 50%;
  background: var(--el-color-primary);
  color: #fff;
  font-size: 12px;
  display: inline-flex;
  align-items: center;
  justify-content: center;
}

.gap-skill {
  font-weight: 500;
  min-width: 120px;
}

.gap-priority {
  margin-left: auto;
  font-weight: 600;
}

.side-card {
  margin-bottom: 16px;
}

.crawl-row {
  display: flex;
  justify-content: space-between;
  padding: 6px 0;
  font-size: 13px;
  color: var(--el-text-color-regular);
}

.full {
  width: 100%;
  margin: 6px 0 0;
}

.muted {
  color: var(--el-text-color-secondary);
}

.small {
  font-size: 12px;
}
</style>
