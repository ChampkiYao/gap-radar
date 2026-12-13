<script setup lang="ts">
/**
 * 岗位库页：筛选栏 + 表格 + JD 详情抽屉 + JSON 导入。
 *
 * 页面自己不做数据请求，全部走 store —— 这样「筛选条件跨页面保留」是免费的。
 */
import { computed, onMounted, reactive, ref, watch } from 'vue';
import { ElMessage, ElMessageBox } from 'element-plus';
import type { BusinessTagEvidence, InterviewGuide, JobListItem, ManualDraft, Resume } from '@gap/shared';
import { JOB_BUSINESS_TAGS } from '@gap/shared';
import {
  archiveJobs,
  createManualJob,
  fetchBossDraft,
  importJobs,
  parseManualJd,
  restoreJobs,
  updateJobUrl,
} from '@/api/jobs';
import { fetchResumes } from '@/api/resumes';
import { setJobOutsourcing } from '@/api/jobs';
import { saveApplication } from '@/api/applications';
import { fetchInterviewGuide, generateInterviewGuide } from '@/api/interview';
import { fetchTargetCompanies } from '@/api/targets';
import { fetchJobGreeting, generateJobGreeting } from '@/api/greeting';
import { openUrlInCrawlBrowser } from '@/api/crawl';
import { useJobsStore } from '@/stores/jobs';

const store = useJobsStore();
const fileInput = ref<HTMLInputElement | null>(null);
const importing = ref(false);

/** 复制岗位链接：手动去采集窗口打开，核对是否已停止招聘。 */
async function copyLink(job: { url: string }): Promise<void> {
  const url = job.url.trim();
  if (url.length === 0) {
    ElMessage.warning('这个岗位没有原始链接');
    return;
  }

  try {
    await navigator.clipboard.writeText(url);
  } catch {
    // 非安全上下文 / 老浏览器兜底
    const input = document.createElement('textarea');
    input.value = url;
    input.style.position = 'fixed';
    input.style.opacity = '0';
    document.body.appendChild(input);
    input.select();
    document.execCommand('copy');
    document.body.removeChild(input);
  }
  ElMessage.success('链接已复制，去采集窗口粘贴打开');
}

/** 手动归档 / 恢复。 */
const selectedIds = ref<number[]>([]);
const showAdvanced = ref(false);

function onSelectionChange(rows: JobListItem[]): void {
  selectedIds.value = rows.map((row) => row.id);
}

async function archiveOne(row: JobListItem): Promise<void> {
  try {
    await ElMessageBox.confirm(
      `归档「${row.title}」？归档后默认不再出现在列表和匹配里，可在「回收站」恢复。`,
      '归档岗位',
      { type: 'warning', confirmButtonText: '归档', cancelButtonText: '取消' },
    );
  } catch {
    return;
  }

  try {
    await archiveJobs([row.id]);
    ElMessage.success('已归档');
    await store.load();
  } catch (error) {
    ElMessage.error(error instanceof Error ? error.message : '归档失败');
  }
}

async function restoreOne(row: JobListItem): Promise<void> {
  try {
    await restoreJobs([row.id]);
    ElMessage.success('已恢复');
    await store.load();
  } catch (error) {
    ElMessage.error(error instanceof Error ? error.message : '恢复失败');
  }
}

/** 行内「更多」下拉：复制链接 / 归档，避免一行塞四个按钮太挤。 */
function onRowCommand(command: string): void {
  const [action, idText] = command.split(':');
  const row = store.items.find((item) => item.id === Number(idText));
  if (!row) return;

  if (action === 'copy') void copyLink(row);
  else if (action === 'archive') void archiveOne(row);
}

/** 投递弹窗：按规则建议层级，用户确认后再保存。 */
const applyVisible = ref(false);
const applyJob = ref<JobListItem | null>(null);
const applyTier = ref<'recon' | 'trial' | 'formal'>('trial');
const applyStatus = ref<'todo' | 'applied'>('applied');
const applySaving = ref(false);
const targetNames = ref<string[]>([]);

const TIER_LABELS: Record<'recon' | 'trial' | 'formal', string> = {
  recon: '侦察（练手/外包/低分）',
  trial: '试水（方向对、验证简历）',
  formal: '正式（高分/目标公司）',
};

function suggestTier(job: JobListItem): 'recon' | 'trial' | 'formal' {
  if (targetNames.value.includes(job.company)) return 'formal';
  if (job.tags.includes('外包')) return 'recon';

  const score = job.bestScore ?? 0;
  const salaryMax = job.salaryMax ?? 0;

  if (score >= 80 && (salaryMax === 0 || salaryMax >= 15)) return 'formal';
  if (score >= 72) return 'trial';
  return 'recon';
}

async function loadTargetNames(): Promise<void> {
  try {
    const targets = await fetchTargetCompanies();
    targetNames.value = targets.map((item) => item.name);
  } catch {
    targetNames.value = [];
  }
}

function openApply(row: JobListItem): void {
  applyJob.value = row;
  applyTier.value = suggestTier(row);
  applyStatus.value = 'applied';
  applyVisible.value = true;
}

async function confirmApply(): Promise<void> {
  const job = applyJob.value;
  if (!job) return;

  applySaving.value = true;
  try {
    await saveApplication(job.id, { tier: applyTier.value, status: applyStatus.value });
    applyVisible.value = false;
    ElMessage.success(`已加入投递跟踪（${TIER_LABELS[applyTier.value].split('（')[0]}）`);
  } catch (error) {
    ElMessage.error(error instanceof Error ? error.message : '标记失败');
  } finally {
    applySaving.value = false;
  }
}

async function archiveSelected(): Promise<void> {
  if (selectedIds.value.length === 0) return;

  try {
    await ElMessageBox.confirm(
      `归档选中的 ${selectedIds.value.length} 个岗位？归档后可在「回收站」恢复。`,
      '批量归档',
      { type: 'warning', confirmButtonText: '归档', cancelButtonText: '取消' },
    );
  } catch {
    return;
  }

  try {
    const result = await archiveJobs(selectedIds.value);
    ElMessage.success(`已归档 ${result.archived} 个`);
    selectedIds.value = [];
    await store.load();
  } catch (error) {
    ElMessage.error(error instanceof Error ? error.message : '归档失败');
  }
}

async function restoreSelected(): Promise<void> {
  if (selectedIds.value.length === 0) return;

  try {
    const result = await restoreJobs(selectedIds.value);
    ElMessage.success(`已恢复 ${result.restored} 个`);
    selectedIds.value = [];
    await store.load();
  } catch (error) {
    ElMessage.error(error instanceof Error ? error.message : '恢复失败');
  }
}

/** 手动粘贴 JD 的弹窗状态。 */
const manualVisible = ref(false);
const manualText = ref('');
const manualParsing = ref(false);
const manualSaving = ref(false);
/** 正在用采集浏览器从 BOSS 链接抓取。 */
const bossFetching = ref(false);
const manualForm = reactive({
  title: '',
  company: '',
  city: '',
  area: '',
  salaryText: '',
  experience: '',
  degree: '',
  skills: [] as string[],
  jdText: '',
  url: '',
});

/** 面试宝典弹窗。 */
const interviewVisible = ref(false);
const interviewLoading = ref(false);
const interview = ref<InterviewGuide | null>(null);
const interviewResumeId = ref('');

const salaryHint = computed(() => {
  const range = store.filters?.salaryRange;
  if (!range || range.min === null || range.max === null) return '';
  return `当前库：${range.min}K ~ ${range.max}K`;
});

onMounted(async () => {
  await Promise.all([store.load(), store.loadFilters(), loadTargetNames()]);
});

/** 表格行点击 → 打开 JD 抽屉。 */
function onRowClick(row: JobListItem): void {
  void store.openDetail(row.id);
}

const urlEditing = ref(false);
const urlDraft = ref('');

async function saveUrl(): Promise<void> {
  if (!store.detail) return;
  const saved = await updateJobUrl(store.detail.id, urlDraft.value.trim());
  store.detail.url = saved.url;
  urlEditing.value = false;
  await store.openDetail(store.detail.id);
}

function copyDetailLink(): void {
  if (store.detail) void copyLink(store.detail);
}

/** 在采集浏览器（带登录态）里打开链接；窗口没起来就用默认浏览器兜底。 */
async function openInCrawlBrowser(url: string): Promise<void> {
  if (url.length === 0) return;

  try {
    const result = await openUrlInCrawlBrowser(url);
    if (result.loggedIn) {
      ElMessage.success('已在采集浏览器打开，点「立即沟通」即可');
    } else {
      ElMessage.warning('已打开，但采集浏览器未登录：先去采集页扫码');
    }
  } catch {
    window.open(url, '_blank', 'noopener');
    ElMessage.warning('采集浏览器没启动，已用默认浏览器打开（可能未登录）');
  }
}

/** 详情抽屉「在采集浏览器打开」。 */
function openDetailInBrowser(): void {
  void openInCrawlBrowser(store.detail?.url ?? '');
}

/** 表格行「去 BOSS」：不用先打开详情。 */
function openRowInBrowser(row: JobListItem): void {
  if (row.url.trim().length === 0) {
    ElMessage.warning('这个岗位没有原始链接，先在详情里补上');
    return;
  }
  void openInCrawlBrowser(row.url);
}

/** 岗位级外包标记：同一家公司可能既有自研岗也有外包岗，所以按岗位标。 */
const outsourcingSaving = ref(false);

async function markOutsourcing(value: string): Promise<void> {
  const job = store.detail;
  if (!job) return;

  const flag = value === 'yes' ? true : value === 'no' ? false : null;
  outsourcingSaving.value = true;
  try {
    await setJobOutsourcing(job.id, flag);
    ElMessage.success(
      flag === null ? '已恢复自动判断' : flag ? '已标记为外包岗位' : '已标记为非外包岗位',
    );
    await store.openDetail(job.id);
    await store.load();
  } catch (error) {
    ElMessage.error(error instanceof Error ? error.message : '标记失败');
  } finally {
    outsourcingSaving.value = false;
  }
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

/** 打开手动粘贴弹窗。 */
function openManual(): void {
  manualVisible.value = true;
  manualText.value = '';
  Object.assign(manualForm, {
    title: '',
    company: '',
    city: '',
    area: '',
    salaryText: '',
    experience: '',
    degree: '',
    skills: [],
    jdText: '',
    url: '',
  });
}

/** 调后端做规则识别，把结果填进表单（用户可改）。 */
async function runParse(): Promise<void> {
  if (manualText.value.trim().length < 10) {
    ElMessage.warning('先把 JD 粘进来');
    return;
  }

  manualParsing.value = true;
  try {
    const draft: ManualDraft = await parseManualJd(manualText.value);
    manualForm.title = draft.title || manualForm.title;
    manualForm.company = draft.company || manualForm.company;
    manualForm.city = draft.city || manualForm.city;
    manualForm.salaryText = draft.salaryText || manualForm.salaryText;
    manualForm.experience = draft.experience || manualForm.experience;
    manualForm.degree = draft.degree || manualForm.degree;
    manualForm.skills = draft.skills.length > 0 ? draft.skills : manualForm.skills;
    manualForm.jdText = manualText.value;

    // 粘贴内容里带了 BOSS 链接就顺手填上
    const urlMatch = /https?:\/\/[^\s"'<>]+/.exec(manualText.value);
    if (urlMatch?.[0] && manualForm.url.trim().length === 0) {
      manualForm.url = urlMatch[0];
    }

    ElMessage.success('已识别，核对后保存');
  } catch (error) {
    ElMessage.error(error instanceof Error ? error.message : '识别失败');
  } finally {
    manualParsing.value = false;
  }
}

/** 粘贴后自动识别一次（延迟 100ms 等粘贴内容落地）。 */
function onPasteAutoParse(): void {
  window.setTimeout(() => {
    void runParse();
  }, 100);
}

/**
 * 用采集浏览器打开 BOSS 链接，把岗位字段抓回来填进表单。
 *
 * 不落库：抓完仍走「保存并入库」，用户可以逐项核对；
 * 会复用「项目打开岗位」的标签页，所以浏览器里能直接看到这一页。
 */
async function runFetchBoss(): Promise<void> {
  const url = manualForm.url.trim();
  if (url.length === 0) {
    ElMessage.warning('先粘贴 BOSS 岗位链接');
    return;
  }
  if (!/zhipin\.com/i.test(url)) {
    ElMessage.warning('只支持 zhipin.com 的链接；其他平台把 JD 粘进上面的文本框');
    return;
  }

  bossFetching.value = true;
  try {
    const draft = await fetchBossDraft(url);
    manualForm.title = manualForm.title || draft.title;
    manualForm.company = manualForm.company || draft.company;
    manualForm.city = manualForm.city || draft.city;
    manualForm.area = manualForm.area || draft.area;
    manualForm.salaryText = manualForm.salaryText || draft.salaryText;
    manualForm.experience = manualForm.experience || draft.experience;
    manualForm.degree = manualForm.degree || draft.degree;
    manualForm.skills = draft.skills.length > 0 ? draft.skills : manualForm.skills;
    manualForm.jdText = draft.jdText || manualForm.jdText;
    manualForm.url = draft.url || url;

    ElMessage.success('已从采集浏览器抓取，核对后保存');
  } catch (error) {
    ElMessage.error(error instanceof Error ? error.message : '抓取失败');
  } finally {
    bossFetching.value = false;
  }
}

/** 岗位详情里的招呼语。 */
const greetingText = ref('');
const greetingLoading = ref(false);

async function loadGreeting(regenerate = false): Promise<void> {
  const job = store.detail;
  if (!job) return;

  greetingLoading.value = true;
  try {
    if (regenerate) {
      const result = await generateJobGreeting(job.id);
      greetingText.value = result.greeting;
      ElMessage.success('招呼语已生成');
    } else {
      greetingText.value = (await fetchJobGreeting(job.id)).greeting;
    }
  } catch (error) {
    if (regenerate) ElMessage.error(error instanceof Error ? error.message : '生成失败');
  } finally {
    greetingLoading.value = false;
  }
}

async function copyGreetingDetail(): Promise<void> {
  if (!greetingText.value) return;
  try {
    await navigator.clipboard.writeText(greetingText.value);
    ElMessage.success('招呼语已复制，去 BOSS 粘贴');
  } catch {
    ElMessage.warning('复制失败，请手动选中');
  }
}

watch(
  () => store.detail?.id,
  (id) => {
    greetingText.value = '';
    if (id) void loadGreeting();
  },
);

/** 14 天内抓取的岗位标「新」。 */
function isFresh(fetchedAt: string): boolean {
  return Date.now() - new Date(fetchedAt).getTime() <= 14 * 24 * 60 * 60 * 1000;
}

/** 标签依据里「命中在哪个字段」的中文说法。 */
const TAG_FIELD_LABEL: Record<BusinessTagEvidence['field'], string> = {
  title: '标题',
  skills: '技能',
  jd: '岗位描述',
  manual: '手动标记',
  llm: '模型判断',
};

/** 某个标签的判定依据；没有就返回 undefined（老数据还没回填）。 */
function tagEvidenceOf(
  job: { tagEvidence?: BusinessTagEvidence[] },
  tag: string,
): BusinessTagEvidence | undefined {
  return job.tagEvidence?.find((item) => item.tag === tag);
}

/** 一句话说明「为什么给它打这个标签」。 */
function tagEvidenceText(job: { tagEvidence?: BusinessTagEvidence[] }, tag: string): string {
  const item = tagEvidenceOf(job, tag);
  if (!item) return '这条是旧数据，还没有判定依据';
  return `命中「${item.keyword}」（${TAG_FIELD_LABEL[item.field]}）：${item.snippet}`;
}

/** 置信度转百分比文案。 */
function confidenceText(value: number): string {
  return `${Math.round(value * 100)}%`;
}

/** 复制一段面试文案。 */
async function copyInterviewText(text: string): Promise<void> {
  try {
    await navigator.clipboard.writeText(text);
    ElMessage.success('已复制');
  } catch {
    ElMessage.warning('复制失败，请手动选中');
  }
}

/** 打开面试宝典：用当前启用简历；没有就提示先去简历页。 */
async function openInterview(): Promise<void> {
  if (!store.detail) return;

  interviewVisible.value = true;
  interviewLoading.value = true;
  interview.value = null;

  try {
    const resumes: Resume[] = await fetchResumes();
    const active = resumes.find((item) => item.isActive) ?? resumes[0];
    if (!active) {
      ElMessage.warning('先去「简历」页填一份，再生成面试宝典');
      interviewVisible.value = false;
      return;
    }
    interviewResumeId.value = active.id;

    try {
      interview.value = await fetchInterviewGuide(store.detail.id, active.id);
    } catch {
      interview.value = null;
    }
  } finally {
    interviewLoading.value = false;
  }
}

/** 生成（或重新生成）面试宝典。 */
async function runInterview(): Promise<void> {
  if (!store.detail || !interviewResumeId.value) return;

  interviewLoading.value = true;
  try {
    interview.value = await generateInterviewGuide(store.detail.id, interviewResumeId.value);
    ElMessage.success('面试宝典已生成');
  } catch (error) {
    ElMessage.error(error instanceof Error ? error.message : '生成失败');
  } finally {
    interviewLoading.value = false;
  }
}
async function saveManual(): Promise<void> {
  if (manualForm.title.trim().length === 0 || manualForm.company.trim().length === 0) {
    ElMessage.warning('岗位名和公司名是必填的');
    return;
  }
  if (manualForm.jdText.trim().length < 10) {
    ElMessage.warning('JD 正文太短，至少 10 个字');
    return;
  }

  manualSaving.value = true;
  try {
    const saved = await createManualJob({
      title: manualForm.title.trim(),
      company: manualForm.company.trim(),
      city: manualForm.city.trim(),
      area: manualForm.area.trim(),
      salaryText: manualForm.salaryText.trim(),
      experience: manualForm.experience.trim(),
      degree: manualForm.degree.trim(),
      skills: manualForm.skills,
      jdText: manualForm.jdText,
      url: manualForm.url.trim(),
    });
    manualVisible.value = false;
    ElMessage.success(
      saved.source === 'boss'
        ? '已加入岗位库（来源：BOSS；同 id 的岗位会更新，不会新增两条）'
        : '已加入岗位库（来源：手动）',
    );
    await store.refreshAfterImport();
  } catch (error) {
    ElMessage.error(error instanceof Error ? error.message : '保存失败');
  } finally {
    manualSaving.value = false;
  }
}
</script>

<template>
  <section class="page">
    <header class="page-head">
      <h1 class="page-title">岗位库</h1>
      <el-tag type="info" effect="plain">共 {{ store.total }} 条</el-tag>
      <div class="head-actions">
        <el-button type="primary" @click="openManual">手动导入</el-button>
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
        <el-button type="primary" @click="store.applyFilters()">查询</el-button>
        <el-button @click="store.resetFilters()">重置</el-button>
        <el-button text type="primary" @click="showAdvanced = !showAdvanced">
          {{ showAdvanced ? '收起筛选' : '更多筛选' }}
        </el-button>
        <!-- 业务标签常驻：高频筛选项，不折叠；顺序由 JOB_BUSINESS_TAGS 决定（游戏、AI 在最前） -->
        <el-select
          v-model="store.query.tags"
          multiple
          collapse-tags
          collapse-tags-tooltip
          placeholder="业务标签（可多选）"
          class="w-240"
          @change="store.applyFilters()"
        >
          <el-option v-for="tag in JOB_BUSINESS_TAGS" :key="tag" :label="tag" :value="tag" />
        </el-select>
        <template v-if="showAdvanced">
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
        <el-select
          v-model="store.query.areas"
          multiple
          collapse-tags
          collapse-tags-tooltip
          placeholder="区域（可多选）"
          class="w-180"
          @change="store.applyFilters()"
        >
          <el-option
            v-for="area in store.filters?.areas ?? []"
            :key="area"
            :label="area"
            :value="area"
          />
        </el-select>
        <el-select
          v-model="store.query.source"
          placeholder="来源"
          class="w-120"
          @change="store.applyFilters()"
        >
          <el-option label="全部来源" value="" />
          <el-option label="BOSS" value="boss" />
          <el-option label="手动" value="manual" />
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
        <el-checkbox v-model="store.query.applyInProgress" @change="store.applyFilters()">
          投递中
        </el-checkbox>
        <el-select
          v-model="store.query.minScore"
          placeholder="匹配分不限"
          class="w-140"
          @change="store.applyFilters()"
        >
          <el-option label="匹配分不限" :value="''" />
          <el-option label="匹配分 ≥ 60" :value="60" />
          <el-option label="匹配分 ≥ 70" :value="70" />
          <el-option label="匹配分 ≥ 80" :value="80" />
        </el-select>
        <el-select
          v-model="store.query.freshDays"
          placeholder="全部时间"
          class="w-140"
          @change="store.applyFilters()"
        >
          <el-option label="全部时间" :value="''" />
          <el-option label="近 7 天" :value="7" />
          <el-option label="近 14 天" :value="14" />
          <el-option label="近 30 天" :value="30" />
        </el-select>
        </template>
        <el-select v-model="store.query.sort" class="w-140">
          <el-option label="最新抓取" value="fetched_desc" />
          <el-option label="薪资最高" value="salary_desc" />
          <el-option label="匹配分" value="score_desc" />
        </el-select>
        <el-checkbox v-model="store.query.archived" @change="store.applyFilters()">
          回收站（已归档）
        </el-checkbox>
        <el-checkbox
          v-model="store.query.excludeOutsourcing"
          @change="store.applyFilters()"
        >
          排除外包
        </el-checkbox>
        <el-button
          v-if="!store.query.archived"
          :disabled="selectedIds.length === 0"
          type="danger"
          plain
          @click="archiveSelected"
        >
          批量归档{{ selectedIds.length > 0 ? `（${selectedIds.length}）` : '' }}
        </el-button>
        <el-button
          v-else
          :disabled="selectedIds.length === 0"
          type="primary"
          plain
          @click="restoreSelected"
        >
          批量恢复{{ selectedIds.length > 0 ? `（${selectedIds.length}）` : '' }}
        </el-button>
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
        @selection-change="onSelectionChange"
      >
        <el-table-column type="selection" width="44" />
        <el-table-column label="岗位 / 公司" min-width="260">
          <template #default="{ row }: { row: JobListItem }">
            <div class="job-title">{{ row.title }}</div>
            <div class="job-company">
              {{ row.company }} · {{ row.city }}{{ row.area ? `·${row.area}` : '' }}
              <el-tooltip
                v-for="tag in row.tags"
                :key="tag"
                :content="tagEvidenceText(row, tag)"
                placement="top"
              >
                <el-tag
                  size="small"
                  :type="tag === '外包' ? 'warning' : 'success'"
                  effect="plain"
                >
                  {{ tag === '外包' && row.outsourcing === 'yes' ? '外包（已标记）' : tag }}
                </el-tag>
              </el-tooltip>
              <el-tag v-if="row.source === 'manual'" size="small" type="warning" effect="plain">
                手动
              </el-tag>
              <el-tag v-if="isFresh(row.fetchedAt)" size="small" type="danger" effect="plain">
                新
              </el-tag>
            </div>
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

        <el-table-column label="操作" width="200" align="center">
          <template #default="{ row }: { row: JobListItem }">
            <template v-if="!store.query.archived">
              <el-button link type="primary" @click.stop="openApply(row)">投递</el-button>
              <el-button link type="primary" @click.stop="openRowInBrowser(row)">去 BOSS</el-button>
              <!-- 包一层 span 拦冒泡：el-dropdown 不会把 @click.stop 转发到根元素，
                   直接写会冒到表格行、把详情抽屉一起打开 -->
              <span class="row-more" @click.stop>
                <el-dropdown trigger="click" @command="onRowCommand">
                  <el-button link>更多</el-button>
                  <template #dropdown>
                    <el-dropdown-menu>
                      <el-dropdown-item :command="'copy:' + row.id">复制链接</el-dropdown-item>
                      <el-dropdown-item :command="'archive:' + row.id" divided>归档</el-dropdown-item>
                    </el-dropdown-menu>
                  </template>
                </el-dropdown>
              </span>
            </template>
            <el-button v-else link type="primary" @click.stop="restoreOne(row)">恢复</el-button>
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

    <el-dialog v-model="applyVisible" title="加入投递跟踪" width="560px">
      <div class="muted small apply-job">
        {{ applyJob?.title }} · {{ applyJob?.company }} · {{ applyJob?.salaryText || '薪资未标' }}
      </div>

      <el-form label-width="70px" label-position="left">
        <el-form-item label="层级">
          <el-radio-group v-model="applyTier">
            <el-radio-button label="recon">侦察</el-radio-button>
            <el-radio-button label="trial">试水</el-radio-button>
            <el-radio-button label="formal">正式</el-radio-button>
          </el-radio-group>
        </el-form-item>
        <el-form-item label="状态">
          <el-radio-group v-model="applyStatus">
            <el-radio label="todo">待投</el-radio>
            <el-radio label="applied">已投</el-radio>
          </el-radio-group>
        </el-form-item>
      </el-form>

      <div class="muted small">
        建议：{{ applyJob ? TIER_LABELS[suggestTier(applyJob)] : '—' }}（按目标公司 / 外包 / 分数自动判断，可改）
      </div>

      <template #footer>
        <el-button @click="applyVisible = false">取消</el-button>
        <el-button type="primary" :loading="applySaving" @click="confirmApply">确认</el-button>
      </template>
    </el-dialog>

    <el-dialog v-model="manualVisible" title="手动导入岗位（BOSS 链接 / 其他平台 JD）" width="720px">
      <el-alert
        title="BOSS 岗位：粘贴链接直接抓取；其他平台：把 JD 整段粘到下面"
        type="info"
        :closable="false"
        show-icon
        class="manual-tip"
      />

      <div class="boss-fetch-row">
        <el-input
          v-model="manualForm.url"
          placeholder="粘贴 BOSS 岗位链接（zhipin.com/job_detail/...）"
          clearable
          @keyup.enter="runFetchBoss"
        />
        <el-button type="primary" :loading="bossFetching" @click="runFetchBoss">
          从 BOSS 链接抓取
        </el-button>
      </div>
      <div class="muted small boss-fetch-hint">
        会用采集浏览器（带登录态）打开并读取页面；首次可能要等 20~30 秒，抓完核对下面的字段再保存
      </div>

      <el-input
        v-model="manualText"
        type="textarea"
        :rows="6"
        placeholder="其他平台（猎聘 / 拉勾 / 公司官网）把 JD 整段粘进来，粘贴后自动识别字段"
        @paste="onPasteAutoParse"
      />

      <div class="manual-actions">
        <el-button :loading="manualParsing" @click="runParse">重新识别</el-button>
        <span class="muted small">识别是本地规则，不花 token；识别不准直接改下面表单</span>
      </div>

      <el-form label-width="80px" label-position="left" class="manual-form">
        <el-form-item label="岗位名" required>
          <el-input v-model="manualForm.title" />
        </el-form-item>
        <el-form-item label="公司" required>
          <el-input v-model="manualForm.company" />
        </el-form-item>

        <el-row :gutter="12">
          <el-col :span="12">
            <el-form-item label="城市">
              <el-input v-model="manualForm.city" />
            </el-form-item>
          </el-col>
          <el-col :span="12">
            <el-form-item label="区域">
              <el-input v-model="manualForm.area" />
            </el-form-item>
          </el-col>
        </el-row>

        <el-row :gutter="12">
          <el-col :span="8">
            <el-form-item label="薪资">
              <el-input v-model="manualForm.salaryText" placeholder="10-15K" />
            </el-form-item>
          </el-col>
          <el-col :span="8">
            <el-form-item label="经验">
              <el-input v-model="manualForm.experience" placeholder="1-3年" />
            </el-form-item>
          </el-col>
          <el-col :span="8">
            <el-form-item label="学历">
              <el-input v-model="manualForm.degree" placeholder="本科" />
            </el-form-item>
          </el-col>
        </el-row>

        <el-form-item label="技能">
          <el-select
            v-model="manualForm.skills"
            multiple
            filterable
            allow-create
            default-first-option
            class="w-full"
            placeholder="回车添加，例如 Vue3"
          />
        </el-form-item>

        <el-form-item label="JD 正文" required>
          <el-input v-model="manualForm.jdText" type="textarea" :rows="6" />
        </el-form-item>
      </el-form>

      <template #footer>
        <el-button @click="manualVisible = false">取消</el-button>
        <el-button type="primary" :loading="manualSaving" @click="saveManual">保存并入库</el-button>
      </template>
    </el-dialog>

    <el-dialog v-model="interviewVisible" title="面试宝典与押题" width="760px">
      <div v-if="interviewLoading" class="interview-loading">正在准备题目（约 5-15 秒）…</div>

      <template v-else-if="interview">
        <el-alert
          :title="interview.jobSummary"
          type="info"
          :closable="false"
          show-icon
          class="interview-summary"
        />

        <div v-if="interview.selfIntro" class="advice-section">
          <div class="section-label">
            60 秒自我介绍
            <el-button text type="primary" size="small" @click="copyInterviewText(interview.selfIntro)">
              复制
            </el-button>
          </div>
          <div class="interview-summary-body">{{ interview.selfIntro }}</div>
        </div>

        <div v-if="interview.resumeTips.length > 0" class="advice-section">
          <div class="section-label">这份简历投该岗位，建议这样改</div>
          <ul class="qa-outline">
            <li v-for="item in interview.resumeTips" :key="item">{{ item }}</li>
          </ul>
          <div class="muted small">只给建议，不会改动你的基础简历；需要完整改写可在「匹配工作台」用「按该岗改写」。</div>
        </div>

        <div class="advice-section">
          <div class="section-label">押题（按这个岗位的 JD 与你的简历生成）</div>
          <div v-for="(item, index) in interview.likelyQuestions" :key="item.question" class="qa">
            <div class="qa-question">{{ index + 1 }}. {{ item.question }}</div>
            <div class="small muted">为什么问：{{ item.why }}</div>
            <ul class="qa-outline">
              <li v-for="point in item.outline" :key="point">{{ point }}</li>
            </ul>
            <div v-if="item.resumeHook" class="qa-hook">可引用：{{ item.resumeHook }}</div>
          </div>
        </div>

        <div class="advice-section">
          <div class="section-label">技术深挖</div>
          <div v-for="item in interview.techQuestions" :key="item.question" class="qa">
            <div class="qa-question">{{ item.question }}</div>
            <ul class="qa-outline">
              <li v-for="point in item.answerPoints" :key="point">{{ point }}</li>
            </ul>
          </div>
        </div>

        <el-row :gutter="16">
          <el-col :span="12">
            <div class="advice-section">
              <div class="section-label">可以反问的</div>
              <ul class="qa-outline">
                <li v-for="item in interview.questionsToAsk" :key="item">{{ item }}</li>
              </ul>
            </div>
          </el-col>
          <el-col :span="12">
            <div class="advice-section">
              <div class="section-label">红旗提醒</div>
              <ul class="qa-outline warn">
                <li v-for="item in interview.redFlags" :key="item">{{ item }}</li>
              </ul>
              <div v-if="interview.redFlags.length === 0" class="muted small">没发现明显风险</div>
            </div>
          </el-col>
        </el-row>
      </template>

      <el-empty v-else description="还没有这份面试宝典" :image-size="80">
        <el-button type="primary" :loading="interviewLoading" @click="runInterview">生成</el-button>
      </el-empty>

      <template #footer>
        <el-button @click="interviewVisible = false">关闭</el-button>
        <el-button type="primary" :loading="interviewLoading" @click="runInterview">
          {{ interview ? '重新生成' : '生成' }}
        </el-button>
      </template>
    </el-dialog>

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

          <div class="drawer-company">
            <span class="drawer-company-name">{{ store.detail.company }}</span>
            <el-tag
              v-if="store.detail.outsourcing === 'yes'"
              size="small"
              type="warning"
              effect="plain"
            >
              外包（人工标记）
            </el-tag>
            <el-tag
              v-else-if="store.detail.outsourcing === 'no'"
              size="small"
              type="success"
              effect="plain"
            >
              非外包（人工标记）
            </el-tag>
            <el-tag
              v-else-if="store.detail.tags.includes('外包')"
              size="small"
              type="warning"
              effect="plain"
            >
              疑似外包（关键词）
            </el-tag>
            <el-tag v-else size="small" type="info" effect="plain">未发现外包信号</el-tag>

            <el-dropdown trigger="click" class="outsourcing-action" @command="markOutsourcing">
              <el-button text type="primary" size="small" :loading="outsourcingSaving">
                标记公司
              </el-button>
              <template #dropdown>
                <el-dropdown-menu>
                  <el-dropdown-item command="yes">标记为外包</el-dropdown-item>
                  <el-dropdown-item command="no">标记为非外包</el-dropdown-item>
                  <el-dropdown-item command="auto" divided>恢复自动判断</el-dropdown-item>
                </el-dropdown-menu>
              </template>
            </el-dropdown>

            <span class="muted small">岗位级标记，只影响这个岗位</span>
          </div>

          <!-- 模型行业判定：和规则标签分开显示，来源标清楚 -->
          <div v-if="store.detail.industry" class="tag-evidence">
            <div class="muted small">
              模型判断行业（规则判不出标签时补充，不等于公司主营）
            </div>
            <div class="evidence-row">
              <el-tag size="small" type="info" effect="plain">
                {{ store.detail.industry.industry }}
              </el-tag>
              <span class="muted small">置信度 {{ confidenceText(store.detail.industry.confidence) }}</span>
              <span class="muted small">{{ store.detail.industry.model }}</span>
            </div>
            <div class="evidence-snippet">{{ store.detail.industry.reason }}</div>
          </div>

          <!-- 标签判定依据：每条标签命中了哪个词、出现在哪、原句是什么 -->
          <div v-if="store.detail.tagEvidence?.length" class="tag-evidence">
            <div class="muted small">标签依据：为什么给这个岗位打这些标签</div>
            <div
              v-for="item in store.detail.tagEvidence"
              :key="`${item.tag}-${item.keyword}`"
              class="evidence-row"
            >
              <el-tag size="small" effect="plain">{{ item.tag }}</el-tag>
              <span class="muted small">命中「{{ item.keyword }}」· {{ TAG_FIELD_LABEL[item.field] }}</span>
              <span class="evidence-snippet">{{ item.snippet }}</span>
            </div>
          </div>

          <div class="drawer-section">
            <div class="section-label">
              打招呼
              <span class="greeting-actions">
                <el-button
                  text
                  type="primary"
                  size="small"
                  :disabled="!greetingText"
                  @click="copyGreetingDetail"
                >
                  复制
                </el-button>
                <el-button
                  text
                  type="primary"
                  size="small"
                  :loading="greetingLoading"
                  @click="loadGreeting(true)"
                >
                  {{ greetingText ? '重新生成' : '生成' }}
                </el-button>
              </span>
            </div>
            <p class="greeting-text">
              {{ greetingText || '（还没有招呼语；生成需要这个岗位有匹配记录）' }}
            </p>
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
            <div class="section-label">BOSS 链接</div>
            <div v-if="urlEditing" class="url-row">
              <el-input
                v-model="urlDraft"
                size="small"
                placeholder="https://www.zhipin.com/job_detail/..."
                @keyup.enter="saveUrl"
              />
              <el-button size="small" type="primary" @click="saveUrl">保存</el-button>
              <el-button size="small" @click="urlEditing = false">取消</el-button>
            </div>
            <div v-if="!urlEditing" class="url-row">
              <a v-if="store.detail?.url" :href="store.detail?.url" target="_blank" rel="noreferrer">
                {{ store.detail?.url }}
              </a>
              <span v-else class="muted small">未填写；手动岗位可以在这里补链接</span>
              <el-button
                link
                type="primary"
                @click="urlEditing = true; urlDraft = store.detail?.url ?? ''"
              >
                {{ store.detail?.url ? '编辑' : '补链接' }}
              </el-button>
            </div>
          </div>

          <div class="drawer-section">
            <div class="section-label">JD 原文</div>
            <pre class="jd-text">{{ store.detail?.jdText || '（没有抓到 JD 正文）' }}</pre>
          </div>

          <div class="drawer-footer">
            <div class="footer-left">
              <el-button
                type="primary"
                @click="openApply(store.detail as unknown as JobListItem)"
              >
                投递
              </el-button>
              <el-button type="primary" :loading="interviewLoading" @click="openInterview">
                面试宝典
              </el-button>
              <el-button v-if="store.detail?.url" @click="copyDetailLink">复制链接</el-button>
              <el-button v-if="store.detail?.url" type="primary" @click="openDetailInBrowser">
                在采集浏览器打开
              </el-button>
            </div>
            <span class="muted small">抓取于 {{ formatDate(store.detail?.fetchedAt ?? '') }}</span>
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

.w-200 {
  width: 200px;
}

.w-140 {
  width: 140px;
}

.w-90 {
  width: 90px;
}

.w-120 {
  width: 120px;
}

.manual-actions {
  display: flex;
  align-items: center;
  gap: 10px;
  margin: 10px 0 4px;
}

.manual-tip {
  margin-bottom: 12px;
}

.row-more {
  margin-left: 8px;
  vertical-align: middle;
}

.boss-fetch-row {
  display: flex;
  gap: 8px;
  margin-bottom: 4px;
}

.boss-fetch-hint {
  margin-bottom: 12px;
}

.manual-form {
  margin-top: 8px;
}

.w-full {
  width: 100%;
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

.drawer-company {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  gap: 8px;
  margin: -6px 0 16px;
}

.drawer-company-name {
  font-weight: 600;
}

.outsourcing-action {
  margin-left: 4px;
}

.drawer-section {
  margin-bottom: 16px;
}

.url-row {
  display: flex;
  align-items: center;
  gap: 8px;
  word-break: break-all;
}

.url-row a {
  color: var(--el-color-primary);
  font-size: 13px;
}

.greeting-actions {
  margin-left: 8px;
}

.greeting-text {
  margin: 6px 0 0;
  line-height: 1.7;
  white-space: pre-wrap;
  background: var(--el-fill-color-lighter);
  padding: 8px;
  border-radius: 6px;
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

.footer-left {
  display: flex;
  align-items: center;
  gap: 12px;
}

.interview-loading {
  padding: 30px 0;
  text-align: center;
  color: var(--el-text-color-secondary);
}

.interview-summary {
  margin-bottom: 14px;
}

.interview-summary-body {
  line-height: 1.7;
  white-space: pre-wrap;
}

.advice-section {
  margin-bottom: 14px;
}

.section-label {
  font-size: 13px;
  color: var(--el-text-color-secondary);
  margin-bottom: 6px;
}

.qa {
  padding: 8px 0;
  border-bottom: 1px dashed var(--el-border-color-lighter);
}

.qa-question {
  font-weight: 500;
  margin-bottom: 4px;
}

.qa-outline {
  margin: 4px 0 0;
  padding-left: 18px;
  font-size: 13px;
  line-height: 1.8;
}

.qa-outline.warn li {
  color: var(--el-color-danger);
}

.qa-hook {
  margin-top: 4px;
  font-size: 12px;
  color: var(--el-color-primary);
}

/* 标签判定依据：一眼看清「命中什么词、在哪命中、原句是什么」 */
.tag-evidence {
  margin-top: 12px;
  padding: 10px 12px;
  border-radius: 6px;
  background: var(--el-fill-color-lighter);
}

.evidence-row {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  gap: 6px;
  margin-top: 6px;
}

.evidence-snippet {
  flex: 1 1 100%;
  font-size: 12px;
  color: var(--el-text-color-secondary);
  word-break: break-all;
}
</style>
