<script setup lang="ts">
/**
 * 转岗路径页：选一个目标角色，看「现在能复用什么、还要补什么、先补哪个」。
 *
 * 数据全部来自在库岗位的技能需求，不调模型；换目标角色只是一次查询。
 */
import { onMounted, ref } from 'vue';
import { ElMessage } from 'element-plus';
import type { CareerPath, CareerRole } from '@gap/shared';
import { fetchCareerPath, fetchCareerRoles } from '@/api/career';

const roles = ref<CareerRole[]>([]);
const activeKeyword = ref('');
const path = ref<CareerPath | null>(null);
const loading = ref(false);
const rolesLoading = ref(false);

async function loadRoles(): Promise<void> {
  rolesLoading.value = true;
  try {
    roles.value = await fetchCareerRoles();
    const first = roles.value[0];
    if (first) await selectRole(first.label);
  } catch (error) {
    ElMessage.error(error instanceof Error ? error.message : '加载转岗目标失败');
  } finally {
    rolesLoading.value = false;
  }
}

async function selectRole(label: string): Promise<void> {
  activeKeyword.value = label;
  loading.value = true;
  try {
    path.value = await fetchCareerPath(label);
  } catch (error) {
    ElMessage.error(error instanceof Error ? error.message : '加载路径失败');
  } finally {
    loading.value = false;
  }
}

function salaryText(min: number | null, max: number | null): string {
  if (min === null && max === null) return '薪资未标';
  return `${min ?? '?'}K ~ ${max ?? '?'}K`;
}

onMounted(loadRoles);
</script>

<template>
  <section class="page">
    <div class="page-head">
      <h1>转岗路径</h1>
      <span class="muted small">从现在的简历出发，到目标角色还差哪几步</span>
    </div>

    <el-card v-loading="rolesLoading" shadow="never" class="role-card">
      <div class="role-list">
        <div
          v-for="role in roles"
          :key="role.key"
          class="role-item"
          :class="{ active: role.label === activeKeyword }"
          @click="selectRole(role.label)"
        >
          <div class="role-label">{{ role.label }}</div>
          <div class="muted small">
            {{ role.jobCount }} 个在库岗位 · {{ salaryText(role.salaryMin, role.salaryMax) }}
          </div>
        </div>
        <el-empty v-if="!rolesLoading && roles.length === 0" description="岗位库里还没有可转的目标角色" />
      </div>
    </el-card>

    <el-card v-if="path" v-loading="loading" shadow="never" class="path-card">
      <template #header>
        <div class="path-head">
          <span>到「{{ path.keyword }}」的路径</span>
          <span class="muted small">
            {{ path.jobCount }} 个目标岗位 · {{ salaryText(path.salaryMin, path.salaryMax) }}
          </span>
        </div>
      </template>

      <el-alert
        v-if="!path.resumeName"
        type="warning"
        :closable="false"
        show-icon
        title="还没有启用的简历：去「简历」页填一份，路径才有意义"
      />

      <template v-else>
        <div class="readiness">
          <el-progress
            :percentage="path.readiness"
            :stroke-width="12"
            :status="path.readiness >= 70 ? 'success' : undefined"
          />
          <span class="muted small">
            按目标岗位的技能需求加权：你已经覆盖 {{ path.readiness }}%
          </span>
        </div>

        <div v-if="path.sharedSkills.length > 0" class="section">
          <div class="section-label">现在就能复用的技能</div>
          <el-tag
            v-for="skill in path.sharedSkills"
            :key="skill"
            size="small"
            type="success"
            effect="plain"
            class="chip"
          >
            {{ skill }}
          </el-tag>
        </div>

        <div v-for="phase in path.phases" :key="phase.title" class="section">
          <div class="section-label">{{ phase.title }}</div>
          <div class="phase-items">
            <div v-for="item in phase.items" :key="item.skill" class="phase-item">
              <span class="skill-name">{{ item.skill }}</span>
              <span class="muted small">{{ item.count }} 个岗位要求</span>
            </div>
          </div>
        </div>

        <div v-if="path.phases.length === 0" class="section">
          <el-alert type="success" :closable="false" show-icon title="目标岗位要求的技能你已经覆盖了，可以直接投" />
        </div>

        <div class="section">
          <div class="section-label">目标岗位样例</div>
          <div v-for="job in path.sampleJobs" :key="job.id" class="sample-job">
            <span>{{ job.title }}</span>
            <span class="muted small">{{ job.company }} · {{ job.salaryText || '薪资未标' }}</span>
          </div>
        </div>
      </template>
    </el-card>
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

.role-card {
  margin-bottom: 12px;
}

.role-list {
  display: flex;
  gap: 10px;
  flex-wrap: wrap;
}

.role-item {
  border: 1px solid var(--el-border-color-lighter);
  border-radius: 8px;
  padding: 10px 14px;
  cursor: pointer;
  min-width: 180px;
  transition: all 0.15s;
}

.role-item:hover,
.role-item.active {
  border-color: var(--el-color-primary);
  background: var(--el-color-primary-light-9);
}

.role-label {
  font-weight: 600;
  margin-bottom: 2px;
}

.path-head {
  display: flex;
  justify-content: space-between;
  align-items: baseline;
  gap: 12px;
  flex-wrap: wrap;
}

.readiness {
  display: flex;
  align-items: center;
  gap: 12px;
  margin-bottom: 8px;
}

.readiness :deep(.el-progress) {
  flex: 1;
}

.section {
  margin-top: 16px;
}

.section-label {
  font-weight: 600;
  margin-bottom: 8px;
}

.phase-items {
  display: flex;
  flex-wrap: wrap;
  gap: 8px;
}

.phase-item {
  border: 1px solid var(--el-border-color-lighter);
  border-radius: 6px;
  padding: 6px 10px;
  display: flex;
  gap: 8px;
  align-items: baseline;
}

.skill-name {
  font-weight: 500;
}

.sample-job {
  display: flex;
  justify-content: space-between;
  gap: 12px;
  padding: 6px 0;
  border-bottom: 1px dashed var(--el-border-color-lighter);
  font-size: 14px;
}
</style>
