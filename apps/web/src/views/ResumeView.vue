<script setup lang="ts">
/**
 * 简历页：左边列表、右边编辑。
 *
 * 技能用「可创建的多选」（输入新技能回车即添加），项目用动态卡片。
 * Markdown 正文先存原文，P2 再上渲染预览；现在用等宽文本区保证编辑体验。
 */
import { computed, onMounted, reactive, ref } from 'vue';
import { ElMessage } from 'element-plus';
import type { Resume, ResumeDraft } from '@gap/shared';
import {
  activateResume,
  createResume,
  fetchResumes,
  parseResumeFile,
  updateResume,
} from '@/api/resumes';

interface EditableProject {
  name: string;
  role: string;
  period: string;
  highlightsText: string;
}

interface ResumeForm {
  name: string;
  years: number | null;
  degree: string;
  city: string;
  skills: string[];
  summaryMd: string;
  projects: EditableProject[];
}

const resumes = ref<Resume[]>([]);
const editingId = ref<string | null>(null);
const loading = ref(false);
const saving = ref(false);
const uploading = ref(false);
const fileInput = ref<HTMLInputElement | null>(null);

const form = reactive<ResumeForm>(blankForm());

const activeId = computed(() => resumes.value.find((item) => item.isActive)?.id ?? null);

function blankForm(): ResumeForm {
  return {
    name: '',
    years: null,
    degree: '',
    city: '',
    skills: [],
    summaryMd: '',
    projects: [],
  };
}

function fillForm(resume: Resume): void {
  form.name = resume.name;
  form.years = resume.years;
  form.degree = resume.degree;
  form.city = resume.city;
  form.skills = [...resume.skills];
  form.summaryMd = resume.summaryMd;
  form.projects = resume.projects.map((project) => ({
    name: project.name,
    role: project.role,
    period: project.period,
    highlightsText: project.highlights.join('\n'),
  }));
}

function toPayload(): Parameters<typeof createResume>[0] {
  return {
    name: form.name.trim(),
    years: form.years,
    degree: form.degree.trim(),
    city: form.city.trim(),
    skills: form.skills,
    summaryMd: form.summaryMd,
    projects: form.projects.map((project) => ({
      name: project.name.trim(),
      role: project.role.trim(),
      period: project.period.trim(),
      highlights: project.highlightsText
        .split('\n')
        .map((line) => line.trim())
        .filter((line) => line.length > 0),
    })),
  };
}

async function load(): Promise<void> {
  loading.value = true;
  try {
    resumes.value = await fetchResumes();
    const preferred =
      resumes.value.find((item) => item.id === editingId.value) ??
      resumes.value.find((item) => item.isActive) ??
      resumes.value[0];

    if (preferred) select(preferred);
  } catch (error) {
    ElMessage.error(error instanceof Error ? error.message : '加载简历失败');
  } finally {
    loading.value = false;
  }
}

function select(resume: Resume): void {
  editingId.value = resume.id;
  fillForm(resume);
}

function createNew(): void {
  editingId.value = null;
  Object.assign(form, blankForm());
}

function addProject(): void {
  form.projects.push({ name: '', role: '', period: '', highlightsText: '' });
}

/** 上传文件 → 后端解析成草稿 → 填进表单（不自动保存，先让人核对）。 */
async function onFileChange(event: Event): Promise<void> {
  const target = event.target as HTMLInputElement;
  const file = target.files?.[0];
  if (!file) return;

  uploading.value = true;
  try {
    const draft = await parseResumeFile(file);
    applyDraft(draft, file.name);
    ElMessage.success('已解析成草稿，请核对后点「保存」');
  } catch (error) {
    ElMessage.error(error instanceof Error ? error.message : '解析失败');
  } finally {
    uploading.value = false;
    target.value = '';
  }
}

/** 用解析结果覆盖表单；作为新简历处理，避免误改已有简历。 */
function applyDraft(draft: ResumeDraft, filename: string): void {
  const fallbackName = filename.replace(/\.[^.]+$/, '');

  editingId.value = null;
  form.name = draft.name.trim() || fallbackName;
  form.years = draft.years;
  form.degree = draft.degree;
  form.city = draft.city;
  form.skills = [...draft.skills];
  form.summaryMd = draft.summaryMd;
  form.projects = draft.projects.map((project) => ({
    name: project.name,
    role: project.role,
    period: project.period,
    highlightsText: project.highlights.join('\n'),
  }));
}

function removeProject(index: number): void {
  form.projects.splice(index, 1);
}

async function save(): Promise<void> {
  if (form.name.trim().length === 0) {
    ElMessage.warning('先填个简历名称（比如「前端-3年-深圳」）');
    return;
  }

  saving.value = true;
  try {
    const saved = editingId.value
      ? await updateResume(editingId.value, toPayload())
      : await createResume(toPayload());

    editingId.value = saved.id;
    ElMessage.success('已保存');
    await load();
  } catch (error) {
    ElMessage.error(error instanceof Error ? error.message : '保存失败');
  } finally {
    saving.value = false;
  }
}

async function activate(): Promise<void> {
  if (!editingId.value) {
    ElMessage.warning('先保存简历');
    return;
  }
  try {
    await activateResume(editingId.value);
    ElMessage.success('已设为当前简历');
    await load();
  } catch (error) {
    ElMessage.error(error instanceof Error ? error.message : '设置失败');
  }
}

onMounted(load);
</script>

<template>
  <section class="page">
    <header class="page-head">
      <h1 class="page-title">简历</h1>
      <el-tag v-if="activeId" type="success" effect="plain">已有一份启用中</el-tag>
      <div class="head-actions">
        <el-button :loading="uploading" @click="fileInput?.click()">上传简历文件</el-button>
        <input
          ref="fileInput"
          type="file"
          accept=".pdf,.docx,.md,.markdown,.txt"
          hidden
          @change="onFileChange"
        >
        <el-button @click="createNew">新建空白</el-button>
        <el-button type="primary" :loading="saving" @click="save">保存</el-button>
      </div>
    </header>

    <el-row :gutter="16">
      <el-col :span="7">
        <el-card v-loading="loading" shadow="never" class="list-card">
          <template #header>我的简历</template>

          <el-empty v-if="resumes.length === 0" description="还没有简历，右边直接填一份" :image-size="80" />

          <div
            v-for="resume in resumes"
            :key="resume.id"
            class="resume-item"
            :class="{ active: resume.id === editingId }"
            @click="select(resume)"
          >
            <div class="resume-name">
              {{ resume.name }}
              <el-tag v-if="resume.isActive" size="small" type="success" effect="plain">当前</el-tag>
            </div>
            <div class="resume-meta">
              {{ resume.years ?? '?' }} 年 · {{ resume.skills.length }} 个技能 · 更新于
              {{ new Date(resume.updatedAt).toLocaleDateString('zh-CN') }}
            </div>
          </div>
        </el-card>
      </el-col>

      <el-col :span="17">
        <el-card shadow="never">
          <template #header>
            <div class="editor-header">
              <span>{{ editingId ? '编辑简历' : '新建简历' }}</span>
              <el-button v-if="editingId && editingId !== activeId" text type="primary" @click="activate">
                设为当前
              </el-button>
            </div>
          </template>

          <el-form label-width="90px" label-position="left">
            <el-form-item label="名称" required>
              <el-input v-model="form.name" placeholder="例如：前端-3年-深圳" />
            </el-form-item>

            <el-form-item label="年限">
              <el-input-number v-model="form.years" :min="0" :max="40" :controls="false" class="w-120" />
              <span class="hint">年</span>
            </el-form-item>

            <el-form-item label="学历 / 城市">
              <el-select v-model="form.degree" placeholder="学历" clearable class="w-140">
                <el-option v-for="item in ['大专', '本科', '硕士', '博士']" :key="item" :label="item" :value="item" />
              </el-select>
              <el-input v-model="form.city" placeholder="例如：深圳" class="w-180 city" />
            </el-form-item>

            <el-form-item label="技能">
              <el-select
                v-model="form.skills"
                multiple
                filterable
                allow-create
                default-first-option
                placeholder="输入后回车添加，例如 Vue3"
                class="w-full"
              >
                <el-option v-for="skill in form.skills" :key="skill" :label="skill" :value="skill" />
              </el-select>
            </el-form-item>

            <el-form-item label="自我介绍">
              <el-input
                v-model="form.summaryMd"
                type="textarea"
                :rows="8"
                placeholder="支持 Markdown。写清年限、方向、代表项目与强项，匹配时会截取前 1600 字。"
              />
            </el-form-item>

            <el-form-item label="项目">
              <div class="projects">
                <el-card v-for="(project, index) in form.projects" :key="index" shadow="never" class="project-card">
                  <div class="project-row">
                    <el-input v-model="project.name" placeholder="项目名" />
                    <el-input v-model="project.role" placeholder="角色" class="w-140" />
                    <el-input v-model="project.period" placeholder="2023-07 ~ 2024-06" class="w-180" />
                    <el-button text type="danger" @click="removeProject(index)">删除</el-button>
                  </div>
                  <el-input
                    v-model="project.highlightsText"
                    type="textarea"
                    :rows="3"
                    placeholder="一行一条要点"
                  />
                </el-card>

                <el-button text type="primary" @click="addProject">+ 添加项目</el-button>
              </div>
            </el-form-item>
          </el-form>
        </el-card>
      </el-col>
    </el-row>
  </section>
</template>

<style scoped>
.head-actions {
  margin-left: auto;
  display: flex;
  gap: 8px;
}

.list-card {
  min-height: 360px;
}

.resume-item {
  padding: 10px 12px;
  border-radius: 8px;
  cursor: pointer;
  border: 1px solid transparent;
  margin-bottom: 6px;
}

.resume-item:hover {
  background: var(--el-fill-color-light);
}

.resume-item.active {
  border-color: var(--el-color-primary);
  background: var(--el-color-primary-light-9);
}

.resume-name {
  display: flex;
  align-items: center;
  gap: 6px;
  font-weight: 500;
}

.resume-meta {
  font-size: 12px;
  color: var(--el-text-color-secondary);
  margin-top: 4px;
}

.editor-header {
  display: flex;
  justify-content: space-between;
  align-items: center;
}

.hint {
  margin-left: 8px;
  color: var(--el-text-color-secondary);
  font-size: 12px;
}

.w-120 {
  width: 120px;
}

.city {
  margin-left: 8px;
}

.w-140 {
  width: 140px;
}

.w-180 {
  width: 180px;
}

.w-full {
  width: 100%;
}

.projects {
  width: 100%;
  display: flex;
  flex-direction: column;
  gap: 8px;
}

.project-card {
  background: var(--el-fill-color-lighter);
}

.project-row {
  display: flex;
  gap: 8px;
  margin-bottom: 8px;
  align-items: center;
}
</style>
