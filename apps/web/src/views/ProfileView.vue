<template>
  <section class="page">
    <header class="page-head">
      <h1>结构化档案</h1>
      <span class="muted small">基于当前启用简历生成：定位、优势、差距、方向、改写原则</span>
      <el-button type="primary" :loading="generating" @click="generate">
        {{ profile ? '重新生成' : '生成档案' }}
      </el-button>
    </header>

    <div v-if="profile" class="reuse-bar">
      <span class="muted small">复用：</span>
      <el-button size="small" @click="copyText(profile.headline)">复制定位</el-button>
      <el-button size="small" @click="copyText(profile.directions.join('\n'))">复制方向</el-button>
      <el-button size="small" @click="copyText(profile.rewritePrinciples.join('\n'))">
        复制改写原则
      </el-button>
      <el-button size="small" type="primary" plain @click="applyToSummary">
        写入简历摘要
      </el-button>
    </div>

    <div v-if="loading" v-loading="true" class="loading-box" />
    <el-empty v-else-if="!profile" description="还没有档案，点右上角「生成档案」（一次模型调用）" />

    <template v-else>
      <el-card shadow="never" class="headline-card">
        <div class="headline">{{ profile.headline }}</div>
        <div class="muted small">
          生成于 {{ new Date(profile.createdAt).toLocaleString('zh-CN', { hour12: false }) }}
        </div>
      </el-card>

      <el-row :gutter="12">
        <el-col :span="12">
          <el-card shadow="never">
            <template #header><span>基本信息</span></template>
            <div class="info-row"><span class="muted">姓名</span><span>{{ profile.basicInfo.name || '—' }}</span></div>
            <div class="info-row"><span class="muted">年限</span><span>{{ profile.basicInfo.years || '—' }}</span></div>
            <div class="info-row"><span class="muted">城市</span><span>{{ profile.basicInfo.city || '—' }}</span></div>
            <div class="info-row"><span class="muted">学历</span><span>{{ profile.basicInfo.degree || '—' }}</span></div>
            <div class="info-row"><span class="muted">期望</span><span>{{ profile.basicInfo.expectedSalary || '—' }}</span></div>
          </el-card>
        </el-col>
        <el-col :span="12">
          <el-card shadow="never">
            <template #header><span>推荐方向</span></template>
            <div class="direction-list">
              <el-tag v-for="item in profile.directions" :key="item" type="success" effect="plain">
                {{ item }}
              </el-tag>
            </div>
          </el-card>
        </el-col>
      </el-row>

      <el-card shadow="never" class="section-card">
        <template #header><span>优势（来自简历事实）</span></template>
        <ul class="text-list">
          <li v-for="item in profile.strengths" :key="item">{{ item }}</li>
        </ul>
      </el-card>

      <el-card shadow="never" class="section-card">
        <template #header><span>能力差距</span></template>
        <div v-for="gap in profile.gaps" :key="gap.skill" class="gap-row">
          <el-tag type="warning" effect="plain">{{ gap.skill }}</el-tag>
          <div class="gap-text">
            <div class="small"><b>为什么：</b>{{ gap.why }}</div>
            <div class="small"><b>怎么补：</b>{{ gap.how }}</div>
          </div>
        </div>
        <div v-if="profile.gaps.length === 0" class="muted small">没有明显差距</div>
      </el-card>

      <el-card shadow="never" class="section-card">
        <template #header><span>简历改写原则</span></template>
        <ol class="text-list">
          <li v-for="item in profile.rewritePrinciples" :key="item">{{ item }}</li>
        </ol>
      </el-card>
    </template>
  </section>
</template>

<script setup lang="ts">
import type { ProfileSnapshot } from '@gap/shared';
import { ElMessage, ElMessageBox } from 'element-plus';
import { onMounted, ref } from 'vue';
import { applyProfileSummary, fetchProfile, generateProfile } from '@/api/profile';

const profile = ref<ProfileSnapshot | null>(null);
const loading = ref(true);
const generating = ref(false);

async function load(): Promise<void> {
  try {
    profile.value = await fetchProfile();
  } catch {
    profile.value = null;
  } finally {
    loading.value = false;
  }
}

async function generate(): Promise<void> {
  generating.value = true;
  try {
    profile.value = await generateProfile();
    ElMessage.success('档案已生成');
  } catch (error) {
    ElMessage.error(error instanceof Error ? error.message : '生成失败');
  } finally {
    generating.value = false;
  }
}

onMounted(load);

async function copyText(text: string): Promise<void> {
  try {
    await navigator.clipboard.writeText(text);
    ElMessage.success('已复制');
  } catch {
    ElMessage.warning('复制失败，请手动选中');
  }
}

async function applyToSummary(): Promise<void> {
  try {
    await ElMessageBox.confirm(
      '会把「定位 + 推荐方向」加到当前简历摘要最前面（保留原摘要）。之后重新匹配才会用上新摘要。',
      '写入简历摘要',
      { type: 'warning', confirmButtonText: '写入', cancelButtonText: '取消' },
    );
  } catch {
    return;
  }

  try {
    await applyProfileSummary();
    ElMessage.success('已写入简历摘要，记得重新匹配');
  } catch (error) {
    ElMessage.error(error instanceof Error ? error.message : '写入失败');
  }
}
</script>

<style scoped>
.page {
  display: flex;
  flex-direction: column;
  gap: 12px;
}

.page-head {
  display: flex;
  align-items: baseline;
  gap: 12px;
  flex-wrap: wrap;
}

.page-head h1 {
  margin: 0;
  font-size: 20px;
}

.page-head .el-button {
  margin-left: auto;
}

.reuse-bar {
  display: flex;
  align-items: center;
  gap: 8px;
  flex-wrap: wrap;
}

.loading-box {
  height: 200px;
}

.headline-card .headline {
  font-size: 17px;
  font-weight: 600;
  margin-bottom: 6px;
}

.info-row {
  display: flex;
  justify-content: space-between;
  padding: 4px 0;
}

.direction-list {
  display: flex;
  flex-wrap: wrap;
  gap: 8px;
}

.section-card {
  margin-top: 0;
}

.text-list {
  margin: 0;
  padding-left: 18px;
  line-height: 1.8;
}

.gap-row {
  display: flex;
  gap: 10px;
  padding: 8px 0;
  border-bottom: 1px solid var(--el-border-color-lighter);
}

.gap-row:last-child {
  border-bottom: none;
}

.gap-text {
  flex: 1;
}

.muted {
  color: var(--el-text-color-secondary);
}

.small {
  font-size: 12px;
}
</style>
