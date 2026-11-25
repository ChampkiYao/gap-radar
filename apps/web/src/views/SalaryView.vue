<script setup lang="ts">
/**
 * 薪资基准页：按关键词/城市看薪资分位，以及「匹配分越高，薪资是否越高」。
 */
import { onMounted, ref } from 'vue';
import { ElMessage } from 'element-plus';
import type { SalaryBenchmark } from '@gap/shared';
import { fetchSalaryBenchmark } from '@/api/salary';
import { fetchProfileSettings } from '@/api/settings';

const keyword = ref('前端');
const city = ref('深圳');
const data = ref<SalaryBenchmark | null>(null);
const loading = ref(false);

async function load(): Promise<void> {
  loading.value = true;
  try {
    data.value = await fetchSalaryBenchmark(keyword.value, city.value);
  } catch (error) {
    ElMessage.error(error instanceof Error ? error.message : '查询失败');
  } finally {
    loading.value = false;
  }
}

function bucketWidth(count: number): string {
  const max = Math.max(...(data.value?.buckets.map((item) => item.count) ?? [1]), 1);
  return `${Math.round((count / max) * 100)}%`;
}

onMounted(async () => {
  try {
    const profile = await fetchProfileSettings();
    if (profile.targetDirections) keyword.value = profile.targetDirections;
  } catch {
    // 没配置就用默认关键词
  }

  await load();
});
</script>

<template>
  <section class="page">
    <div class="page-head">
      <h1>薪资基准</h1>
      <span class="muted small">同关键词岗位的薪资分布 + 匹配分档对应薪资</span>
    </div>

    <el-card shadow="never" class="toolbar-card">
      <div class="toolbar">
        <el-input v-model="keyword" placeholder="岗位关键词，如 前端" style="width: 200px" @keyup.enter="load" />
        <el-input v-model="city" placeholder="城市，如 深圳（留空=全部）" style="width: 220px" @keyup.enter="load" />
        <el-button type="primary" :loading="loading" @click="load">查询</el-button>
        <span v-if="data" class="muted small">样本 {{ data.count }} 个岗位（仅统计薪资完整的）</span>
      </div>
    </el-card>

    <template v-if="data">
      <el-row :gutter="12" class="stat-row">
        <el-col :span="6">
          <el-card shadow="never" class="stat"><div class="stat-num">{{ data.count }}</div><div class="muted small">样本数</div></el-card>
        </el-col>
        <el-col :span="6">
          <el-card shadow="never" class="stat"><div class="stat-num">{{ data.p25 ?? '—' }}K</div><div class="muted small">P25</div></el-card>
        </el-col>
        <el-col :span="6">
          <el-card shadow="never" class="stat"><div class="stat-num">{{ data.p50 ?? '—' }}K</div><div class="muted small">P50（中位数）</div></el-card>
        </el-col>
        <el-col :span="6">
          <el-card shadow="never" class="stat"><div class="stat-num">{{ data.p75 ?? '—' }}K</div><div class="muted small">P75</div></el-card>
        </el-col>
      </el-row>

      <el-card shadow="never" class="block">
        <template #header><span>薪资分布</span></template>
        <div v-for="bucket in data.buckets" :key="bucket.label" class="bucket-row">
          <span class="bucket-label">{{ bucket.label }}</span>
          <div class="bucket-bar"><div class="bucket-fill" :style="{ width: bucketWidth(bucket.count) }" /></div>
          <span class="muted small mono-num">{{ bucket.count }}</span>
        </div>
      </el-card>

      <el-card shadow="never" class="block">
        <template #header><span>匹配分档 → 平均薪资</span></template>
        <el-table :data="data.scoreBands" size="small">
          <el-table-column prop="band" label="匹配分" />
          <el-table-column label="平均薪资" width="140">
            <template #default="{ row }">{{ row.avgSalary === null ? '—' : row.avgSalary + 'K' }}</template>
          </el-table-column>
          <el-table-column prop="count" label="岗位数" width="100" />
        </el-table>
        <div class="muted small hint">
          用来判断「高分岗位是不是也给得高」；样本太少时仅供参考。
        </div>
      </el-card>
    </template>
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

.toolbar-card {
  margin-bottom: 12px;
}

.toolbar {
  display: flex;
  align-items: center;
  gap: 10px;
  flex-wrap: wrap;
}

.stat-row {
  margin-bottom: 12px;
}

.stat {
  text-align: center;
}

.stat-num {
  font-size: 24px;
  font-weight: 600;
}

.block {
  margin-bottom: 12px;
}

.bucket-row {
  display: flex;
  align-items: center;
  gap: 10px;
  padding: 4px 0;
}

.bucket-label {
  width: 70px;
  font-size: 13px;
}

.bucket-bar {
  flex: 1;
  height: 10px;
  background: var(--el-fill-color-light);
  border-radius: 5px;
  overflow: hidden;
}

.bucket-fill {
  height: 100%;
  background: var(--el-color-primary);
}

.hint {
  margin-top: 8px;
}
</style>
