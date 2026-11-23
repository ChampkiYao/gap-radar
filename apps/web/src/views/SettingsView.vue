<script setup lang="ts">
/**
 * 设置页：LLM 配置（可页面内改）+ 连通性测试。
 *
 * key 只写不读：保存后输入框清空，页面上只显示「已配置 / 来自 .env」。
 */
import { onMounted, ref } from 'vue';
import { ElMessage } from 'element-plus';
import type { LlmSettingsPublic } from '@gap/shared';
import { fetchLlmSettings, saveLlmSettings, testLlm } from '@/api/settings';
import type { LlmTestResult } from '@/api/settings';

const form = ref({
  baseUrl: '',
  model: '',
  temperature: 0.2,
  apiKey: '',
});

const current = ref<LlmSettingsPublic | null>(null);
const loading = ref(false);
const saving = ref(false);
const testing = ref(false);
const testResult = ref<LlmTestResult | null>(null);

onMounted(async () => {
  await load();
});

async function load(): Promise<void> {
  loading.value = true;
  try {
    const settings = await fetchLlmSettings();
    current.value = settings;
    form.value.baseUrl = settings.baseUrl;
    form.value.model = settings.model;
    form.value.temperature = settings.temperature;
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
              <el-input v-model="form.model" placeholder="deepseek-chat" />
            </el-form-item>
            <el-form-item label="温度">
              <el-slider v-model="form.temperature" :min="0" :max="1" :step="0.1" show-input />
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
  </section>
</template>

<style scoped>
.muted {
  color: var(--el-text-color-secondary);
  font-size: 13px;
}
</style>
