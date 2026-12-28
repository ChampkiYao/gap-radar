<script setup lang="ts">
/**
 * 采集页：开任务 → 看进度与日志 → 暂停/续爬。
 *
 * 第一次运行会弹出独立的 Chrome 窗口，需要你在里面扫码登录；
 * 登录态存在 data/pw-profile，之后不用再登。
 */
import { computed, nextTick, onMounted, onUnmounted, reactive, ref } from 'vue';
import { ElMessage, ElMessageBox } from 'element-plus';
import type { CrawlFilters, CrawlLoginStatus, CrawlLog, CrawlMode, CrawlTask } from '@gap/shared';
import {
  BOSS_DEGREES,
  BOSS_EXPERIENCES,
  BOSS_INDUSTRIES,
  BOSS_JOB_TYPES,
  BOSS_SALARIES,
  BOSS_SCALES,
} from '@gap/shared';
import {
  closeCrawlBrowser,
  createCrawlTask,
  fetchCrawlExpects,
  fetchCrawlLogs,
  fetchCrawlSession,
  fetchCrawlTask,
  fetchCrawlTasks,
  logoutCrawlSession,
  openCrawlLogin,
  pauseCrawlTask,
  pollQrLogin,
  resumeCrawlTask,
  startQrLogin,
  verifyCrawlLogin,
} from '@/api/crawl';
import type { CrawlExpect, QrLoginStatus } from '@/api/crawl';

const CITIES = ['深圳', '广州', '上海', '北京', '杭州', '成都', '武汉', '南京', '西安', '苏州'];

const form = reactive({
  /** search=按关键词搜；recommend=抓 BOSS 推荐页（按求职期望推荐，不用关键词）。 */
  mode: 'search' as CrawlMode,
  /** 推荐模式选的求职期望 encryptExpectId；空 = 默认推荐。 */
  expectId: '',
  keyword: '前端',
  city: '深圳',
  maxPages: 5,
  filters: {
    jobType: '',
    salary: '',
    experience: '',
    degree: '',
    industry: '',
    scale: '',
  } as Required<CrawlFilters>,
});

const task = ref<CrawlTask | null>(null);
const logs = ref<CrawlLog[]>([]);
const starting = ref(false);

/** BOSS 账号里的求职期望列表（推荐模式的下拉）。 */
const expects = ref<CrawlExpect[]>([]);
const expectsLoading = ref(false);

async function loadExpects(): Promise<void> {
  if (expects.value.length > 0 || expectsLoading.value) return;
  expectsLoading.value = true;
  try {
    expects.value = await fetchCrawlExpects();
  } catch {
    // 浏览器没起/没登录时拿不到期望列表，不影响用默认推荐
  } finally {
    expectsLoading.value = false;
  }
}

function onModeChange(): void {
  if (form.mode === 'recommend') void loadExpects();
}
const logBox = ref<HTMLElement | null>(null);
const activeFilters = ref<string[]>(['filters']);

/** 登录状态。 */
const session = ref<CrawlLoginStatus | null>(null);
const sessionLoading = ref(false);
const openingLogin = ref(false);

/** 页面内扫码登录。 */
const qrVisible = ref(false);
const qrImage = ref('');
const qrStatus = ref<QrLoginStatus>('waiting');
const qrMessage = ref('');
const qrLoading = ref(false);
let qrTimer: number | null = null;

let timer: number | null = null;
let lastLogId = 0;

const running = computed(() => task.value?.status === 'running');

/** 扫码状态文案。 */
const qrStatusText = computed(() => {
  const map: Record<QrLoginStatus, string> = {
    waiting: '请用 BOSS App 扫码',
    scanned: '已扫码，请在手机上确认',
    confirmed: '登录成功',
    expired: '二维码已过期',
    failed: '登录失败',
  };
  return map[qrStatus.value];
});

/** 细粒度进度：整页完成 + 当前页内条数，避免一页跑两分钟进度条不动。 */
const crawlPercent = computed(() => {  const current = task.value;
  if (!current) return 0;

  const fraction =
    current.currentTotal > 0 ? current.currentIndex / current.currentTotal : 0;
  const percent = ((current.pagesDone + fraction) / current.maxPages) * 100;
  return Math.min(100, Math.round(percent));
});

/** 全库采集汇总：不按任务、不按批次。 */
const history = ref<Awaited<ReturnType<typeof fetchCrawlTasks>>>([]);
const summary = computed(() => {
  const fetched = history.value.reduce((sum, item) => sum + item.fetched, 0);
  const inserted = history.value.reduce((sum, item) => sum + item.inserted, 0);
  const updated = history.value.reduce((sum, item) => sum + item.updated, 0);
  const running = history.value.filter((item) => item.status === 'running').length;
  return { count: history.value.length, fetched, inserted, updated, running };
});

onMounted(async () => {
  await loadSession();

  try {
    const list = await fetchCrawlTasks();
    history.value = list;
    const latest = list[0];
    if (latest) {
      task.value = latest;
      await loadLogs();
      // idle 也要轮询：后端启动浏览器需要几秒，不能第一眼就放弃
      if (latest.status === 'running' || latest.status === 'idle') startPolling();
    }
  } catch {
    // 首次使用没有历史任务，忽略
  }
});

/** 刷新登录状态。 */
async function loadSession(): Promise<void> {
  sessionLoading.value = true;
  try {
    session.value = await fetchCrawlSession();
  } catch {
    session.value = null;
  } finally {
    sessionLoading.value = false;
  }
}

/** 打开登录窗口（后端会导航到登录页，并返回最终地址）。 */
async function openLogin(): Promise<void> {
  openingLogin.value = true;
  try {
    session.value = await openCrawlLogin();
    ElMessage.success(
      session.value.loggedIn ? '已检测到登录态' : '窗口已打开，请在里面扫码或短信登录',
    );
  } catch (error) {
    ElMessage.error(error instanceof Error ? error.message : '打开失败');
  } finally {
    openingLogin.value = false;
  }
}

/** 扫码后点这里确认。 */
async function confirmLogin(): Promise<void> {
  sessionLoading.value = true;
  try {
    session.value = await verifyCrawlLogin();
    if (session.value.loggedIn) {
      ElMessage.success('已登录，可以开始采集');
    } else {
      ElMessage.warning('还没检测到登录态：请先在窗口里完成扫码');
    }
  } catch (error) {
    ElMessage.error(error instanceof Error ? error.message : '检测失败');
  } finally {
    sessionLoading.value = false;
  }
}

/** 打开页面内扫码登录。 */
async function openQrLogin(): Promise<void> {
  qrVisible.value = true;
  qrLoading.value = true;
  qrStatus.value = 'waiting';
  qrMessage.value = '';

  try {
    const start = await startQrLogin();
    qrImage.value = start.imageDataUrl;
    startQrPolling();
  } catch (error) {
    ElMessage.error(error instanceof Error ? error.message : '生成二维码失败');
    qrVisible.value = false;
  } finally {
    qrLoading.value = false;
  }
}

function startQrPolling(): void {
  stopQrPolling();
  qrTimer = window.setInterval(() => {
    void pollQr();
  }, 2000);
  void pollQr();
}

function stopQrPolling(): void {
  if (qrTimer !== null) {
    window.clearInterval(qrTimer);
    qrTimer = null;
  }
}

async function pollQr(): Promise<void> {
  try {
    const result = await pollQrLogin();
    qrStatus.value = result.status;
    qrMessage.value = result.message ?? '';

    if (result.status === 'confirmed') {
      stopQrPolling();
      await loadSession();
      ElMessage.success('扫码登录成功');
      qrVisible.value = false;
    }

    if (result.status === 'expired' || result.status === 'failed') {
      stopQrPolling();
    }
  } catch {
    stopQrPolling();
  }
}

/** 退出登录：关窗口 + 清 profile。 */
async function logout(): Promise<void> {
  try {
    await ElMessageBox.confirm(
      '会关闭采集窗口并清空本地登录态，下次采集需要重新扫码。',
      '退出登录',
      { type: 'warning', confirmButtonText: '退出', cancelButtonText: '取消' },
    );
  } catch {
    return;
  }

  try {
    await logoutCrawlSession();
    await loadSession();
    ElMessage.success('已退出登录');
  } catch (error) {
    ElMessage.error(error instanceof Error ? error.message : '退出失败');
  }
}

onUnmounted(() => {
  stopPolling();
  stopQrPolling();
});

async function start(): Promise<void> {
  if (form.mode === 'search' && form.keyword.trim().length === 0) {
    ElMessage.warning('先填关键词');
    return;
  }

  starting.value = true;
  try {
    const expect = expects.value.find((item) => item.id === form.expectId);
    const created = await createCrawlTask({
      mode: form.mode,
      expectId: form.mode === 'recommend' ? form.expectId : '',
      expectName: form.mode === 'recommend' ? (expect?.name ?? '') : '',
      keyword: form.mode === 'search' ? form.keyword.trim() : '',
      city: form.city,
      maxPages: form.maxPages,
      filters: form.filters,
    });
    task.value = created;
    logs.value = [];
    lastLogId = 0;
    startPolling();
    ElMessage.success('任务已启动：后台会拉起浏览器，进度会自动刷新');
  } catch (error) {
    ElMessage.error(error instanceof Error ? error.message : '启动失败');
  } finally {
    starting.value = false;
  }
}

async function pause(): Promise<void> {
  if (!task.value) return;
  try {
    task.value = await pauseCrawlTask(task.value.id);
    stopPolling();
    await loadLogs();
  } catch (error) {
    ElMessage.error(error instanceof Error ? error.message : '暂停失败');
  }
}

async function resume(): Promise<void> {
  if (!task.value) return;
  try {
    task.value = await resumeCrawlTask(task.value.id);
    startPolling();
  } catch (error) {
    ElMessage.error(error instanceof Error ? error.message : '续爬失败');
  }
}

function startPolling(): void {
  stopPolling();
  timer = window.setInterval(() => {
    void poll();
  }, 1500);
  void poll();
}

function stopPolling(): void {
  if (timer !== null) {
    window.clearInterval(timer);
    timer = null;
  }
}

async function poll(): Promise<void> {
  if (!task.value) return;
  try {
    task.value = await fetchCrawlTask(task.value.id);
    await loadLogs();

    const status = task.value.status;
    if (status === 'running') {
      idleTicks = 0;
      return;
    }

    // 刚创建时后端还在启动浏览器，状态会短暂是 idle：
    // 不能立刻停止轮询，否则页面会永远停在 0%。
    if (status === 'idle') {
      idleTicks += 1;
      if (idleTicks > 30) {
        stopPolling();
        ElMessage.warning('任务一直没启动：看日志，或点「关闭采集窗口」清理后重试');
      }
      return;
    }

    stopPolling();
  } catch {
    stopPolling();
  }
}

let idleTicks = 0;

async function loadLogs(): Promise<void> {
  if (!task.value) return;
  const { items } = await fetchCrawlLogs(task.value.id, lastLogId);
  if (items.length === 0) return;

  logs.value.push(...items);
  lastLogId = items[items.length - 1]?.id ?? lastLogId;

  await nextTick();
  logBox.value?.scrollTo({ top: logBox.value.scrollHeight });
}

function statusType(status: CrawlTask['status']): 'success' | 'warning' | 'danger' | 'info' | 'primary' {
  if (status === 'done') return 'success';
  if (status === 'running') return 'primary';
  if (status === 'blocked' || status === 'failed') return 'danger';
  if (status === 'paused' || status === 'waiting_login') return 'warning';
  return 'info';
}

function statusText(status: CrawlTask['status']): string {
  const map: Record<CrawlTask['status'], string> = {
    idle: '待开始',
    waiting_login: '等待登录',
    running: '采集中',
    paused: '已暂停',
    done: '已完成',
    failed: '失败',
    blocked: '已中断（需人工）',
  };
  return map[status];
}

/** 关掉采集窗口（任务记录保留）。 */
async function closeBrowser(): Promise<void> {
  try {
    await closeCrawlBrowser();
    stopPolling();
    ElMessage.success('采集窗口已关闭，正在跑的任务已暂停');
    await loadSession();
    if (task.value) task.value = await fetchCrawlTask(task.value.id);
  } catch (error) {
    ElMessage.error(error instanceof Error ? error.message : '关闭失败');
  }
}

function time(iso: string): string {
  return new Date(iso).toLocaleTimeString('zh-CN', { hour12: false });
}

/** 条件摘要：把编码翻成中文给任务卡用。 */
function filterSummary(filters: CrawlFilters): string {
  const parts: string[] = [];
  const add = (
    label: string,
    value: string | undefined,
    table: ReadonlyArray<{ value: string; label: string }>,
  ): void => {
    if (!value) return;
    parts.push(`${label}${table.find((item) => item.value === value)?.label ?? value}`);
  };

  add('求职 ', filters.jobType, BOSS_JOB_TYPES);
  add('薪资 ', filters.salary, BOSS_SALARIES);
  add('经验 ', filters.experience, BOSS_EXPERIENCES);
  add('学历 ', filters.degree, BOSS_DEGREES);
  add('行业 ', filters.industry, BOSS_INDUSTRIES);
  add('规模 ', filters.scale, BOSS_SCALES);

  return parts.length > 0 ? parts.join(' · ') : '条件不限';
}
</script>

<template>
  <section class="page">
    <header class="page-head">
      <h1 class="page-title">采集</h1>
      <el-tag type="info" effect="plain">只读 · 限速 · 可暂停</el-tag>
    </header>

    <el-card shadow="never" class="session-card">
      <template #header>
        <div class="task-head">
          <span>BOSS 登录</span>
          <div class="session-tags">
            <el-tag v-if="session" type="info" effect="plain">
              {{ session.browser === 'edge' ? 'Edge' : 'Chrome' }}
            </el-tag>
            <el-tag :type="session?.loggedIn ? 'success' : 'info'" effect="plain">
              {{ session?.loggedIn ? '已登录' : '未登录' }}
            </el-tag>
            <el-tag v-if="session?.browserOpen" type="warning" effect="plain">窗口已开</el-tag>
          </div>
        </div>
      </template>

      <div class="session-row">
        <span class="muted small">
          采集器使用独立浏览器窗口（{{ session?.browser === 'edge' ? 'Edge' : 'Chrome' }}，裸 CDP），
          登录态存在 data/pw-profile-edge。扫码后点「我已完成登录」。
        </span>
        <div class="session-actions">
          <el-button type="primary" @click="openQrLogin">扫码登录</el-button>
          <el-button :loading="openingLogin" @click="openLogin">打开登录窗口</el-button>
          <el-button :loading="sessionLoading" @click="confirmLogin">我已完成登录</el-button>
          <el-button :loading="sessionLoading" @click="loadSession">刷新状态</el-button>
          <el-button v-if="session?.browserOpen || session?.loggedIn" @click="logout">退出登录</el-button>
        </div>
      </div>

      <el-alert
        type="warning"
        :closable="false"
        show-icon
        class="session-tip"
        title="BOSS 同一账号只能保持一个登录：这里登录会把日常浏览器顶掉，反之亦然。建议采集前扫码，采集跑完再切回日常浏览器。"
      />

      <div v-if="session?.finalUrl" class="muted small session-url">
        当前窗口地址：{{ session.finalUrl }}
      </div>
    </el-card>

    <el-dialog v-model="qrVisible" title="扫码登录 BOSS" width="360px" @closed="stopQrPolling">
      <div v-loading="qrLoading" class="qr-box">
        <img v-if="qrImage" :src="qrImage" alt="BOSS 登录二维码" class="qr-img" />        <div class="qr-status">{{ qrStatusText }}</div>
        <div v-if="qrMessage" class="muted small">{{ qrMessage }}</div>
        <el-button
          v-if="qrStatus === 'expired' || qrStatus === 'failed'"
          type="primary"
          @click="openQrLogin"
        >
          刷新二维码
        </el-button>
        <div class="muted small">用手机 BOSS App 扫码并在手机上确认即可</div>
      </div>
    </el-dialog>

    <el-row :gutter="16">
      <el-col :span="8">
        <el-card shadow="never">
          <template #header>新建采集任务</template>

          <el-form label-width="80px" label-position="left">
            <el-form-item label="采集方式">
              <el-radio-group v-model="form.mode" @change="onModeChange">
                <el-radio-button value="search">关键词搜索</el-radio-button>
                <el-radio-button value="recommend">推荐页</el-radio-button>
              </el-radio-group>
            </el-form-item>
            <el-form-item v-if="form.mode === 'search'" label="关键词">
              <el-input v-model="form.keyword" placeholder="例如：前端 / Vue / 数据可视化" />
            </el-form-item>
            <el-form-item v-else label="求职期望">
              <el-select v-model="form.expectId" class="w-full" :loading="expectsLoading" clearable>
                <el-option label="默认推荐（不限期望）" value="" />
                <el-option
                  v-for="item in expects"
                  :key="item.id"
                  :label="item.name"
                  :value="item.id"
                />
              </el-select>
              <span class="hint">
                选你在 BOSS 里的某条求职期望（如「前端开发工程师 · 深圳」）就是那一页的推荐
              </span>
            </el-form-item>
            <el-form-item label="城市">
              <el-select v-model="form.city" class="w-full">
                <el-option v-for="city in CITIES" :key="city" :label="city" :value="city" />
              </el-select>
            </el-form-item>
            <el-form-item label="页数">
              <el-input-number v-model="form.maxPages" :min="1" :max="10" />
              <span class="hint">单任务最多 10 页</span>
            </el-form-item>

            <el-collapse v-model="activeFilters" class="filters-collapse">
              <el-collapse-item title="采集条件（可选，默认不限）" name="filters">
                <div class="filter-grid">
                  <el-select v-model="form.filters.jobType" placeholder="求职类型" clearable>
                    <el-option
                      v-for="item in BOSS_JOB_TYPES"
                      :key="item.value"
                      :label="item.label"
                      :value="item.value"
                    />
                  </el-select>
                  <el-select v-model="form.filters.salary" placeholder="薪资" clearable>
                    <el-option
                      v-for="item in BOSS_SALARIES"
                      :key="item.value"
                      :label="item.label"
                      :value="item.value"
                    />
                  </el-select>
                  <el-select v-model="form.filters.experience" placeholder="经验" clearable>
                    <el-option
                      v-for="item in BOSS_EXPERIENCES"
                      :key="item.value"
                      :label="item.label"
                      :value="item.value"
                    />
                  </el-select>
                  <el-select v-model="form.filters.degree" placeholder="学历" clearable>
                    <el-option
                      v-for="item in BOSS_DEGREES"
                      :key="item.value"
                      :label="item.label"
                      :value="item.value"
                    />
                  </el-select>
                  <el-select v-model="form.filters.industry" placeholder="行业" clearable>
                    <el-option
                      v-for="item in BOSS_INDUSTRIES"
                      :key="item.value"
                      :label="item.label"
                      :value="item.value"
                    />
                  </el-select>
                  <el-select v-model="form.filters.scale" placeholder="公司规模" clearable>
                    <el-option
                      v-for="item in BOSS_SCALES"
                      :key="item.value"
                      :label="item.label"
                      :value="item.value"
                    />
                  </el-select>
                </div>
              </el-collapse-item>
            </el-collapse>

            <el-form-item>
              <el-button type="primary" :loading="starting" :disabled="running" @click="start">
                开始采集
              </el-button>
            </el-form-item>
          </el-form>

          <el-alert type="warning" :closable="false" show-icon>
            第一次运行会弹出 Chrome 窗口，请在里面扫码/短信登录一次；登录态保存在本地
            <code>data/pw-profile</code>。遇到验证码会立即停止，不会绕过。
          </el-alert>
        </el-card>
      </el-col>

      <el-col :span="16">
        <el-card shadow="never" class="summary-card">
      <div class="summary-row">
        <span>累计任务 <b class="mono-num">{{ summary.count }}</b></span>
        <span>累计抓取 <b class="mono-num">{{ summary.fetched }}</b></span>
        <span>累计新增 <b class="mono-num">{{ summary.inserted }}</b></span>
        <span>累计更新 <b class="mono-num">{{ summary.updated }}</b></span>
        <span>正在跑 <b class="mono-num">{{ summary.running }}</b></span>
        <span class="muted small">这是所有任务的合计，不按批次</span>
      </div>
    </el-card>

    <el-card v-if="task" shadow="never" class="task-card">
      <el-alert
        v-if="task.status === 'idle'"
        type="warning"
        :closable="false"
        show-icon
        class="idle-alert"
        title="任务还没真正启动（浏览器可能没起来）"
      >
        <el-button size="small" type="primary" @click="resume">点这里重试</el-button>
        <span class="muted small">如果一直这样，先「关闭采集窗口」清理，再重试</span>
      </el-alert>
          <template #header>
            <div class="task-head">
              <span>
                {{
                  task.mode === 'recommend'
                    ? task.expectName
                      ? `推荐页 · ${task.expectName}`
                      : '推荐页'
                    : task.keyword
                }}
                · {{ task.city }} · 最多 {{ task.maxPages }} 页
              </span>
              <el-tag :type="statusType(task.status)" effect="plain">
                {{ statusText(task.status) }}
              </el-tag>
            </div>
            <div class="muted small filter-line">{{ filterSummary(task.filters) }}</div>
          </template>

          <el-progress
            :percentage="crawlPercent"
            :stroke-width="8"
            :status="task.status === 'done' ? 'success' : undefined"
          />

          <div class="stats">
            <span>页数 <b class="mono-num">{{ task.pagesDone }}/{{ task.maxPages }}</b></span>
            <span v-if="task.currentTotal > 0">
              第 {{ task.currentPage }} 页 <b class="mono-num">{{ task.currentIndex }}/{{ task.currentTotal }}</b>
            </span>
            <span>抓取 <b class="mono-num">{{ task.fetched }}</b></span>
            <span>新增 <b class="mono-num">{{ task.inserted }}</b></span>
            <span>更新 <b class="mono-num">{{ task.updated }}</b></span>
            <span>失败 <b class="mono-num">{{ task.failed }}</b></span>
            <span class="muted small">{{ task.id }}</span>
          </div>

          <el-alert
            v-if="task.status === 'waiting_login'"
            title="请在弹出的 Chrome 窗口里扫码/短信登录，登录成功后会自动开始抓取（最长等 5 分钟）"
            type="warning"
            show-icon
            :closable="false"
            class="risk"
          />

          <el-alert
            v-if="task.status === 'blocked' || task.status === 'failed'"
            :title="task.lastError || '任务中断'"
            type="error"
            show-icon
            :closable="false"
            class="risk"
          />

          <div class="actions">
            <el-button v-if="task.status === 'running'" @click="pause">暂停</el-button>
            <el-button v-if="task.status === 'blocked'" type="primary" @click="openQrLogin">
              扫码登录
            </el-button>
            <el-button
              v-if="task.status === 'paused' || task.status === 'blocked' || task.status === 'waiting_login'"
              type="primary"
              @click="resume"
            >
              续爬
            </el-button>
            <el-button @click="closeBrowser">关闭采集窗口</el-button>
            <span class="muted small">
              每页间隔 2-4 秒、每条详情 0.8-1.5 秒；遇到验证码会停止
            </span>
          </div>
        </el-card>

        <el-card shadow="never" class="log-card">
          <template #header>
            <div class="task-head">
              <span>采集日志</span>
              <span class="muted small">{{ logs.length }} 条</span>
            </div>
          </template>

          <div ref="logBox" class="logs">
            <div v-if="logs.length === 0" class="muted">还没有日志。点左边「开始采集」。</div>
            <div v-for="log in logs" :key="log.id" class="log-line" :class="log.level">
              <span class="log-time">{{ time(log.at) }}</span>
              <span class="log-level">{{ log.level }}</span>
              <span class="log-msg">{{ log.message }}</span>
            </div>
          </div>
        </el-card>
      </el-col>
    </el-row>
  </section>
</template>

<style scoped>
.w-full {
  width: 100%;
}

.hint {
  margin-left: 8px;
  font-size: 12px;
  color: var(--el-text-color-secondary);
}

.filters-collapse {
  margin-bottom: 12px;
  border-top: none;
}

.filter-grid {
  display: grid;
  grid-template-columns: repeat(2, minmax(0, 1fr));
  gap: 8px;
}

.filter-line {
  margin-top: 4px;
}

.task-card {
  margin-bottom: 12px;
}

.session-card {
  margin-bottom: 12px;
}

.summary-card {
  margin-bottom: 12px;
}

.idle-alert {
  margin-bottom: 12px;
}

.summary-row {
  display: flex;
  gap: 20px;
  flex-wrap: wrap;
  align-items: baseline;
  font-size: 14px;
}

.session-tags {
  display: flex;
  gap: 6px;
}

.session-row {
  display: flex;
  align-items: center;
  gap: 12px;
  flex-wrap: wrap;
}

.session-actions {
  margin-left: auto;
  display: flex;
  gap: 8px;
}

.session-url {
  margin-top: 8px;
  word-break: break-all;
}

.session-tip {
  margin-top: 10px;
}

.qr-box {
  display: flex;
  flex-direction: column;
  align-items: center;
  gap: 10px;
  min-height: 280px;
}

.qr-img {
  width: 240px;
  height: 240px;
  border: 1px solid var(--el-border-color-lighter);
  border-radius: 8px;
}

.qr-status {
  font-size: 14px;
  font-weight: 500;
}

.task-head {
  display: flex;
  justify-content: space-between;
  align-items: baseline;
}

.stats {
  display: flex;
  gap: 16px;
  margin-top: 10px;
  font-size: 13px;
  color: var(--el-text-color-secondary);
  align-items: baseline;
}

.risk {
  margin-top: 10px;
}

.actions {
  display: flex;
  align-items: center;
  gap: 10px;
  margin-top: 12px;
}

.logs {
  max-height: 380px;
  overflow: auto;
  font-family: 'JetBrains Mono', Consolas, monospace;
  font-size: 12px;
  line-height: 1.9;
}

.log-line {
  display: flex;
  gap: 8px;
  border-bottom: 1px dashed var(--el-border-color-lighter);
  padding: 2px 0;
}

.log-time {
  color: var(--el-text-color-secondary);
  white-space: nowrap;
}

.log-level {
  width: 44px;
  text-transform: uppercase;
  color: var(--el-color-info);
}

.log-line.warn .log-level {
  color: var(--el-color-warning);
}

.log-line.error .log-level {
  color: var(--el-color-danger);
}

.log-msg {
  flex: 1;
  word-break: break-word;
}

.muted {
  color: var(--el-text-color-secondary);
}

.small {
  font-size: 12px;
}

.log-card :deep(.el-card__body) {
  padding-top: 8px;
}
</style>
