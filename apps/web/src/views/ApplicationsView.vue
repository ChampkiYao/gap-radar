<script setup lang="ts">
/**
 * 投递跟踪页：漏斗统计 + 状态流转 + 跟进提醒。
 *
 * 交互取舍：
 * - 状态/日期/备注都行内编辑，改完立即保存（个人工具不值得再加一层「编辑弹窗」）；
 * - 筛选只按状态，避免做一堆没人用的组合条件；
 * - 删除只是删跟踪记录，岗位本身不动。
 */
import { computed, onMounted, reactive, ref } from 'vue';
import { ElMessage, ElMessageBox } from 'element-plus';
import type {
  Application,
  ApplicationStats,
  ApplicationStatus,
  ApplicationTier,
  AtsReport,
  ChatAnalysis,
  ChatMessage,
  ChatReplyResult,
  InterviewGuide,
  Job,
  PrepChecklistKey,
  ResumeReview,
  ResumeVariant,
  TargetCompany,
} from '@gap/shared';
import { PREP_CHECKLIST_ITEMS } from '@gap/shared';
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
import { fetchJob } from '@/api/jobs';
import { openUrlInCrawlBrowser } from '@/api/crawl';
import {
  addChatMessage,
  analyzeChat,
  deleteChatMessage,
  fetchChatMessages,
  generateChatReply,
} from '@/api/chat';
import { fetchInterviewGuide, generateInterviewGuide } from '@/api/interview';
import { fetchResumes } from '@/api/resumes';
import { fetchAtsReport } from '@/api/resume-ats';
import { fetchReview, generateReview } from '@/api/resume-review';
import { fetchJobGreeting, generateJobGreeting } from '@/api/greeting';
import {
  fetchResumeKit,
  generateResumeKit,
  resumeKitPrintUrl,
} from '@/api/resume-kit';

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

/** 出发前确认的项数（抽屉进度与列表提醒共用）。 */
const PREP_TOTAL = PREP_CHECKLIST_ITEMS.length;

const items = ref<Application[]>([]);
const stats = ref<ApplicationStats | null>(null);
const loading = ref(false);
const filter = ref<'' | ApplicationStatus>('');

/** 投递包：把一条投递的所有动作收敛到一个抽屉。 */
const hubVisible = ref(false);
const hubRow = ref<Application | null>(null);

function openHub(row: Application): void {
  hubRow.value = row;
  hubVisible.value = true;
}

/** 岗位详情：投递页直接看 JD，不用跳岗位库。 */
const detailVisible = ref(false);
const detailLoading = ref(false);
const detailJob = ref<Job | null>(null);

async function openJobDetail(row: Application): Promise<void> {
  detailVisible.value = true;
  detailLoading.value = true;
  detailJob.value = null;
  try {
    detailJob.value = await fetchJob(row.jobId);
  } catch (error) {
    ElMessage.error(error instanceof Error ? error.message : '加载岗位详情失败');
    detailVisible.value = false;
  } finally {
    detailLoading.value = false;
  }
}

/** 去 BOSS 沟通：用采集浏览器打开（带登录态），失败再退回默认浏览器。 */
async function openBossChat(url: string): Promise<void> {
  const link = url.trim();
  if (link.length === 0) {
    ElMessage.warning('这个岗位没有 BOSS 链接（手动导入的岗位）');
    return;
  }

  try {
    const result = await openUrlInCrawlBrowser(link);
    if (result.loggedIn) {
      ElMessage.success('已在采集浏览器打开，点「立即沟通」即可');
    } else {
      ElMessage.warning('已打开，但采集浏览器未登录：先去采集页扫码');
    }
  } catch {
    window.open(link, '_blank', 'noopener');
    ElMessage.warning('采集浏览器没启动，已用默认浏览器打开（可能未登录）');
  }
}

async function hubChangeTier(tier: ApplicationTier): Promise<void> {
  if (!hubRow.value) return;
  try {
    const saved = await updateApplication(hubRow.value.jobId, { tier });
    Object.assign(hubRow.value, saved);
    await load();
  } catch (error) {
    ElMessage.error(error instanceof Error ? error.message : '保存失败');
  }
}

async function hubChangeStatus(status: ApplicationStatus): Promise<void> {
  if (!hubRow.value) return;
  try {
    const saved = await updateApplication(hubRow.value.jobId, { status });
    Object.assign(hubRow.value, saved);
    await load();
    if (status === 'interview' && hubRow.value.prepChecklist.length < PREP_TOTAL) {
      ElMessage.warning('出发前确认还没问齐：先补薪资/地点/流程，别白跑一趟');
    }
  } catch (error) {
    ElMessage.error(error instanceof Error ? error.message : '保存失败');
  }
}

async function hubChangeFollowUp(value: string): Promise<void> {
  if (!hubRow.value) return;
  try {
    const saved = await updateApplication(hubRow.value.jobId, { followUpAt: value || '' });
    Object.assign(hubRow.value, saved);
    await load();
  } catch (error) {
    ElMessage.error(error instanceof Error ? error.message : '保存失败');
  }
}

/** 出发前确认：勾选即保存，已问清的项数在抽屉里显示。 */
const prepSaving = ref(false);
const hubPrepDone = computed(() => hubRow.value?.prepChecklist.length ?? 0);

/** 薪资项把岗位标注的区间带出来，省得再去翻 JD。 */
function prepAsk(item: (typeof PREP_CHECKLIST_ITEMS)[number]): string {
  const salaryText = hubRow.value?.job.salaryText ?? '';
  if (item.key === 'salary' && salaryText.length > 0) {
    return `${item.ask}（岗位标注 ${salaryText}）`;
  }
  return item.ask;
}

async function togglePrep(key: PrepChecklistKey): Promise<void> {
  if (!hubRow.value || prepSaving.value) return;

  const current = hubRow.value.prepChecklist;
  const next = current.includes(key)
    ? current.filter((item) => item !== key)
    : [...current, key];
  const jobId = hubRow.value.jobId;

  prepSaving.value = true;
  try {
    const saved = await updateApplication(jobId, { prepChecklist: next });
    Object.assign(hubRow.value, saved);
    await load();
  } catch (error) {
    ElMessage.error(error instanceof Error ? error.message : '保存失败');
  } finally {
    prepSaving.value = false;
  }
}

/** 目标公司。 */
const targets = ref<TargetCompany[]>([]);
const newTarget = ref('');
const targetSaving = ref(false);

/** 面试宝典：先读已有记录（不花钱），没有或想更新时才生成。 */
const guideVisible = ref(false);
const guideLoading = ref(false);
const guide = ref<InterviewGuide | null>(null);
const guideJob = ref<Application | null>(null);
const guideResumeId = ref('');

async function openGuide(row: Application): Promise<void> {
  guideJob.value = row;
  guide.value = null;
  guideVisible.value = true;
  guideLoading.value = true;

  try {
    const resumes = await fetchResumes();
    const active = resumes.find((item) => item.isActive) ?? resumes[0];
    if (!active) {
      ElMessage.warning('先去「简历」页填一份，再生成面试宝典');
      guideVisible.value = false;
      return;
    }

    guideResumeId.value = active.id;
    try {
      guide.value = await fetchInterviewGuide(row.jobId, active.id);
    } catch {
      guide.value = null;
    }
  } finally {
    guideLoading.value = false;
  }
}

async function runGuide(): Promise<void> {
  if (!guideJob.value || guideResumeId.value.length === 0) return;

  guideLoading.value = true;
  try {
    guide.value = await generateInterviewGuide(guideJob.value.jobId, guideResumeId.value);
    ElMessage.success('面试宝典已生成');
  } catch (error) {
    ElMessage.error(error instanceof Error ? error.message : '生成失败');
  } finally {
    guideLoading.value = false;
  }
}

/** 内推记录。 */
const referralVisible = ref(false);
const referralJob = ref<Application | null>(null);
const referralSaving = ref(false);
const referralForm = reactive({
  contact: '',
  status: '' as '' | 'requested' | 'submitted' | 'interview',
  note: '',
});

const REFERRAL_LABELS: Record<string, string> = {
  requested: '已求内推',
  submitted: '已内推',
  interview: '内推面试',
};

function openReferral(row: Application): void {
  referralJob.value = row;
  referralForm.contact = row.referralContact;
  referralForm.status = row.referralStatus;
  referralForm.note = row.referralNote;
  referralVisible.value = true;
}

async function saveReferral(): Promise<void> {
  if (!referralJob.value) return;

  referralSaving.value = true;
  try {
    await updateApplication(referralJob.value.jobId, {
      referralContact: referralForm.contact.trim(),
      referralStatus: referralForm.status,
      referralNote: referralForm.note.trim(),
    });
    referralVisible.value = false;
    await load();
    ElMessage.success('内推记录已保存');
  } catch (error) {
    ElMessage.error(error instanceof Error ? error.message : '保存失败');
  } finally {
    referralSaving.value = false;
  }
}

/** ATS 模拟检测（免费，不调用模型）。 */
const atsVisible = ref(false);
const atsLoading = ref(false);
const atsReport = ref<AtsReport | null>(null);
const atsJob = ref<Application | null>(null);

async function openAts(row: Application): Promise<void> {
  atsJob.value = row;
  atsReport.value = null;
  atsVisible.value = true;
  atsLoading.value = true;

  try {
    const resumes = await fetchResumes();
    const active = resumes.find((item) => item.isActive) ?? resumes[0];
    if (!active) {
      ElMessage.warning('先去「简历」页填一份');
      atsVisible.value = false;
      return;
    }
    atsReport.value = await fetchAtsReport(row.jobId, active.id);
  } catch (error) {
    ElMessage.error(error instanceof Error ? error.message : '检测失败');
    atsVisible.value = false;
  } finally {
    atsLoading.value = false;
  }
}

function verdictLabel(verdict: AtsReport['verdict']): string {
  return verdict === 'pass' ? '可以通过' : verdict === 'borderline' ? '边缘，建议优化' : '大概率被刷';
}

function verdictType(verdict: AtsReport['verdict']): 'success' | 'warning' | 'danger' {
  return verdict === 'pass' ? 'success' : verdict === 'borderline' ? 'warning' : 'danger';
}

/** 岗位定制材料：摘要 + 要点 + 求职信 + 打印/PDF。 */
const kitVisible = ref(false);
const kitLoading = ref(false);
const kit = ref<ResumeVariant | null>(null);
const kitJob = ref<Application | null>(null);
const kitResumeId = ref('');

/** AI 审稿。 */
const review = ref<ResumeReview | null>(null);
const reviewLoading = ref(false);

async function loadReview(): Promise<void> {
  if (!kitJob.value || kitResumeId.value.length === 0) return;
  try {
    review.value = await fetchReview(kitJob.value.jobId, kitResumeId.value);
  } catch {
    review.value = null;
  }
}

async function runReview(): Promise<void> {
  if (!kitJob.value || kitResumeId.value.length === 0) return;

  reviewLoading.value = true;
  try {
    review.value = await generateReview(kitJob.value.jobId, kitResumeId.value);
    ElMessage.success('审稿完成');
  } catch (error) {
    ElMessage.error(error instanceof Error ? error.message : '审稿失败');
  } finally {
    reviewLoading.value = false;
  }
}

function severityType(severity: ResumeReview['issues'][number]['severity']): 'danger' | 'warning' | 'info' {
  return severity === 'high' ? 'danger' : severity === 'medium' ? 'warning' : 'info';
}

async function openKit(row: Application): Promise<void> {
  kitJob.value = row;
  kit.value = null;
  kitVisible.value = true;
  kitLoading.value = true;

  try {
    const resumes = await fetchResumes();
    const active = resumes.find((item) => item.isActive) ?? resumes[0];
    if (!active) {
      ElMessage.warning('先去「简历」页填一份');
      kitVisible.value = false;
      return;
    }

    kitResumeId.value = active.id;
    kit.value = await fetchResumeKit(row.jobId, active.id);
    await loadReview();
  } catch {
    kit.value = null;
  } finally {
    kitLoading.value = false;
  }
}

async function runKit(): Promise<void> {
  if (!kitJob.value || kitResumeId.value.length === 0) return;

  kitLoading.value = true;
  try {
    kit.value = await generateResumeKit(kitJob.value.jobId, kitResumeId.value);
    ElMessage.success('定制材料已生成');
  } catch (error) {
    ElMessage.error(error instanceof Error ? error.message : '生成失败');
  } finally {
    kitLoading.value = false;
  }
}

function openKitPrint(): void {
  if (!kitJob.value || kitResumeId.value.length === 0) return;
  window.open(resumeKitPrintUrl(kitJob.value.jobId, kitResumeId.value), '_blank');
}

/** HR 话术建议与聊天记录。 */
const chatVisible = ref(false);
const chatJob = ref<Application | null>(null);
const chatMessage = ref('');
const chatLoading = ref(false);
const chatResult = ref<ChatReplyResult | null>(null);
const chatMessages = ref<ChatMessage[]>([]);
const greetingText = ref('');
const greetingLoading = ref(false);
const chatRole = ref<'hr' | 'me'>('hr');
const chatDraft = ref('');
const chatSaving = ref(false);
const chatAnalysis = ref<ChatAnalysis | null>(null);
const chatAnalyzing = ref(false);

async function openChat(row: Application): Promise<void> {
  chatJob.value = row;
  chatMessage.value = '';
  chatResult.value = null;
  chatAnalysis.value = null;
  chatRole.value = 'hr';
  chatDraft.value = '';
  chatVisible.value = true;

  try {
    chatMessages.value = await fetchChatMessages(row.jobId);
  } catch {
    chatMessages.value = [];
  }

  try {
    greetingText.value = (await fetchJobGreeting(row.jobId)).greeting;
  } catch {
    greetingText.value = '';
  }
}

async function genGreeting(): Promise<void> {
  if (!chatJob.value) return;

  greetingLoading.value = true;
  try {
    greetingText.value = (await generateJobGreeting(chatJob.value.jobId)).greeting;
    ElMessage.success('招呼语已生成');
  } catch (error) {
    ElMessage.error(error instanceof Error ? error.message : '生成失败');
  } finally {
    greetingLoading.value = false;
  }
}

async function addChat(): Promise<void> {
  if (!chatJob.value) return;

  const content = chatDraft.value.trim();
  if (content.length === 0) {
    ElMessage.warning('先输入一条消息');
    return;
  }

  chatSaving.value = true;
  try {
    const saved = await addChatMessage(chatJob.value.jobId, chatRole.value, content);
    chatMessages.value = [...chatMessages.value, saved];
    chatDraft.value = '';
    if (chatRole.value === 'hr') chatMessage.value = content;
  } catch (error) {
    ElMessage.error(error instanceof Error ? error.message : '保存失败');
  } finally {
    chatSaving.value = false;
  }
}

async function removeChat(item: ChatMessage): Promise<void> {
  try {
    await deleteChatMessage(item.id);
    chatMessages.value = chatMessages.value.filter((message) => message.id !== item.id);
  } catch (error) {
    ElMessage.error(error instanceof Error ? error.message : '删除失败');
  }
}

async function analyzeCurrentChat(): Promise<void> {
  if (!chatJob.value) return;
  if (chatMessages.value.length === 0) {
    ElMessage.warning('先加几条聊天记录');
    return;
  }

  chatAnalyzing.value = true;
  try {
    chatAnalysis.value = await analyzeChat(chatJob.value.jobId);
  } catch (error) {
    ElMessage.error(error instanceof Error ? error.message : '分析失败');
  } finally {
    chatAnalyzing.value = false;
  }
}

async function generateReply(): Promise<void> {
  if (chatMessage.value.trim().length === 0) {
    ElMessage.warning('先把 HR 最新一条消息粘进来，或在上面记录聊天');
    return;
  }

  chatLoading.value = true;
  try {
    chatResult.value = await generateChatReply(
      chatMessage.value,
      chatJob.value?.jobId ?? null,
      chatMessages.value.map((item) => ({ role: item.role, content: item.content })),
    );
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
    if (status === 'interview' && row.prepChecklist.length < PREP_TOTAL) {
      ElMessage.warning('出发前确认还没问齐：打开「投递包」补上薪资/地点/流程，别白跑一趟');
    }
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
              <el-tag v-if="row.referralStatus" size="small" type="success" effect="plain">
                内推 · {{ REFERRAL_LABELS[row.referralStatus] }}
              </el-tag>
              <el-tag
                v-if="row.status === 'interview' && row.prepChecklist.length < PREP_TOTAL"
                size="small"
                type="warning"
                effect="plain"
              >
                出发前 {{ row.prepChecklist.length }}/{{ PREP_TOTAL }}
              </el-tag>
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

        <el-table-column label="操作" width="220" align="center">
          <template #default="{ row }: { row: Application }">
            <el-button link type="primary" @click="openJobDetail(row)">详情</el-button>
            <el-button
              link
              type="primary"
              :disabled="!row.job.url"
              @click="openBossChat(row.job.url)"
            >
              去 BOSS
            </el-button>
            <el-button link @click="openHub(row)">打开</el-button>
          </template>
        </el-table-column>
      </el-table>

      <el-empty v-if="!loading && items.length === 0" description="还没有投递记录：去岗位库点「投递」加入跟踪">
        <router-link to="/jobs">
          <el-button type="primary">去岗位库</el-button>
        </router-link>
      </el-empty>
    </el-card>

    <el-dialog v-model="atsVisible" title="ATS 模拟检测" width="720px">
      <div class="muted small chat-job">
        {{ atsJob?.job.title }} · {{ atsJob?.job.company }}
      </div>

      <div v-loading="atsLoading">
        <template v-if="atsReport">
          <div class="ats-head">
            <el-progress
              type="circle"
              :percentage="atsReport.score"
              :width="80"
              :status="atsReport.verdict === 'pass' ? 'success' : atsReport.verdict === 'fail' ? 'exception' : 'warning'"
            />
            <div>
              <el-tag :type="verdictType(atsReport.verdict)" effect="plain">
                {{ verdictLabel(atsReport.verdict) }}
              </el-tag>
              <div class="muted small ats-explain">
                模拟企业简历筛选：关键词覆盖 70% + 结构完整度 30%，仅供参考
              </div>
            </div>
          </div>

          <div class="advice-section">
            <div class="section-label">结构检查</div>
            <div v-for="check in atsReport.checks" :key="check.name" class="ats-check">
              <span :class="check.pass ? 'ok' : 'bad'">{{ check.pass ? '✓' : '✗' }}</span>
              <b>{{ check.name }}</b>
              <span class="muted small">{{ check.detail }}</span>
            </div>
          </div>

          <div v-if="atsReport.missingKeywords.length > 0" class="advice-section">
            <div class="section-label">简历里没出现的关键词</div>
            <el-tag
              v-for="keyword in atsReport.missingKeywords"
              :key="keyword"
              type="danger"
              effect="plain"
              class="keyword-tag"
            >
              {{ keyword }}
            </el-tag>
          </div>

          <div v-if="atsReport.tips.length > 0" class="advice-section">
            <div class="section-label">优化建议</div>
            <ul class="qa-outline">
              <li v-for="tip in atsReport.tips" :key="tip">{{ tip }}</li>
            </ul>
          </div>
        </template>
      </div>

      <template #footer>
        <el-button @click="atsVisible = false">关闭</el-button>
      </template>
    </el-dialog>

    <el-dialog v-model="referralVisible" title="内推记录" width="560px">
      <div class="muted small chat-job">
        {{ referralJob?.job.title }} · {{ referralJob?.job.company }}
      </div>

      <el-form label-width="80px" label-position="left">
        <el-form-item label="状态">
          <el-select v-model="referralForm.status" style="width: 180px">
            <el-option label="无" value="" />
            <el-option label="已求内推" value="requested" />
            <el-option label="已内推" value="submitted" />
            <el-option label="内推面试" value="interview" />
          </el-select>
        </el-form-item>
        <el-form-item label="联系人">
          <el-input v-model="referralForm.contact" placeholder="内推人 / 渠道，如：前同事小王、牛客" />
        </el-form-item>
        <el-form-item label="备注">
          <el-input
            v-model="referralForm.note"
            type="textarea"
            :rows="3"
            placeholder="内推码、进度、对方反馈"
          />
        </el-form-item>
      </el-form>

      <template #footer>
        <el-button @click="referralVisible = false">取消</el-button>
        <el-button type="primary" :loading="referralSaving" @click="saveReferral">保存</el-button>
      </template>
    </el-dialog>

    <el-dialog v-model="kitVisible" title="岗位定制材料（简历 + 求职信）" width="820px">
      <div class="muted small chat-job">
        {{ kitJob?.job.title }} · {{ kitJob?.job.company }} ·
        {{ kitJob?.job.salaryText || '薪资未标' }}
      </div>

      <div v-loading="kitLoading">
        <template v-if="kit">
          <div class="muted small guide-time">
            生成于 {{ new Date(kit.createdAt).toLocaleString('zh-CN', { hour12: false }) }} ·
            已有记录不会重复花钱
          </div>

          <div class="advice-section">
            <div class="section-label">
              个人摘要
              <el-button text type="primary" size="small" @click="copyReply(kit.summaryMd)">复制</el-button>
            </div>
            <div class="kit-text">{{ kit.summaryMd }}</div>
          </div>

          <div class="advice-section">
            <div class="section-label">
              核心要点
              <el-button
                text
                type="primary"
                size="small"
                @click="copyReply(kit.bullets.join('\n'))"
              >
                复制
              </el-button>
            </div>
            <ul class="qa-outline">
              <li v-for="item in kit.bullets" :key="item">{{ item }}</li>
            </ul>
          </div>

          <div class="advice-section">
            <div class="section-label">
              求职信
              <el-button text type="primary" size="small" @click="copyReply(kit.coverLetter)">复制</el-button>
            </div>
            <div class="kit-text cover">{{ kit.coverLetter }}</div>
          </div>

          <el-divider />

          <div class="advice-section">
            <div class="section-label">
              AI 审稿（另起一个角色挑毛病）
              <el-button text type="primary" size="small" :loading="reviewLoading" @click="runReview">
                {{ review ? '重新审稿' : '开始审稿' }}
              </el-button>
            </div>

            <template v-if="review">
              <div class="muted small review-verdict">{{ review.verdict }}</div>
              <div v-for="(issue, index) in review.issues" :key="index" class="review-issue">
                <el-tag size="small" :type="severityType(issue.severity)" effect="plain">
                  {{ issue.severity === 'high' ? '严重' : issue.severity === 'medium' ? '中等' : '轻微' }}
                </el-tag>
                <b>{{ issue.where }}</b>
                <div class="small">{{ issue.problem }}</div>
                <div class="small fix">改法：{{ issue.fix }}</div>
              </div>

              <div v-if="review.revisedSummary" class="review-revised">
                <div class="section-label">
                  改写稿 · 摘要
                  <el-button text type="primary" size="small" @click="copyReply(review.revisedSummary)">
                    复制
                  </el-button>
                </div>
                <div class="kit-text">{{ review.revisedSummary }}</div>
              </div>

              <div v-if="review.revisedBullets.length > 0" class="review-revised">
                <div class="section-label">
                  改写稿 · 要点
                  <el-button
                    text
                    type="primary"
                    size="small"
                    @click="copyReply(review.revisedBullets.join('\n'))"
                  >
                    复制
                  </el-button>
                </div>
                <ul class="qa-outline">
                  <li v-for="item in review.revisedBullets" :key="item">{{ item }}</li>
                </ul>
              </div>
            </template>
            <div v-else class="muted small">还没有审稿记录，点「开始审稿」（一次模型调用）</div>
          </div>
        </template>

        <el-empty v-else description="还没有定制材料，点下面生成（一次模型调用）" :image-size="70" />
      </div>

      <template #footer>
        <el-button @click="kitVisible = false">关闭</el-button>
        <el-button v-if="kit" @click="openKitPrint">打印 / 另存 PDF</el-button>
        <el-button type="primary" :loading="kitLoading" @click="runKit">
          {{ kit ? '重新生成' : '生成材料' }}
        </el-button>
      </template>
    </el-dialog>

    <el-dialog v-model="guideVisible" title="面试宝典" width="820px">
      <div class="muted small chat-job">
        {{ guideJob?.job.title }} · {{ guideJob?.job.company }} ·
        {{ guideJob?.job.salaryText || '薪资未标' }}
      </div>

      <div v-loading="guideLoading">
        <template v-if="guide">
          <div class="muted small guide-time">
            生成于 {{ new Date(guide.createdAt).toLocaleString('zh-CN', { hour12: false }) }} ·
            已有记录不会重复花钱，只有点「重新生成」才会调用模型
          </div>

          <el-alert :title="guide.jobSummary" type="info" :closable="false" show-icon class="chat-job" />

          <div v-if="guide.selfIntro" class="advice-section">
            <div class="section-label">
              60 秒自我介绍
              <el-button text type="primary" size="small" @click="copyReply(guide.selfIntro)">复制</el-button>
            </div>
            <div class="kit-text">{{ guide.selfIntro }}</div>
          </div>

          <div v-if="guide.resumeTips.length > 0" class="advice-section">
            <div class="section-label">这份简历投该岗位，建议这样改</div>
            <ul class="qa-outline">
              <li v-for="item in guide.resumeTips" :key="item">{{ item }}</li>
            </ul>
          </div>

          <div class="advice-section">
            <div class="section-label">押题</div>
            <div v-for="(item, index) in guide.likelyQuestions" :key="item.question" class="qa">
              <div class="qa-question">{{ index + 1 }}. {{ item.question }}</div>
              <ul class="qa-outline">
                <li v-for="point in item.outline" :key="point">{{ point }}</li>
              </ul>
              <div v-if="item.resumeHook" class="qa-hook">可引用：{{ item.resumeHook }}</div>
            </div>
          </div>

          <div class="advice-section">
            <div class="section-label">技术深挖</div>
            <div v-for="item in guide.techQuestions" :key="item.question" class="qa">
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
                  <li v-for="item in guide.questionsToAsk" :key="item">{{ item }}</li>
                </ul>
              </div>
            </el-col>
            <el-col :span="12">
              <div class="advice-section">
                <div class="section-label">红旗提醒</div>
                <ul class="qa-outline warn">
                  <li v-for="item in guide.redFlags" :key="item">{{ item }}</li>
                </ul>
              </div>
            </el-col>
          </el-row>
        </template>

        <el-empty v-else description="这个岗位还没有宝典，点下面生成" :image-size="70" />
      </div>

      <template #footer>
        <el-button @click="guideVisible = false">关闭</el-button>
        <el-button type="primary" :loading="guideLoading" @click="runGuide">
          {{ guide ? '重新生成' : '生成宝典' }}
        </el-button>
      </template>
    </el-dialog>

    <el-dialog v-model="chatVisible" title="HR 聊天与话术" width="820px">
      <div class="muted small chat-job">
        {{ chatJob?.job.title }} · {{ chatJob?.job.company }} ·
        {{ chatJob?.job.salaryText || '薪资未标' }}
      </div>

      <div class="advice-section">
        <div class="section-label">
          开场招呼语（首次联系）
          <el-button text type="primary" size="small" :disabled="!greetingText" @click="copyReply(greetingText)">
            复制
          </el-button>
          <el-button text type="primary" size="small" :loading="greetingLoading" @click="genGreeting">
            {{ greetingText ? '重新生成' : '生成' }}
          </el-button>
        </div>
        <div class="kit-text">
          {{ greetingText || '（还没有招呼语；生成需要这个岗位有匹配记录）' }}
        </div>
      </div>

      <div class="chat-panel">
        <div class="chat-panel-head">
          <span>聊天记录（{{ chatMessages.length }} 条）</span>
          <el-button text type="primary" :loading="chatAnalyzing" @click="analyzeCurrentChat">
            AI 分析这段聊天
          </el-button>
        </div>

        <div class="chat-history">
          <div v-for="item in chatMessages" :key="item.id" class="chat-line">
            <el-tag size="small" :type="item.role === 'hr' ? 'success' : 'primary'" effect="plain">
              {{ item.role === 'hr' ? 'HR' : '我' }}
            </el-tag>
            <span class="chat-content">{{ item.content }}</span>
            <el-button link type="danger" size="small" @click="removeChat(item)">删除</el-button>
          </div>
          <div v-if="chatMessages.length === 0" class="muted small">
            还没有记录。把 HR 说的话粘到下面，先存成聊天记录，再让 AI 分析。
          </div>
        </div>

        <div class="chat-add">
          <el-select v-model="chatRole" style="width: 90px">
            <el-option label="HR" value="hr" />
            <el-option label="我" value="me" />
          </el-select>
          <el-input
            v-model="chatDraft"
            placeholder="粘贴一条消息，回车保存"
            @keyup.enter="addChat"
          />
          <el-button :loading="chatSaving" @click="addChat">添加</el-button>
        </div>
      </div>

      <el-card v-if="chatAnalysis" shadow="never" class="chat-analysis">
        <div class="analysis-line"><b>现在的情况：</b>{{ chatAnalysis.summary }}</div>
        <div v-if="chatAnalysis.signals.length > 0" class="analysis-line">
          <b>HR 信号：</b>
          <ul class="chat-tip-list">
            <li v-for="item in chatAnalysis.signals" :key="item">{{ item }}</li>
          </ul>
        </div>
        <div v-if="chatAnalysis.nextActions.length > 0" class="analysis-line">
          <b>下一步：</b>
          <ol class="chat-tip-list">
            <li v-for="item in chatAnalysis.nextActions" :key="item">{{ item }}</li>
          </ol>
        </div>
        <div v-if="chatAnalysis.suggestedReply" class="analysis-line">
          <b>建议回复：</b>{{ chatAnalysis.suggestedReply }}
          <el-button text type="primary" size="small" @click="copyReply(chatAnalysis.suggestedReply)">
            复制
          </el-button>
        </div>
      </el-card>

      <el-divider />

      <div class="section-label">生成回复建议（会带上上面的聊天记录）</div>
      <el-input
        v-model="chatMessage"
        type="textarea"
        :rows="4"
        placeholder="把 HR 最新一条消息粘进来，例如：『你好，看你的经历挺匹配的，期望薪资多少？方便什么时候面试？』"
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
    <el-drawer v-model="hubVisible" title="投递包" size="480px">
      <template v-if="hubRow">
        <div class="hub-job">
          <div class="hub-title">{{ hubRow.job.title }}</div>
          <div class="muted small">
            {{ hubRow.job.company }} · {{ hubRow.job.city }} ·
            {{ hubRow.job.salaryText || '薪资未标' }}
          </div>
          <el-tag v-if="isTarget(hubRow.job.company)" size="small" type="warning" effect="plain">
            目标公司
          </el-tag>
        </div>

        <el-form label-width="80px" label-position="left" class="hub-form">
          <el-form-item label="层级">
            <el-select
              :model-value="hubRow.tier"
              size="small"
              @change="(value: ApplicationTier) => hubChangeTier(value)"
            >
              <el-option
                v-for="meta in TIER_META"
                :key="meta.value"
                :label="meta.label"
                :value="meta.value"
              />
            </el-select>
          </el-form-item>
          <el-form-item label="状态">
            <el-select
              :model-value="hubRow.status"
              size="small"
              @change="(value: ApplicationStatus) => hubChangeStatus(value)"
            >
              <el-option
                v-for="meta in STATUS_META"
                :key="meta.value"
                :label="meta.label"
                :value="meta.value"
              />
            </el-select>
          </el-form-item>
          <el-form-item label="跟进日期">
            <el-date-picker
              :model-value="hubRow.followUpAt"
              type="date"
              value-format="YYYY-MM-DD"
              placeholder="选日期"
              @update:model-value="(value: string | null) => hubChangeFollowUp(value ?? '')"
            />
          </el-form-item>
        </el-form>

        <div class="prep">
          <div class="prep-head">
            <span class="prep-title">出发前确认</span>
            <el-tag
              size="small"
              :type="hubPrepDone === PREP_TOTAL ? 'success' : 'warning'"
              effect="plain"
            >
              {{ hubPrepDone }}/{{ PREP_TOTAL }}
            </el-tag>
          </div>
          <div class="muted small prep-tip">
            决定「去不去」的三项第一次聊就问；决定「去了值不值」的三项约面后再问。
          </div>
          <el-checkbox
            v-for="item in PREP_CHECKLIST_ITEMS"
            :key="item.key"
            class="prep-item"
            :model-value="hubRow.prepChecklist.includes(item.key)"
            :disabled="prepSaving"
            @change="togglePrep(item.key)"
          >
            <span class="prep-label">{{ item.label }}</span>
            <span class="prep-ask muted">{{ prepAsk(item) }}</span>
          </el-checkbox>
        </div>

        <div class="hub-actions">
          <el-button @click="openJobDetail(hubRow)">岗位详情</el-button>
          <el-button :disabled="!hubRow.job.url" @click="openBossChat(hubRow.job.url)">
            去 BOSS 沟通
          </el-button>
          <el-button @click="openChat(hubRow)">话术 / 聊天</el-button>
          <el-button @click="openKit(hubRow)">定制材料</el-button>
          <el-button @click="openGuide(hubRow)">面试宝典</el-button>
          <el-button @click="openAts(hubRow)">ATS 检测</el-button>
          <el-button @click="openReferral(hubRow)">内推记录</el-button>
        </div>

        <el-button
          type="danger"
          plain
          class="hub-delete"
          @click="remove(hubRow); hubVisible = false"
        >
          删除这条投递记录
        </el-button>
      </template>
    </el-drawer>

    <el-dialog v-model="detailVisible" title="岗位详情" width="720px">
      <div v-if="detailLoading" class="muted">加载中…</div>
      <template v-else-if="detailJob">
        <div class="hub-job">
          <div class="hub-title">{{ detailJob.title }}</div>
          <div class="muted small">
            {{ detailJob.company }} · {{ detailJob.city }} ·
            {{ detailJob.salaryText || '薪资未标' }} · {{ detailJob.experience || '经验未标' }} ·
            {{ detailJob.degree || '学历未标' }}
          </div>
        </div>
        <div v-if="!detailJob.url" class="muted small detail-hint">
          这个岗位还没有 BOSS 链接；到「岗位库」打开岗位详情，点「补链接」填上即可。
        </div>
        <div v-if="detailJob.skills.length > 0" class="detail-skills">
          <el-tag v-for="skill in detailJob.skills" :key="skill" size="small" effect="plain">
            {{ skill }}
          </el-tag>
        </div>
        <div class="detail-section">
          <div class="section-label">JD 原文</div>
          <pre class="jd-text">{{ detailJob.jdText || '（没有抓到 JD 正文）' }}</pre>
        </div>
      </template>
      <template #footer>
        <el-button @click="detailVisible = false">关闭</el-button>
        <el-button v-if="detailJob?.url" type="primary" @click="openBossChat(detailJob.url)">
          去 BOSS 沟通
        </el-button>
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

.chat-panel {
  border: 1px solid var(--el-border-color-lighter);
  border-radius: 6px;
  padding: 10px;
  margin-bottom: 12px;
}

.chat-panel-head {
  display: flex;
  justify-content: space-between;
  align-items: center;
  margin-bottom: 8px;
}

.chat-history {
  max-height: 200px;
  overflow-y: auto;
  display: flex;
  flex-direction: column;
  gap: 6px;
  margin-bottom: 8px;
}

.chat-line {
  display: flex;
  gap: 8px;
  align-items: flex-start;
  line-height: 1.5;
}

.chat-content {
  flex: 1;
  white-space: pre-wrap;
  word-break: break-word;
}

.chat-add {
  display: flex;
  gap: 8px;
  align-items: center;
}

.chat-analysis {
  margin-bottom: 4px;
}

.analysis-line {
  margin-bottom: 6px;
  line-height: 1.6;
}

.hub-job {
  margin-bottom: 14px;
}

.hub-title {
  font-size: 16px;
  font-weight: 600;
  margin-bottom: 4px;
}

.hub-form {
  margin-bottom: 6px;
}

.prep {
  margin: 10px 0 0;
  padding-top: 10px;
  border-top: 1px dashed var(--el-border-color-lighter);
}

.prep-head {
  display: flex;
  align-items: center;
  gap: 8px;
  margin-bottom: 4px;
}

.prep-title {
  font-weight: 600;
}

.prep-tip {
  margin-bottom: 8px;
  line-height: 1.5;
}

.prep-item {
  display: flex;
  align-items: flex-start;
  height: auto;
  margin: 0 0 6px;
  white-space: normal;
}

.prep-item :deep(.el-checkbox__label) {
  display: flex;
  flex-direction: column;
  line-height: 1.5;
  white-space: normal;
}

.prep-label {
  font-size: 13px;
  color: var(--el-text-color-primary);
}

.prep-ask {
  font-size: 12px;
}

.hub-actions {
  display: flex;
  flex-wrap: wrap;
  gap: 8px;
  padding: 10px 0;
  border-top: 1px solid var(--el-border-color-lighter);
  border-bottom: 1px solid var(--el-border-color-lighter);
}

.hub-delete {
  margin-top: 14px;
}

.detail-skills {
  display: flex;
  flex-wrap: wrap;
  gap: 6px;
  margin-bottom: 12px;
}

.detail-section {
  margin-top: 4px;
}

.detail-hint {
  margin-bottom: 10px;
}

.jd-text {
  white-space: pre-wrap;
  font-family: inherit;
  background: var(--el-fill-color-lighter);
  padding: 10px 12px;
  border-radius: 4px;
  max-height: 320px;
  overflow: auto;
  font-size: 12px;
  line-height: 1.6;
}

.guide-time {
  margin-bottom: 8px;
}

.advice-section {
  margin-top: 12px;
}

.section-label {
  margin-bottom: 6px;
  font-weight: 600;
}

.qa {
  margin-bottom: 10px;
}

.qa-question {
  font-weight: 500;
}

.qa-outline {
  margin: 4px 0 0;
  padding-left: 18px;
  line-height: 1.6;
}

.qa-outline.warn {
  color: var(--el-color-danger);
}

.qa-hook {
  margin-top: 2px;
  font-size: 12px;
  color: var(--el-color-primary);
}

.kit-text {
  line-height: 1.7;
  white-space: pre-wrap;
}

.kit-text.cover {
  padding: 10px;
  background: var(--el-fill-color-lighter);
  border-radius: 6px;
}

.ats-head {
  display: flex;
  align-items: center;
  gap: 16px;
  margin-bottom: 12px;
}

.ats-explain {
  margin-top: 6px;
}

.ats-check {
  display: flex;
  align-items: baseline;
  gap: 8px;
  padding: 3px 0;
}

.ats-check .ok {
  color: var(--el-color-success);
  font-weight: 700;
}

.ats-check .bad {
  color: var(--el-color-danger);
  font-weight: 700;
}

.keyword-tag {
  margin: 0 6px 6px 0;
}

.review-verdict {
  margin-bottom: 8px;
}

.review-issue {
  padding: 8px 0;
  border-bottom: 1px solid var(--el-border-color-lighter);
}

.review-issue .fix {
  color: var(--el-color-primary);
}

.review-revised {
  margin-top: 10px;
  padding: 8px;
  background: var(--el-fill-color-lighter);
  border-radius: 6px;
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
