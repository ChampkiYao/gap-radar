<script setup lang="ts">
/**
 * 采集页：开任务 → 看进度与日志 → 暂停/续爬。
 *
 * 第一次运行会弹出独立的 Chrome 窗口，需要你在里面扫码登录；
 * 登录态存在 data/pw-profile，之后不用再登。
 */
import { computed, nextTick, onMounted, onUnmounted, reactive, ref } from 'vue';
import { ElMessage } from 'element-plus';
import type { CrawlFilters, CrawlLog, CrawlTask } from '@gap/shared';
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
  fetchCrawlLogs,
  fetchCrawlTask,
  fetchCrawlTasks,
  pauseCrawlTask,
  resumeCrawlTask,
} from '@/api/crawl';

const CITIES = ['深圳', '广州', '上海', '北京', '杭州', '成都', '武汉', '南京', '西安', '苏州'];

const form = reactive({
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
const logBox = ref<HTMLElement | null>(null);
const activeFilters = ref<string[]>(['filters']);

let timer: number | null = null;
let lastLogId = 0;

const running = computed(() => task.value?.status === 'running');

onMounted(async () => {
  try {
    const list = await fetchCrawlTasks();
    const latest = list[0];
    if (latest) {
      task.value = latest;
      await loadLogs();
      if (latest.status === 'running') startPolling();
    }
  } catch {
    // 首次使用没有历史任务，忽略
  }
});

onUnmounted(stopPolling);

async function start(): Promise<void> {
  if (form.keyword.trim().length === 0) {
    ElMessage.warning('先填关键词');
    return;
  }

  starting.value = true;
  try {
    const created = await createCrawlTask({
      keyword: form.keyword.trim(),
      city: form.city,
      maxPages: form.maxPages,
      filters: form.filters,
    });
    task.value = created;
    logs.value = [];
    lastLogId = 0;
    startPolling();
    ElMessage.success('任务已启动：请看弹出的 Chrome 窗口，首次需要扫码登录');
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

    if (task.value.status !== 'running') stopPolling();
  } catch {
    stopPolling();
  }
}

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
    ElMessage.success('采集窗口已关闭');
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

    <el-row :gutter="16">
      <el-col :span="8">
        <el-card shadow="never">
          <template #header>新建采集任务</template>

          <el-form label-width="80px" label-position="left">
            <el-form-item label="关键词">
              <el-input v-model="form.keyword" placeholder="例如：前端 / Vue / 数据可视化" />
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
        <el-card v-if="task" shadow="never" class="task-card">
          <template #header>
            <div class="task-head">
              <span>
                {{ task.keyword }} · {{ task.city }} · 最多 {{ task.maxPages }} 页
              </span>
              <el-tag :type="statusType(task.status)" effect="plain">
                {{ statusText(task.status) }}
              </el-tag>
            </div>
            <div class="muted small filter-line">{{ filterSummary(task.filters) }}</div>
          </template>

          <el-progress
            :percentage="Math.round((task.pagesDone / task.maxPages) * 100)"
            :stroke-width="8"
            :status="task.status === 'done' ? 'success' : undefined"
          />

          <div class="stats">
            <span>页数 <b class="mono-num">{{ task.pagesDone }}/{{ task.maxPages }}</b></span>
            <span>抓取 <b class="mono-num">{{ task.fetched }}</b></span>
            <span>新增 <b class="mono-num">{{ task.inserted }}</b></span>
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
