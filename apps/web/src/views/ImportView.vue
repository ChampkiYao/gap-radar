<template>
  <section class="page">
    <div class="head">
      <h2>快速导入岗位</h2>
      <span class="muted small">从浏览器书签带过来的整页文字，核对后保存</span>
    </div>

    <el-card shadow="never">
      <el-form label-width="88px" label-position="left">
        <el-form-item label="页面原文">
          <el-input
            v-model="rawText"
            type="textarea"
            :rows="7"
            placeholder="从 BOSS 页面复制/书签带入的整页文字"
          />
          <div class="row-actions">
            <el-button :loading="parsing" @click="parse">重新解析</el-button>
            <span v-if="parsed" class="muted small">
              已解析：{{ form.title || '未识别标题' }} · {{ form.company || '未识别公司' }}
            </span>
          </div>
        </el-form-item>

        <el-form-item label="标题" required>
          <el-input v-model="form.title" placeholder="例如：前端开发工程师" />
        </el-form-item>

        <el-form-item label="公司">
          <el-input v-model="form.company" placeholder="公司名" />
        </el-form-item>

        <el-form-item label="城市 / 薪资">
          <el-input v-model="form.city" placeholder="城市" class="w-160" />
          <el-input v-model="form.salaryText" placeholder="薪资，如 15-20K" class="w-180 salary" />
        </el-form-item>

        <el-form-item label="经验 / 学历">
          <el-input v-model="form.experience" placeholder="经验要求" class="w-160" />
          <el-input v-model="form.degree" placeholder="学历要求" class="w-160 degree" />
        </el-form-item>

        <el-form-item label="技能">
          <el-select
            v-model="form.skills"
            multiple
            filterable
            allow-create
            default-first-option
            placeholder="解析出的技能，可增删"
            class="w-full"
          >
            <el-option v-for="skill in form.skills" :key="skill" :label="skill" :value="skill" />
          </el-select>
        </el-form-item>

        <el-form-item label="JD 正文">
          <el-input v-model="form.jdText" type="textarea" :rows="10" />
        </el-form-item>

        <el-form-item>
          <el-button type="primary" :loading="saving" :disabled="!canSave" @click="save">
            保存进岗位库
          </el-button>
          <el-button @click="router.push('/jobs')">返回岗位库</el-button>
        </el-form-item>
      </el-form>
    </el-card>
  </section>
</template>

<script setup lang="ts">
/**
 * 快速导入页：书签脚本把 BOSS 页面文字带到这里，规则解析后人工核对保存。
 * 解析是纯规则（不花 LLM），保存来源标记为 manual。
 */

import type { ManualDraft } from '@gap/shared';
import { ElMessage } from 'element-plus';
import { computed, onMounted, reactive, ref } from 'vue';
import { useRoute, useRouter } from 'vue-router';
import { createManualJob, parseManualJd } from '@/api/jobs';

const route = useRoute();
const router = useRouter();

const rawText = ref('');
const parsing = ref(false);
const saving = ref(false);
const parsed = ref<ManualDraft | null>(null);

const form = reactive({
  title: '',
  company: '',
  city: '',
  salaryText: '',
  experience: '',
  degree: '',
  skills: [] as string[],
  jdText: '',
});

const canSave = computed(
  () => form.title.trim().length > 0 && form.jdText.trim().length >= 10,
);

function applyDraft(draft: ManualDraft): void {
  form.title = draft.title;
  form.company = draft.company;
  form.city = draft.city;
  form.salaryText = draft.salaryText;
  form.experience = draft.experience;
  form.degree = draft.degree;
  form.skills = [...draft.skills];
}

async function parse(): Promise<void> {
  if (rawText.value.trim().length < 10) {
    ElMessage.warning('页面原文太短，先粘贴完整内容');
    return;
  }

  parsing.value = true;
  try {
    const draft = await parseManualJd(rawText.value);
    parsed.value = draft;
    applyDraft(draft);
    if (form.jdText.trim().length === 0) form.jdText = rawText.value;
  } catch (error) {
    ElMessage.error(error instanceof Error ? error.message : '解析失败');
  } finally {
    parsing.value = false;
  }
}

async function save(): Promise<void> {
  saving.value = true;
  try {
    const job = await createManualJob({
      title: form.title.trim(),
      company: form.company.trim(),
      city: form.city.trim(),
      area: '',
      salaryText: form.salaryText.trim(),
      experience: form.experience.trim(),
      degree: form.degree.trim(),
      skills: form.skills,
      jdText: form.jdText,
      url: '',
    });
    ElMessage.success(`已保存：${job.title}（${job.company || '未知公司'}）`);
    router.push('/jobs');
  } catch (error) {
    ElMessage.error(error instanceof Error ? error.message : '保存失败');
  } finally {
    saving.value = false;
  }
}

onMounted(async () => {
  const text = typeof route.query['text'] === 'string' ? route.query['text'] : '';
  if (text.length === 0) {
    ElMessage.info('没有带入页面文字：可以先粘贴到「页面原文」，或从 BOSS 页面点书签');
    return;
  }

  rawText.value = text;
  form.jdText = text;
  await parse();
});
</script>

<style scoped>
.page {
  display: flex;
  flex-direction: column;
  gap: 12px;
}

.head {
  display: flex;
  align-items: baseline;
  gap: 10px;
}

h2 {
  margin: 0;
  font-size: 18px;
}

.row-actions {
  display: flex;
  align-items: center;
  gap: 10px;
  margin-top: 8px;
}

.w-160 {
  width: 160px;
}

.w-180 {
  width: 180px;
}

.w-full {
  width: 100%;
}

.salary,
.degree {
  margin-left: 8px;
}
</style>
