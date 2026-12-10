<script setup lang="ts">
/**
 * 设置页：LLM 配置（可页面内改）+ 连通性测试。
 *
 * key 只写不读：保存后输入框清空，页面上只显示「已配置 / 来自 .env」。
 */
import { computed, onMounted, ref } from 'vue';
import { ElMessage } from 'element-plus';
import type {
  BlacklistRule,
  DailySettings,
  LlmModelInfo,
  LlmSettingsPublic,
  NightlySettings,
  ProfileSettings,
} from '@gap/shared';
import {
  fetchDailySettings,
  fetchGreetingPrompt,
  fetchLlmModels,
  fetchLlmSettings,
  fetchNightlySettings,
  fetchProfileSettings,
  runDaily as triggerDaily,
  runNightly as triggerNightly,
  saveDailySettings,
  saveGreetingPrompt,
  saveLlmSettings,
  saveNightlySettings,
  saveProfileSettings,
  testLlm,
} from '@/api/settings';
import type { LlmTestResult } from '@/api/settings';
import {
  addBlacklistRule,
  deleteBlacklistRule,
  fetchBlacklist,
  toggleBlacklistRule,
} from '@/api/blacklist';

const form = ref({
  baseUrl: '',
  model: '',
  temperature: 0.2,
  greetingTemperature: 0.6,
  reasoningEffort: '' as '' | 'low' | 'medium' | 'high' | 'max',
  apiKey: '',
});

/** 服务商真实模型列表；拉不到就退回内置名。 */
const models = ref<LlmModelInfo[]>([]);
const MODEL_PRESETS = ['deepseek-flash', 'deepseek-v4-pro'];

const modelOptions = computed(() => {
  if (models.value.length > 0) {
    return models.value.map((model) => ({
      value: model.id,
      label: model.name && model.name !== model.id ? `${model.name}（${model.id}）` : model.id,
    }));
  }
  return MODEL_PRESETS.map((id) => ({ value: id, label: id }));
});

/** 当前模型支持的推理强度；不限制时给默认三档。 */
const effortLevels = computed(() => {
  const hit = models.value.find((model) => model.id === form.value.model);
  return hit && hit.effortLevels.length > 0 ? hit.effortLevels : ['low', 'medium', 'high'];
});

const EFFORT_LABELS: Record<string, string> = {
  low: '低',
  medium: '中',
  high: '高',
  max: '最高',
};

function effortLabel(level: string): string {
  return EFFORT_LABELS[level] ?? level;
}

const current = ref<LlmSettingsPublic | null>(null);
const loading = ref(false);
const saving = ref(false);
const testing = ref(false);
const testResult = ref<LlmTestResult | null>(null);

/** 求职方向：贯穿缺口/整理/薪资/简历改写。 */
const profile = ref<ProfileSettings>({ targetDirections: '' });
const profileSaving = ref(false);

async function loadProfile(): Promise<void> {
  try {
    profile.value = await fetchProfileSettings();
  } catch {
    // 读取失败保持空
  }
}

async function saveProfile(): Promise<void> {
  profileSaving.value = true;
  try {
    profile.value = await saveProfileSettings(profile.value.targetDirections);
    ElMessage.success('已保存，缺口/整理/薪资会默认按这个方向过滤');
  } catch (error) {
    ElMessage.error(error instanceof Error ? error.message : '保存失败');
  } finally {
    profileSaving.value = false;
  }
}

/** 夜间省钱任务（默认关闭）。 */
const nightly = ref<NightlySettings>({
  enabled: false,
  time: '00:40',
  catchUpUntil: '08:30',
  matchUnmatched: true,
  gapReports: true,
  interviewGuides: true,
  maxGuides: 5,
  lastRunAt: '',
  lastResult: '',
});
const nightlySaving = ref(false);
const nightlyRunning = ref(false);

async function loadNightly(): Promise<void> {
  try {
    nightly.value = await fetchNightlySettings();
  } catch {
    // 读取失败保持默认关闭
  }
}

async function saveNightly(): Promise<void> {
  nightlySaving.value = true;
  try {
    nightly.value = await saveNightlySettings(nightly.value);
    ElMessage.success('已保存，今晚低谷时段生效');
  } catch (error) {
    ElMessage.error(error instanceof Error ? error.message : '保存失败');
  } finally {
    nightlySaving.value = false;
  }
}

async function runNightlyNow(): Promise<void> {
  nightlyRunning.value = true;
  try {
    const result = await triggerNightly();
    ElMessage.success(result.message);
    await loadNightly();
  } catch (error) {
    ElMessage.error(error instanceof Error ? error.message : '运行失败');
  } finally {
    nightlyRunning.value = false;
  }
}

/** 浏览器书签脚本。 */
const IMPORT_BOOKMARKLET = `javascript:(()=>{const g=s=>{const e=document.querySelector(s);return e&&e.innerText?e.innerText:''};const f=arr=>{for(const s of arr){const v=g(s);if(v)return v}return ''};const t=(g('h1')||document.title||'').replace(/\\s+/g,' ').trim();const c=f(['.sider-company .company-name','.company-info .company-name','.company-info .name','.job-company','.company-name','a[href*="/gongsi/"]']).replace(/\\s+/g,' ').trim();const s=f(['.salary','.job-salary','.info-primary .salary','.job-primary .salary']).replace(/\\s+/g,' ').trim();const jd=g('.job-sec-text')||g('.job-detail-section')||g('.detail-content')||document.body.innerText;const txt='【标题】'+t+'\\n【公司】'+c+'\\n【薪资】'+s+'\\n【JD】\\n'+jd.slice(0,12000);window.open('http://127.0.0.1:8788/import?text='+encodeURIComponent(txt),'_blank')})()`;

const COPY_BOOKMARKLET = `javascript:(async()=>{try{await navigator.clipboard.writeText(document.body.innerText);alert('已复制整页文字，去 Gap Radar 粘贴')}catch(e){prompt('复制失败，手动复制：',document.body.innerText)}})()`;

async function copyBookmarklet(text: string): Promise<void> {
  try {
    await navigator.clipboard.writeText(text);
    ElMessage.success('已复制脚本');
  } catch {
    ElMessage.warning('复制失败，请手动选中');
  }
}

/** 招呼语偏好。 */
const greeting = ref('');
const savingGreeting = ref(false);

/** 每日自动采集（默认关闭）。 */
const daily = ref<DailySettings>({
  enabled: false,
  time: '09:00',
  keyword: '前端',
  city: '深圳',
  maxPages: 2,
  match: true,
  lastRunAt: '',
  lastResult: '',
});
const dailySaving = ref(false);
const dailyRunning = ref(false);

async function loadDaily(): Promise<void> {
  try {
    daily.value = await fetchDailySettings();
  } catch {
    // 读取失败用默认值（保持关闭）
  }
}

async function saveDaily(): Promise<void> {
  dailySaving.value = true;
  try {
    daily.value = await saveDailySettings(daily.value);
    ElMessage.success('已保存，下一分钟起按设置生效');
  } catch (error) {
    ElMessage.error(error instanceof Error ? error.message : '保存失败');
  } finally {
    dailySaving.value = false;
  }
}

async function runDailyNow(): Promise<void> {
  dailyRunning.value = true;
  try {
    const result = await triggerDaily();
    ElMessage.success(result.message);
    await loadDaily();
  } catch (error) {
    ElMessage.error(error instanceof Error ? error.message : '运行失败');
  } finally {
    dailyRunning.value = false;
  }
}

/** 黑名单。 */
const rules = ref<BlacklistRule[]>([]);
const newRule = ref<{ type: 'company' | 'keyword'; value: string }>({ type: 'company', value: '' });

onMounted(async () => {
  await load();
  await Promise.all([loadGreeting(), loadRules(), loadDaily(), loadProfile(), loadNightly()]);
});

async function loadGreeting(): Promise<void> {
  try {
    greeting.value = (await fetchGreetingPrompt()).prompt;
  } catch {
    greeting.value = '';
  }
}

async function saveGreeting(): Promise<void> {
  savingGreeting.value = true;
  try {
    const saved = await saveGreetingPrompt(greeting.value);
    greeting.value = saved.prompt;
    ElMessage.success('已保存，下一轮匹配生效');
  } catch (error) {
    ElMessage.error(error instanceof Error ? error.message : '保存失败');
  } finally {
    savingGreeting.value = false;
  }
}

async function loadRules(): Promise<void> {
  try {
    rules.value = await fetchBlacklist();
  } catch {
    rules.value = [];
  }
}

async function addRule(): Promise<void> {
  if (newRule.value.value.trim().length === 0) {
    ElMessage.warning('填规则内容');
    return;
  }
  try {
    await addBlacklistRule(newRule.value.type, newRule.value.value.trim());
    newRule.value.value = '';
    await loadRules();
    ElMessage.success('已加入黑名单，岗位列表会立即生效');
  } catch (error) {
    ElMessage.error(error instanceof Error ? error.message : '添加失败');
  }
}

async function toggleRule(id: number): Promise<void> {
  try {
    await toggleBlacklistRule(id);
    await loadRules();
  } catch (error) {
    ElMessage.error(error instanceof Error ? error.message : '操作失败');
  }
}

async function removeRule(id: number): Promise<void> {
  try {
    await deleteBlacklistRule(id);
    await loadRules();
  } catch (error) {
    ElMessage.error(error instanceof Error ? error.message : '删除失败');
  }
}

async function load(): Promise<void> {
  loading.value = true;
  try {
    const settings = await fetchLlmSettings();
    current.value = settings;
    form.value.baseUrl = settings.baseUrl;
    form.value.model = settings.model;
    form.value.temperature = settings.temperature;
    form.value.greetingTemperature = settings.greetingTemperature;
    form.value.reasoningEffort = settings.reasoningEffort;

    try {
      models.value = await fetchLlmModels();
    } catch {
      models.value = [];
    }
  } catch (error) {
    ElMessage.error(error instanceof Error ? error.message : '读取配置失败');
  } finally {
    loading.value = false;
  }
}

async function save(): Promise<void> {
  saving.value = true;
  try {
    const patch: Parameters<typeof saveLlmSettings>[0] = {
      baseUrl: form.value.baseUrl,
      model: form.value.model,
      temperature: form.value.temperature,
      greetingTemperature: form.value.greetingTemperature,
      reasoningEffort: form.value.reasoningEffort,
    };
    if (form.value.apiKey.trim().length > 0) patch.apiKey = form.value.apiKey.trim();

    current.value = await saveLlmSettings(patch);
    form.value.apiKey = '';
    ElMessage.success('已保存，下一次匹配立即生效');
  } catch (error) {
    ElMessage.error(error instanceof Error ? error.message : '保存失败');
  } finally {
    saving.value = false;
  }
}

async function clearKey(): Promise<void> {
  try {
    current.value = await saveLlmSettings({ apiKey: 'clear' });
    ElMessage.success('已清除页面里保存的 Key（若 .env 里还有，会回退到 .env）');
  } catch (error) {
    ElMessage.error(error instanceof Error ? error.message : '清除失败');
  }
}

async function runTest(): Promise<void> {
  testing.value = true;
  testResult.value = null;
  try {
    testResult.value = await testLlm();
    ElMessage.success('连通正常');
  } catch (error) {
    ElMessage.error(error instanceof Error ? error.message : '连接失败');
  } finally {
    testing.value = false;
  }
}
</script>

<template>
  <section class="page">
    <header class="page-head">
      <h1 class="page-title">设置</h1>
      <el-tag v-if="current" :type="current.apiKeySet ? 'success' : 'danger'" effect="plain">
        {{ current.apiKeySet ? 'Key 已配置' : '未配置 Key' }}
      </el-tag>
      <el-tag v-if="current?.apiKeySource === 'env'" type="info" effect="plain">来自 .env</el-tag>
      <el-tag v-if="current?.apiKeySource === 'db'" type="info" effect="plain">来自页面设置</el-tag>
    </header>

    <el-row :gutter="16">
      <el-col :span="14">
        <el-card v-loading="loading" shadow="never">
          <template #header>
            <span>LLM 配置（OpenAI 兼容）</span>
          </template>

          <el-form label-width="120px" label-position="left">
            <el-form-item label="接口地址">
              <el-input v-model="form.baseUrl" placeholder="https://api.deepseek.com/v1" />
            </el-form-item>
            <el-form-item label="模型">
              <el-select
                v-model="form.model"
                filterable
                allow-create
                default-first-option
                placeholder="deepseek-chat"
                style="width: 100%"
              >
                <el-option v-for="item in modelOptions" :key="item.value" :label="item.label" :value="item.value" />
              </el-select>
              <div class="muted small">列表来自服务商 /models；也可直接输入自定义模型名</div>
            </el-form-item>
            <el-form-item label="推理强度">
              <el-select v-model="form.reasoningEffort" class="w-160" placeholder="默认（不发送）">
                <el-option label="默认（不发送）" value="" />
                <el-option
                  v-for="level in effortLevels"
                  :key="level"
                  :label="effortLabel(level)"
                  :value="level"
                />
              </el-select>
              <div class="muted small">
                选项来自模型能力（当前支持 {{ effortLevels.join(' / ') }}）；不支持的服务会自动忽略后重发。
              </div>
            </el-form-item>
            <el-form-item label="温度（打分）">
              <el-slider v-model="form.temperature" :min="0" :max="1" :step="0.1" show-input />
              <div class="muted small">匹配打分用：低一点，分数才稳定</div>
            </el-form-item>
            <el-form-item label="温度（招呼语）">
              <el-slider v-model="form.greetingTemperature" :min="0" :max="1" :step="0.1" show-input />
              <div class="muted small">招呼语用：高一点，措辞更自然；只在你点「生成」时调用</div>
            </el-form-item>
            <el-form-item label="API Key">
              <el-input
                v-model="form.apiKey"
                type="password"
                show-password
                :placeholder="current?.apiKeySet ? '已配置，留空表示不修改' : 'sk-...'"
              />
            </el-form-item>

            <el-form-item>
              <el-button type="primary" :loading="saving" @click="save">保存</el-button>
              <el-button :loading="testing" @click="runTest">测试连通性</el-button>
              <el-button v-if="current?.apiKeySource === 'db'" @click="clearKey">清除页面 Key</el-button>
            </el-form-item>
          </el-form>

          <el-alert type="info" :closable="false" show-icon>
            配置存在本地 SQLite，key 不会回传给页面；也可以直接写在 .env 的 LLM_API_KEY，页面优先。
          </el-alert>
        </el-card>
      </el-col>

      <el-col :span="10">
        <el-card shadow="never">
          <template #header>测试结果</template>
          <div v-if="!testResult" class="muted">点「测试连通性」发一次最小请求（约 1 秒）。</div>
          <el-descriptions v-else :column="1" border size="small">
            <el-descriptions-item label="耗时">{{ testResult.latencyMs }} ms</el-descriptions-item>
            <el-descriptions-item label="模型">{{ testResult.model }}</el-descriptions-item>
            <el-descriptions-item label="返回">{{ testResult.sample }}</el-descriptions-item>
            <el-descriptions-item label="tokens">{{ testResult.tokens }}</el-descriptions-item>
          </el-descriptions>
        </el-card>
      </el-col>
    </el-row>

    <el-row :gutter="16" class="second-row">
      <el-col :span="14">
        <el-card shadow="never">
          <template #header>
            <div class="card-head">
              <span>招呼语偏好</span>
              <span class="muted small">追加到匹配 prompt，影响生成的招呼语风格</span>
            </div>
          </template>

          <el-input
            v-model="greeting"
            type="textarea"
            :rows="4"
            placeholder="例如：语气简洁、突出 Vue3 与数据可视化经验，不要用「贵司」"
          />
          <div class="row-actions">
            <el-button type="primary" :loading="savingGreeting" @click="saveGreeting">保存</el-button>
            <span class="muted small">留空 = 使用默认风格</span>
          </div>
        </el-card>
      </el-col>

      <el-col :span="10">
        <el-card shadow="never">
          <template #header>
            <div class="card-head">
              <span>黑名单</span>
              <span class="muted small">公司名或关键词包含即排除</span>
            </div>
          </template>

          <div class="rule-add">
            <el-select v-model="newRule.type" class="w-110">
              <el-option label="公司名" value="company" />
              <el-option label="关键词" value="keyword" />
            </el-select>
            <el-input
              v-model="newRule.value"
              placeholder="例如：外包 / 996"
              class="flex-1"
              @keyup.enter="addRule"
            />
            <el-button type="primary" @click="addRule">添加</el-button>
          </div>

          <div v-if="rules.length === 0" class="muted small empty">还没有规则</div>

          <div v-for="rule in rules" :key="rule.id" class="rule-row">
            <el-tag size="small" :type="rule.type === 'company' ? 'info' : 'warning'" effect="plain">
              {{ rule.type === 'company' ? '公司' : '关键词' }}
            </el-tag>
            <span class="rule-value" :class="{ disabled: !rule.enabled }">{{ rule.value }}</span>
            <el-switch :model-value="rule.enabled" size="small" @change="toggleRule(rule.id)" />
            <el-button text type="danger" size="small" @click="removeRule(rule.id)">删除</el-button>
          </div>
        </el-card>
      </el-col>
    </el-row>

    <el-row :gutter="16" class="second-row">
      <el-col :span="24">
        <el-card shadow="never">
          <template #header>
            <div class="card-head">
              <span>每日自动采集 + 简报</span>
              <span class="muted small">默认关闭；打开后每天到点自动采集并匹配新岗位</span>
            </div>
          </template>

          <el-form label-width="120px" label-position="left">
            <el-form-item label="启用定时采集">
              <el-switch v-model="daily.enabled" />
              <span class="muted small">关闭时不会自动跑；「立即运行」仍可手动触发</span>
            </el-form-item>
            <el-form-item label="每天时间">
              <el-time-picker
                v-model="daily.time"
                format="HH:mm"
                value-format="HH:mm"
                placeholder="09:00"
                style="width: 140px"
              />
            </el-form-item>
            <el-form-item label="关键词">
              <el-input
                v-model="daily.keyword"
                placeholder="前端 / AI Agent（多个用 / 分隔）"
                style="width: 320px"
              />
              <div class="muted small">采集面可以宽一点，缺口和匹配会按「求职方向」收窄</div>
            </el-form-item>
            <el-form-item label="城市">
              <el-input v-model="daily.city" placeholder="深圳" style="width: 160px" />
            </el-form-item>
            <el-form-item label="最多页数">
              <el-input-number v-model="daily.maxPages" :min="1" :max="10" />
            </el-form-item>
            <el-form-item label="采集后自动匹配">
              <el-switch v-model="daily.match" />
            </el-form-item>

            <el-form-item>
              <el-button type="primary" :loading="dailySaving" @click="saveDaily">保存</el-button>
              <el-button :loading="dailyRunning" @click="runDailyNow">立即运行一次</el-button>
            </el-form-item>
          </el-form>

          <el-alert
            v-if="daily.lastResult"
            :title="`最近一次：${daily.lastResult}`"
            :description="
              daily.lastRunAt
                ? new Date(daily.lastRunAt).toLocaleString('zh-CN', { hour12: false })
                : ''
            "
            type="info"
            :closable="false"
            show-icon
          />
        </el-card>
      </el-col>
    </el-row>

    <el-row :gutter="16" class="second-row">
      <el-col :span="24">
        <el-card shadow="never">
          <template #header>
            <div class="card-head">
              <span>夜间省钱任务</span>
              <span class="muted small">
                默认关闭；低谷时段（北京时间约 00:30–08:30）批量跑贵的 LLM 操作。
                电脑休眠会错过定时，醒来只要还在「补跑截止」前会自动补跑。
              </span>
            </div>
          </template>

          <el-form label-width="140px" label-position="left">
            <el-form-item label="启用夜间任务">
              <el-switch v-model="nightly.enabled" />
              <span class="muted small">关闭时不会自动跑；「立即运行」可手动触发</span>
            </el-form-item>
            <el-form-item label="每天时间">
              <el-time-picker
                v-model="nightly.time"
                format="HH:mm"
                value-format="HH:mm"
                placeholder="00:40"
                style="width: 140px"
              />
              <span class="muted small">建议 00:40：低谷刚开始，通常还没休眠</span>
            </el-form-item>
            <el-form-item label="补跑截止">
              <el-time-picker
                v-model="nightly.catchUpUntil"
                format="HH:mm"
                value-format="HH:mm"
                placeholder="08:30"
                style="width: 140px"
              />
              <span class="muted small">
                电脑休眠/关机错过时，只在这个时间前补跑；超过就跳过，避免高峰价
              </span>
            </el-form-item>
            <el-form-item label="要跑的任务">
              <div class="nightly-tasks">
                <el-checkbox v-model="nightly.matchUnmatched">匹配未匹配岗位</el-checkbox>
                <el-checkbox v-model="nightly.gapReports">补缺失的缺口报告</el-checkbox>
                <el-checkbox v-model="nightly.interviewGuides">给已投递岗位生成面试宝典</el-checkbox>
              </div>
            </el-form-item>
            <el-form-item label="每晚最多宝典">
              <el-input-number v-model="nightly.maxGuides" :min="1" :max="20" />
              <span class="muted small">控制成本，面宝典每份约 2~4K tokens</span>
            </el-form-item>
            <el-form-item>
              <el-button type="primary" :loading="nightlySaving" @click="saveNightly">保存</el-button>
              <el-button :loading="nightlyRunning" @click="runNightlyNow">立即运行一次</el-button>
            </el-form-item>
          </el-form>

          <el-alert
            v-if="nightly.lastResult"
            :title="`最近一次：${nightly.lastResult}`"
            :description="
              nightly.lastRunAt
                ? new Date(nightly.lastRunAt).toLocaleString('zh-CN', { hour12: false })
                : ''
            "
            type="info"
            :closable="false"
            show-icon
          />
        </el-card>
      </el-col>
    </el-row>

    <el-row :gutter="16" class="second-row">
      <el-col :span="24">
        <el-card shadow="never">
          <template #header>
            <div class="card-head">
              <span>浏览器书签（BOSS 页面一键带过来）</span>
              <span class="muted small">书签栏新建两个书签，网址分别粘贴下面的脚本</span>
            </div>
          </template>

          <div class="bookmarklet-row">
            <div class="bookmarklet-label">① 导入岗位（BOSS 岗位页）</div>
            <pre class="bookmarklet">{{ IMPORT_BOOKMARKLET }}</pre>
            <el-button size="small" @click="copyBookmarklet(IMPORT_BOOKMARKLET)">复制脚本</el-button>
          </div>

          <div class="bookmarklet-row">
            <div class="bookmarklet-label">② 复制整页文字（HR 聊天页 / 无法选中的页面）</div>
            <pre class="bookmarklet">{{ COPY_BOOKMARKLET }}</pre>
            <el-button size="small" @click="copyBookmarklet(COPY_BOOKMARKLET)">复制脚本</el-button>
          </div>

          <div class="muted small">
            装法：书签栏右键 → 添加网页/新建书签 → 名称随意 → 网址粘贴脚本全文。之后在 BOSS 页面点一下即可。
            <br>
            BOSS 岗位现在也可以在岗位库「手动导入」里粘贴链接直接抓取（走采集浏览器，不用装书签）；
            书签留给非 BOSS 平台或脚本抓不到的页面。
          </div>
        </el-card>
      </el-col>
    </el-row>

    <el-row :gutter="16" class="second-row">
      <el-col :span="24">
        <el-card shadow="never">
          <template #header>
            <div class="card-head">
              <span>求职方向</span>
              <span class="muted small">缺口报告、整理、薪资、简历改写都会默认按它过滤</span>
            </div>
          </template>

          <el-form label-width="120px" label-position="left">
            <el-form-item label="目标方向">
              <el-input
                v-model="profile.targetDirections"
                placeholder="如：前端 / 全栈 / Node（斜杠或逗号分隔，留空=不限）"
                style="max-width: 520px"
              />
            </el-form-item>
            <el-form-item>
              <el-button type="primary" :loading="profileSaving" @click="saveProfile">保存</el-button>
            </el-form-item>
          </el-form>
        </el-card>
      </el-col>
    </el-row>
  </section>
</template>

<style scoped>
.muted {
  color: var(--el-text-color-secondary);
  font-size: 13px;
}

.second-row {
  margin-top: 16px;
}

.card-head {
  display: flex;
  justify-content: space-between;
  align-items: baseline;
  gap: 10px;
}

.bookmarklet-row {
  margin-bottom: 12px;
}

.bookmarklet-label {
  margin-bottom: 4px;
  font-size: 13px;
}

.bookmarklet {
  margin: 0 0 6px;
  padding: 8px;
  max-height: 120px;
  overflow: auto;
  white-space: pre-wrap;
  word-break: break-all;
  font-size: 11px;
  line-height: 1.5;
  background: var(--el-fill-color-lighter);
  border-radius: 4px;
}

.row-actions {
  display: flex;
  align-items: center;
  gap: 10px;
  margin-top: 10px;
}

.rule-add {
  display: flex;
  gap: 6px;
  margin-bottom: 10px;
}

.w-110 {
  width: 110px;
}

.flex-1 {
  flex: 1;
}

.empty {
  padding: 8px 0;
}

.rule-row {
  display: flex;
  align-items: center;
  gap: 8px;
  padding: 6px 0;
  border-bottom: 1px dashed var(--el-border-color-lighter);
}

.rule-value {
  flex: 1;
  font-size: 13px;
}

.rule-value.disabled {
  color: var(--el-text-color-disabled);
  text-decoration: line-through;
}
</style>
