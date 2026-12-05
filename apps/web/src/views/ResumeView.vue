<script setup lang="ts">
/**
 * 简历页：左边列表、右边编辑。
 *
 * 技能用「可创建的多选」（输入新技能回车即添加），项目用动态卡片。
 * Markdown 正文先存原文，P2 再上渲染预览；现在用等宽文本区保证编辑体验。
 */
import { computed, onMounted, reactive, ref } from 'vue';
import { ElMessage, ElMessageBox } from 'element-plus';
import type {
  AnalysisDetail,
  JobListItem,
  Material,
  MaterialKind,
  Resume,
  ResumeAdvice,
  ResumeDraft,
  ResumeVariant,
} from '@gap/shared';
import {
  activateResume,
  createResume,
  deleteResume,
  fetchResumes,
  parseResumeFile,
  updateResume,
  uploadResumeFile,
} from '@/api/resumes';
import { fetchJobs } from '@/api/jobs';
import { fetchAnalyses } from '@/api/analyses';
import { generateResumeKit, resumeKitPrintUrl } from '@/api/resume-kit';
import { fetchResumeAdvice, generateResumeAdvice } from '@/api/resume-advice';
import { deleteMaterial, fetchMaterials, uploadMaterial } from '@/api/materials';

interface EditableProject {
  name: string;
  role: string;
  period: string;
  highlightsText: string;
}

interface EditableWork {
  company: string;
  role: string;
  period: string;
  highlightsText: string;
}

interface ResumeForm {
  name: string;
  years: number | null;
  degree: string;
  school: string;
  major: string;
  city: string;
  phone: string;
  email: string;
  expectedSalary: string;
  skills: string[];
  summaryMd: string;
  projects: EditableProject[];
  works: EditableWork[];
  linksText: string;
  certificatesText: string;
}

const resumes = ref<Resume[]>([]);
const editingId = ref<string | null>(null);
const loading = ref(false);
const saving = ref(false);
const uploading = ref(false);
const fileInput = ref<HTMLInputElement | null>(null);
/** 导入后待保存的原始文件：保存简历时一起落盘。 */
const pendingFile = ref<File | null>(null);
/** 给已保存简历换原文件（不重新解析，只替换附件）。 */
const sourceInput = ref<HTMLInputElement | null>(null);
const replacingSource = ref(false);

const currentResume = computed(
  () => resumes.value.find((item) => item.id === editingId.value) ?? null,
);

/** 材料库（作品/证书/推荐信）。 */
const materials = ref<Material[]>([]);
const materialInput = ref<HTMLInputElement | null>(null);
const materialKind = ref<MaterialKind>('portfolio');
const materialTitle = ref('');
const materialUploading = ref(false);

const MATERIAL_LABELS: Record<MaterialKind, string> = {
  portfolio: '作品集',
  certificate: '证书',
  recommendation: '推荐信',
  other: '其他',
};

async function loadMaterials(): Promise<void> {
  try {
    materials.value = await fetchMaterials();
  } catch {
    materials.value = [];
  }
}

function readBase64(file: File): Promise<string> {
  return new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = () => {
      const result = typeof reader.result === 'string' ? reader.result : '';
      resolve(result.includes(',') ? result.slice(result.indexOf(',') + 1) : '');
    };
    reader.onerror = () => reject(new Error('读取文件失败'));
    reader.readAsDataURL(file);
  });
}

async function onMaterialChange(event: Event): Promise<void> {
  const input = event.target as HTMLInputElement;
  const file = input.files?.[0];
  if (!file) return;

  materialUploading.value = true;
  try {
    const dataBase64 = await readBase64(file);
    await uploadMaterial({
      kind: materialKind.value,
      title: materialTitle.value.trim(),
      fileName: file.name,
      mime: file.type || 'application/octet-stream',
      note: '',
      dataBase64,
    });
    materialTitle.value = '';
    input.value = '';
    await loadMaterials();
    ElMessage.success('已上传');
  } catch (error) {
    ElMessage.error(error instanceof Error ? error.message : '上传失败');
  } finally {
    materialUploading.value = false;
  }
}

async function removeMaterial(item: Material): Promise<void> {
  try {
    await deleteMaterial(item.id);
    await loadMaterials();
    ElMessage.success('已删除');
  } catch (error) {
    ElMessage.error(error instanceof Error ? error.message : '删除失败');
  }
}

function sizeText(size: number): string {
  return size > 1024 * 1024 ? `${(size / 1024 / 1024).toFixed(1)} MB` : `${Math.ceil(size / 1024)} KB`;
}

/** AI 优化建议。 */
const adviceVisible = ref(false);
const adviceLoading = ref(false);
const advice = ref<ResumeAdvice | null>(null);
const analyses = ref<AnalysisDetail[]>([]);

/**
 * 建议参考的批次：默认取「岗位数最多的已完成批次」。
 * 单岗/小批次（<5 个岗位）通常是试算，不参与默认，避免把某个 Java 岗当成求职方向。
 */
const MIN_ADVICE_BATCH = 5;
const adviceBatchId = ref('');
const adviceBatchOptions = computed(() =>
  [...analyses.value]
    .sort((a, b) => b.jobCount - a.jobCount || b.createdAt.localeCompare(a.createdAt))
    .map((item) => ({
      id: item.id,
      label: `${new Date(item.createdAt).toLocaleDateString('zh-CN')} · ${item.jobCount} 个岗位`,
    })),
);

function pickAdviceBatch(): string {
  const done = analyses.value.filter((item) => item.status === 'done');
  if (done.length === 0) return '';

  const meaningful = done.filter((item) => item.jobCount >= MIN_ADVICE_BATCH);
  const pool = meaningful.length > 0 ? meaningful : done;
  return (
    [...pool].sort((a, b) => b.jobCount - a.jobCount || b.createdAt.localeCompare(a.createdAt))[0]
      ?.id ?? ''
  );
}

function batchLabel(id: string | null): string {
  if (!id) return '未参考批次';
  const hit = analyses.value.find((item) => item.id === id);
  if (!hit) return '批次已删除';
  return `${new Date(hit.createdAt).toLocaleDateString('zh-CN')} · ${hit.jobCount} 个岗位`;
}

const form = reactive<ResumeForm>(blankForm());

const activeId = computed(() => resumes.value.find((item) => item.isActive)?.id ?? null);

function blankForm(): ResumeForm {
  return {
    name: '',
    years: null,
    degree: '',
    school: '',
    major: '',
    city: '',
    phone: '',
    email: '',
    expectedSalary: '',
    skills: [],
    summaryMd: '',
    projects: [],
    works: [],
    linksText: '',
    certificatesText: '',
  };
}

function fillForm(resume: Resume): void {
  form.name = resume.name;
  form.years = resume.years;
  form.degree = resume.degree;
  form.school = resume.school;
  form.major = resume.major;
  form.city = resume.city;
  form.phone = resume.phone;
  form.email = resume.email;
  form.expectedSalary = resume.expectedSalary;
  form.skills = [...resume.skills];
  form.summaryMd = resume.summaryMd;
  form.projects = resume.projects.map((project) => ({
    name: project.name,
    role: project.role,
    period: project.period,
    highlightsText: project.highlights.join('\n'),
  }));
  form.works = resume.works.map((work) => ({
    company: work.company,
    role: work.role,
    period: work.period,
    highlightsText: work.highlights.join('\n'),
  }));
  form.linksText = resume.links.join('\n');
  form.certificatesText = resume.certificates.join('\n');
}

function toPayload(): Parameters<typeof createResume>[0] {
  return {
    name: form.name.trim(),
    years: form.years,
    degree: form.degree.trim(),
    school: form.school.trim(),
    major: form.major.trim(),
    city: form.city.trim(),
    phone: form.phone.trim(),
    email: form.email.trim(),
    expectedSalary: form.expectedSalary.trim(),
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
    works: form.works.map((work) => ({
      company: work.company.trim(),
      role: work.role.trim(),
      period: work.period.trim(),
      highlights: work.highlightsText
        .split('\n')
        .map((line) => line.trim())
        .filter((line) => line.length > 0),
    })),
    links: form.linksText
      .split('\n')
      .map((line) => line.trim())
      .filter((line) => line.length > 0),
    certificates: form.certificatesText
      .split('\n')
      .map((line) => line.trim())
      .filter((line) => line.length > 0),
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
  pendingFile.value = null;
  fillForm(resume);
}

function createNew(): void {
  editingId.value = null;
  pendingFile.value = null;
  Object.assign(form, blankForm());
}

function addProject(): void {
  form.projects.push({ name: '', role: '', period: '', highlightsText: '' });
}

function removeProject(index: number): void {
  form.projects.splice(index, 1);
}

function addWork(): void {
  form.works.push({ company: '', role: '', period: '', highlightsText: '' });
}

function removeWork(index: number): void {
  form.works.splice(index, 1);
}

/** 删除简历（后端会拦住启用中/有批次的）。 */
async function removeResume(): Promise<void> {
  const id = editingId.value;
  if (!id) return;

  try {
    await ElMessageBox.confirm('删除这份简历？删除后不可恢复。', '删除简历', {
      type: 'warning',
      confirmButtonText: '删除',
      cancelButtonText: '取消',
    });
  } catch {
    return;
  }

  try {
    await deleteResume(id);
    ElMessage.success('已删除');
    editingId.value = null;
    await load();
  } catch (error) {
    ElMessage.error(error instanceof Error ? error.message : '删除失败');
  }
}

/** 上传文件 → 后端解析成草稿 → 填进表单（不自动保存，先让人核对）。 */
async function onFileChange(event: Event): Promise<void> {
  const target = event.target as HTMLInputElement;
  const file = target.files?.[0];
  if (!file) return;

  uploading.value = true;
  try {
    const draft = await parseResumeFile(file);
    pendingFile.value = file;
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
  form.school = draft.school;
  form.major = draft.major;
  form.city = draft.city;
  form.phone = draft.phone;
  form.email = draft.email;
  form.expectedSalary = draft.expectedSalary;
  form.skills = [...draft.skills];
  form.summaryMd = draft.summaryMd;
  form.works = draft.works.map((work) => ({
    company: work.company,
    role: work.role,
    period: work.period,
    highlightsText: work.highlights.join('\n'),
  }));
  form.projects = draft.projects.map((project) => ({
    name: project.name,
    role: project.role,
    period: project.period,
    highlightsText: project.highlights.join('\n'),
  }));
  form.linksText = draft.links.join('\n');
  form.certificatesText = draft.certificates.join('\n');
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

    const file = pendingFile.value;
    if (file) {
      await uploadResumeFile(saved.id, file);
      pendingFile.value = null;
    }

    editingId.value = saved.id;
    ElMessage.success(file ? '已保存（含原始简历文件）' : '已保存');
    await load();
  } catch (error) {
    ElMessage.error(error instanceof Error ? error.message : '保存失败');
  } finally {
    saving.value = false;
  }
}

/** 已保存简历换原始文件：只替换附件，不重新解析、不动表单。 */
async function onReplaceSource(event: Event): Promise<void> {
  const target = event.target as HTMLInputElement;
  const file = target.files?.[0];
  target.value = '';
  if (!file) return;
  if (!editingId.value) {
    ElMessage.warning('先保存简历，再替换原始文件');
    return;
  }

  replacingSource.value = true;
  try {
    await uploadResumeFile(editingId.value, file);
    await load();
    ElMessage.success('原始简历文件已更新');
  } catch (error) {
    ElMessage.error(error instanceof Error ? error.message : '上传失败');
  } finally {
    replacingSource.value = false;
  }
}

/** 定制简历：选岗位 → 按岗位重写摘要/要点 → 打开打印页另存 PDF。 */
const kitVisible = ref(false);
const kitQuery = ref('');
const kitJobs = ref<JobListItem[]>([]);
const kitJobId = ref<number | null>(null);
const kitLoading = ref(false);
const kit = ref<ResumeVariant | null>(null);

async function searchKitJobs(): Promise<void> {
  kitLoading.value = true;
  try {
    const page = await fetchJobs({ q: kitQuery.value, page: 1, pageSize: 10, sort: 'score_desc' });
    kitJobs.value = page.items;
  } catch (error) {
    ElMessage.error(error instanceof Error ? error.message : '搜岗位失败');
  } finally {
    kitLoading.value = false;
  }
}

function openKit(): void {
  if (!editingId.value) {
    ElMessage.warning('先保存简历，再生成定制版');
    return;
  }
  kitVisible.value = true;
  kit.value = null;
  void searchKitJobs();
}

async function runKit(): Promise<void> {
  if (!kitJobId.value || !editingId.value) {
    ElMessage.warning('先选一个岗位');
    return;
  }

  kitLoading.value = true;
  try {
    kit.value = await generateResumeKit(kitJobId.value, editingId.value);
    ElMessage.success('定制稿已生成，可以打开打印页另存 PDF');
  } catch (error) {
    ElMessage.error(error instanceof Error ? error.message : '生成失败');
  } finally {
    kitLoading.value = false;
  }
}

function openKitPrint(): void {
  if (!kitJobId.value || !editingId.value) return;
  window.open(resumeKitPrintUrl(kitJobId.value, editingId.value), '_blank');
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

onMounted(async () => {
  await load();
  await loadMaterials();
});

/** 打开建议弹窗：先读上次结果，没有就等用户点生成。 */
async function openAdvice(): Promise<void> {
  if (!editingId.value) {
    ElMessage.warning('先保存简历，再生成建议');
    return;
  }

  adviceVisible.value = true;
  adviceLoading.value = true;
  try {
    analyses.value = (await fetchAnalyses()).filter((item) => item.status === 'done');
    adviceBatchId.value = pickAdviceBatch();

    try {
      advice.value = await fetchResumeAdvice(editingId.value);
    } catch {
      advice.value = null;
    }
  } finally {
    adviceLoading.value = false;
  }
}

/** 生成（或重新生成）建议；默认参考岗位数最多的已完成批次。 */
async function runAdvice(): Promise<void> {
  if (!editingId.value) return;

  adviceLoading.value = true;
  try {
    const analysisId = adviceBatchId.value || null;
    advice.value = await generateResumeAdvice(editingId.value, analysisId);
    ElMessage.success('建议已生成');
  } catch (error) {
    ElMessage.error(error instanceof Error ? error.message : '生成失败');
  } finally {
    adviceLoading.value = false;
  }
}
</script>

<template>
  <section class="page">
    <header class="page-head">
      <h1 class="page-title">简历</h1>
      <el-tag v-if="activeId" type="success" effect="plain">已有一份启用中</el-tag>
      <div class="head-actions">
        <el-button :loading="adviceLoading" @click="openAdvice">AI 优化建议</el-button>
        <el-button @click="openKit">定制简历</el-button>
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
              <el-button v-if="editingId && editingId !== activeId" text type="danger" @click="removeResume">
                删除
              </el-button>
            </div>
          </template>

          <div v-if="editingId" class="source-row">
            <span class="muted">原始文件：</span>
            <template v-if="currentResume?.sourceUrl">
              <a :href="currentResume.sourceUrl" target="_blank" rel="noreferrer">
                {{ currentResume.sourceName }}
              </a>
              <span class="muted small">（{{ sizeText(currentResume.sourceSize) }}）</span>
              <el-button text type="primary" :loading="replacingSource" @click="sourceInput?.click()">
                重新上传
              </el-button>
            </template>
            <template v-else>
              <span class="muted small">还没存原始 PDF</span>
              <el-button text type="primary" :loading="replacingSource" @click="sourceInput?.click()">
                上传原始文件
              </el-button>
            </template>
            <input
              ref="sourceInput"
              type="file"
              accept=".pdf,.doc,.docx,.md,.markdown,.txt"
              hidden
              @change="onReplaceSource"
            >
          </div>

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

            <el-form-item label="学校 / 专业">
              <el-input v-model="form.school" placeholder="学校，例如：广州城市理工学院" class="w-260" />
              <el-input v-model="form.major" placeholder="专业，例如：计算机科学与技术" class="w-240 major" />
            </el-form-item>

            <el-form-item label="联系方式">
              <el-input v-model="form.phone" placeholder="手机" class="w-160" />
              <el-input v-model="form.email" placeholder="邮箱" class="w-200 contact" />
              <el-input v-model="form.expectedSalary" placeholder="期望薪资，例如 15-18K" class="w-160 salary" />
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

            <el-form-item label="工作经历">
              <div class="projects">
                <el-card
                  v-for="(work, index) in form.works"
                  :key="index"
                  shadow="never"
                  class="project-card"
                >
                  <div class="project-row">
                    <el-input v-model="work.company" placeholder="公司" />
                    <el-input v-model="work.role" placeholder="岗位" class="w-140" />
                    <el-input v-model="work.period" placeholder="2023-01 ~ 2026-04" class="w-180" />
                    <el-button text type="danger" @click="removeWork(index)">删除</el-button>
                  </div>
                  <el-input
                    v-model="work.highlightsText"
                    type="textarea"
                    :rows="3"
                    placeholder="一行一条：负责什么、做成什么（尽量带数字）"
                  />
                </el-card>

                <el-button text type="primary" @click="addWork">+ 添加工作经历</el-button>
              </div>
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

            <el-form-item label="证书">
              <el-input
                v-model="form.certificatesText"
                type="textarea"
                :rows="2"
                placeholder="一行一个，例如：英语六级 / 软考中级"
              />
            </el-form-item>

            <el-form-item label="链接">
              <el-input
                v-model="form.linksText"
                type="textarea"
                :rows="2"
                placeholder="一行一个，例如：GitHub / 博客 / 作品集"
              />
            </el-form-item>
          </el-form>
        </el-card>
      </el-col>
    </el-row>

    <el-card shadow="never" class="materials-card">
      <template #header>
        <div class="editor-header">
          <span>材料库（作品集 / 证书 / 推荐信）</span>
          <span class="muted small">单个文件 ≤ 5MB，存本地 data/uploads</span>
        </div>
      </template>

      <div class="material-upload">
        <el-select v-model="materialKind" style="width: 110px">
          <el-option
            v-for="(label, kind) in MATERIAL_LABELS"
            :key="kind"
            :label="label"
            :value="kind"
          />
        </el-select>
        <el-input v-model="materialTitle" placeholder="标题（可选）" style="width: 200px" />
        <el-button type="primary" :loading="materialUploading" @click="materialInput?.click()">
          上传文件
        </el-button>
        <input ref="materialInput" type="file" hidden @change="onMaterialChange" />
      </div>

      <div v-for="item in materials" :key="item.id" class="material-item">
        <el-tag size="small" effect="plain">{{ MATERIAL_LABELS[item.kind] }}</el-tag>
        <a :href="item.url" target="_blank" class="material-title">
          {{ item.title || item.fileName }}
        </a>
        <span class="muted small">
          {{ sizeText(item.size) }} · {{ new Date(item.createdAt).toLocaleDateString('zh-CN') }}
        </span>
        <el-button link type="danger" size="small" @click="removeMaterial(item)">删除</el-button>
      </div>

      <div v-if="materials.length === 0" class="muted small">
        还没有材料。把作品集、证书扫描件、推荐信传上来，面试前不用到处找。
      </div>
    </el-card>

    <el-dialog v-model="adviceVisible" title="简历优化建议" width="760px">
      <div class="advice-batch">
        <span class="muted small">参考批次</span>
        <el-select v-model="adviceBatchId" size="small" style="width: 240px" placeholder="不参考批次">
          <el-option label="不参考批次（只看简历与求职方向）" value="" />
          <el-option
            v-for="item in adviceBatchOptions"
            :key="item.id"
            :label="item.label"
            :value="item.id"
          />
        </el-select>
        <span class="muted small">只补充岗位与缺口，不改变求职方向</span>
      </div>

      <div v-if="adviceLoading" class="advice-loading">正在分析（约 5-15 秒）…</div>

      <template v-else-if="advice">
        <div class="advice-head">
          <el-progress type="circle" :percentage="advice.overall.score" :width="72" />
          <div class="advice-head-text">
            <div class="advice-summary">{{ advice.overall.summary }}</div>
            <div class="muted small">
              生成于 {{ new Date(advice.createdAt).toLocaleString('zh-CN', { hour12: false }) }}
              · 参考：{{ batchLabel(advice.analysisId) }}
            </div>
          </div>
        </div>

        <div class="advice-section">
          <div class="section-label">建议补进简历的关键词</div>
          <el-tag v-for="word in advice.keywords" :key="word" class="chip" effect="plain">
            {{ word }}
          </el-tag>
        </div>

        <el-row :gutter="16">
          <el-col :span="12">
            <div class="advice-section">
              <div class="section-label">值得保留的强项</div>
              <ul class="advice-list">
                <li v-for="item in advice.strengths" :key="item">{{ item }}</li>
              </ul>
            </div>
          </el-col>
          <el-col :span="12">
            <div class="advice-section">
              <div class="section-label">最影响投递的短板</div>
              <ul class="advice-list warn">
                <li v-for="item in advice.weaknesses" :key="item">{{ item }}</li>
              </ul>
            </div>
          </el-col>
        </el-row>

        <div class="advice-section">
          <div class="section-label">技能补充计划</div>
          <div v-for="plan in advice.skillPlans" :key="plan.skill" class="plan-row">
            <el-tag type="warning" effect="plain">{{ plan.skill }}</el-tag>
            <span class="small"><b>为什么</b> {{ plan.why }}</span>
            <span class="small muted"><b>怎么补</b> {{ plan.how }}</span>
          </div>
        </div>

        <div class="advice-section">
          <div class="section-label">项目描述改写</div>
          <div v-for="item in advice.projectRewrites" :key="item.project" class="rewrite-row">
            <div class="rewrite-title">{{ item.project }}</div>
            <div class="small muted">问题：{{ item.issue }}</div>
            <div class="rewrite-example">{{ item.example }}</div>
          </div>
        </div>

        <el-row :gutter="16">
          <el-col :span="12">
            <div class="advice-section">
              <div class="section-label">结构建议</div>
              <ul class="advice-list">
                <li v-for="item in advice.structure" :key="item">{{ item }}</li>
              </ul>
            </div>
          </el-col>
          <el-col :span="12">
            <div class="advice-section">
              <div class="section-label">未来 1-2 周</div>
              <ul class="advice-list">
                <li v-for="item in advice.nextSteps" :key="item">{{ item }}</li>
              </ul>
            </div>
          </el-col>
        </el-row>
      </template>

      <el-empty v-else description="还没有建议" :image-size="80">
        <el-button type="primary" :loading="adviceLoading" @click="runAdvice">生成建议</el-button>
      </el-empty>

      <template #footer>
        <el-button @click="adviceVisible = false">关闭</el-button>
        <el-button type="primary" :loading="adviceLoading" @click="runAdvice">
          {{ advice ? '重新生成' : '生成建议' }}
        </el-button>
      </template>
    </el-dialog>

    <el-dialog v-model="kitVisible" title="定制简历 · 按岗位重写" width="680px">
      <div class="kit-toolbar">
        <el-input
          v-model="kitQuery"
          placeholder="搜岗位：公司 / 标题 / 关键词"
          clearable
          style="width: 320px"
          @keyup.enter="searchKitJobs"
        />
        <el-button :loading="kitLoading" @click="searchKitJobs">搜索</el-button>
      </div>

      <el-select
        v-model="kitJobId"
        filterable
        placeholder="选一个目标岗位"
        style="width: 100%"
        @change="kit = null"
      >
        <el-option
          v-for="job in kitJobs"
          :key="job.id"
          :label="`${job.title} · ${job.company}（${job.salaryText || '薪资未标'}）`"
          :value="job.id"
        />
      </el-select>

      <el-alert
        type="info"
        :closable="false"
        show-icon
        title="基于当前简历内容，按岗位重写摘要与要点；打印页直接「另存为 PDF」，不用手动改。"
        class="kit-alert"
      />

      <div v-if="kit" class="kit-result">
        <div class="section-label">个人摘要</div>
        <p class="kit-text">{{ kit.summaryMd }}</p>
        <div class="section-label">核心要点</div>
        <ul class="advice-list">
          <li v-for="item in kit.bullets" :key="item">{{ item }}</li>
        </ul>
      </div>

      <template #footer>
        <el-button @click="kitVisible = false">关闭</el-button>
        <el-button type="primary" :loading="kitLoading" @click="runKit">
          {{ kit ? '重新生成' : '生成定制稿' }}
        </el-button>
        <el-button v-if="kit" type="success" @click="openKitPrint">打开打印页（另存 PDF）</el-button>
      </template>
    </el-dialog>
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

.w-160 {
  width: 160px;
}

.w-180 {
  width: 180px;
}

.w-200 {
  width: 200px;
}

.w-240 {
  width: 240px;
}

.w-260 {
  width: 260px;
}

.major,
.contact,
.salary {
  margin-left: 8px;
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

.materials-card {
  margin-top: 12px;
}

.material-upload {
  display: flex;
  gap: 8px;
  align-items: center;
  margin-bottom: 10px;
}

.material-item {
  display: flex;
  align-items: center;
  gap: 10px;
  padding: 5px 0;
  border-bottom: 1px solid var(--el-border-color-lighter);
}

.material-title {
  flex: 1;
  color: var(--el-color-primary);
  text-decoration: none;
  word-break: break-all;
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

.advice-batch {
  display: flex;
  align-items: center;
  gap: 8px;
  margin-bottom: 12px;
}

.source-row {
  display: flex;
  align-items: center;
  gap: 8px;
  margin-bottom: 12px;
}

.kit-toolbar {
  display: flex;
  gap: 8px;
  margin-bottom: 10px;
}

.kit-alert {
  margin: 12px 0;
}

.kit-result {
  margin-top: 4px;
}

.kit-text {
  margin: 4px 0 10px;
  white-space: pre-wrap;
}

.advice-loading {
  padding: 30px 0;
  text-align: center;
  color: var(--el-text-color-secondary);
}

.advice-head {
  display: flex;
  gap: 16px;
  align-items: center;
  margin-bottom: 16px;
}

.advice-head-text {
  flex: 1;
}

.advice-summary {
  font-size: 15px;
  font-weight: 500;
  line-height: 1.6;
  margin-bottom: 4px;
}

.advice-section {
  margin-bottom: 14px;
}

.section-label {
  font-size: 13px;
  color: var(--el-text-color-secondary);
  margin-bottom: 6px;
}

.chip {
  margin: 0 4px 4px 0;
}

.advice-list {
  margin: 0;
  padding-left: 18px;
  font-size: 13px;
  line-height: 1.8;
}

.advice-list.warn li {
  color: var(--el-color-danger);
}

.plan-row {
  display: flex;
  flex-direction: column;
  gap: 2px;
  padding: 8px 0;
  border-bottom: 1px dashed var(--el-border-color-lighter);
}

.rewrite-row {
  padding: 8px 0;
  border-bottom: 1px dashed var(--el-border-color-lighter);
}

.rewrite-title {
  font-weight: 500;
  margin-bottom: 2px;
}

.rewrite-example {
  margin-top: 4px;
  padding: 8px 10px;
  background: var(--el-color-primary-light-9);
  border-radius: 6px;
  font-size: 13px;
  line-height: 1.7;
}
</style>
