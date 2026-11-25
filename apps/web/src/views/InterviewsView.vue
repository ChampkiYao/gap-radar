<script setup lang="ts">
/**
 * 面试复盘页：每场面试记一条，问题、复盘、结果都留着。
 *
 * 记录建议写在「问题」里：一行一个，面试结束趁记忆新鲜马上记。
 */
import { onMounted, reactive, ref } from 'vue';
import { ElMessage, ElMessageBox } from 'element-plus';
import type { InterviewNote } from '@gap/shared';
import {
  createInterviewNote,
  deleteInterviewNote,
  fetchInterviewNotes,
  fetchPracticeList,
  updateInterviewNote,
} from '@/api/interviews';
import type { PracticeItem } from '@/api/interviews';

const items = ref<InterviewNote[]>([]);
const loading = ref(false);
const saving = ref(false);
const practice = ref<PracticeItem[]>([]);

const dialogVisible = ref(false);
const editingId = ref<number | null>(null);

const form = reactive({
  company: '',
  role: '',
  round: '一面',
  interviewedAt: new Date().toISOString().slice(0, 10),
  questionsText: '',
  notes: '',
  result: 'pending' as 'pending' | 'pass' | 'fail',
});

const ROUNDS = ['一面', '二面', '三面', 'HR 面', '笔试'];

function resetForm(): void {
  editingId.value = null;
  form.company = '';
  form.role = '';
  form.round = '一面';
  form.interviewedAt = new Date().toISOString().slice(0, 10);
  form.questionsText = '';
  form.notes = '';
  form.result = 'pending';
}

function openCreate(): void {
  resetForm();
  dialogVisible.value = true;
}

function openEdit(row: InterviewNote): void {
  editingId.value = row.id;
  form.company = row.company;
  form.role = row.role;
  form.round = row.round || '一面';
  form.interviewedAt = row.interviewedAt;
  form.questionsText = row.questions.join('\n');
  form.notes = row.notes;
  form.result = row.result;
  dialogVisible.value = true;
}

async function load(): Promise<void> {
  loading.value = true;
  try {
    const [notes, practiceItems] = await Promise.all([fetchInterviewNotes(), fetchPracticeList()]);
    items.value = notes;
    practice.value = practiceItems;
  } catch (error) {
    ElMessage.error(error instanceof Error ? error.message : '加载失败');
  } finally {
    loading.value = false;
  }
}

async function copyPractice(): Promise<void> {
  const text = practice.value.map((item) => `${item.question}（${item.count} 次）`).join('\n');
  try {
    await navigator.clipboard.writeText(text);
    ElMessage.success('已复制八股清单');
  } catch {
    ElMessage.error('复制失败，请手动选中');
  }
}

async function save(): Promise<void> {
  const questions = form.questionsText
    .split('\n')
    .map((line) => line.trim())
    .filter((line) => line.length > 0);

  const payload = {
    company: form.company,
    role: form.role,
    round: form.round,
    interviewedAt: form.interviewedAt,
    questions,
    notes: form.notes,
    result: form.result,
  };

  saving.value = true;
  try {
    if (editingId.value === null) {
      await createInterviewNote(payload);
    } else {
      await updateInterviewNote(editingId.value, payload);
    }
    ElMessage.success('已保存');
    dialogVisible.value = false;
    await load();
  } catch (error) {
    ElMessage.error(error instanceof Error ? error.message : '保存失败');
  } finally {
    saving.value = false;
  }
}

async function remove(row: InterviewNote): Promise<void> {
  try {
    await ElMessageBox.confirm('删除这条面试记录？', '删除', {
      type: 'warning',
      confirmButtonText: '删除',
      cancelButtonText: '取消',
    });
  } catch {
    return;
  }

  try {
    await deleteInterviewNote(row.id);
    ElMessage.success('已删除');
    await load();
  } catch (error) {
    ElMessage.error(error instanceof Error ? error.message : '删除失败');
  }
}

function resultLabel(value: InterviewNote['result']): string {
  return value === 'pass' ? '通过' : value === 'fail' ? '未通过' : '等结果';
}

function resultType(value: InterviewNote['result']): 'success' | 'danger' | 'info' {
  return value === 'pass' ? 'success' : value === 'fail' ? 'danger' : 'info';
}

onMounted(load);
</script>

<template>
  <section class="page">
    <div class="page-head">
      <h1>面试复盘</h1>
      <span class="muted small">每场面试记一条：问了什么、哪里卡住、结果</span>
      <el-button type="primary" class="add-btn" @click="openCreate">记一场面试</el-button>
    </div>

    <el-card v-if="practice.length > 0" shadow="never" class="practice-card">
      <template #header>
        <div class="practice-head">
          <span>待补八股（来自未通过的面试）</span>
          <el-button text type="primary" size="small" @click="copyPractice">复制清单</el-button>
        </div>
      </template>
      <div v-for="item in practice" :key="item.question" class="practice-item">
        <span class="practice-count">{{ item.count }} 次</span>
        <span>{{ item.question }}</span>
        <span v-if="item.companies.length > 0" class="muted small">
          {{ item.companies.join('、') }}
        </span>
      </div>
    </el-card>

    <el-card shadow="never">
      <el-table v-loading="loading" :data="items" stripe>
        <el-table-column label="日期" width="110">
          <template #default="{ row }: { row: InterviewNote }">{{ row.interviewedAt || '—' }}</template>
        </el-table-column>
        <el-table-column label="公司 / 岗位" min-width="220">
          <template #default="{ row }: { row: InterviewNote }">
            <div class="company">{{ row.company || '（未填公司）' }}</div>
            <div class="muted small">{{ row.role || '（未填岗位）' }}</div>
          </template>
        </el-table-column>
        <el-table-column prop="round" label="轮次" width="90" />
        <el-table-column label="问题" width="80" align="center">
          <template #default="{ row }: { row: InterviewNote }">{{ row.questions.length }}</template>
        </el-table-column>
        <el-table-column label="结果" width="100">
          <template #default="{ row }: { row: InterviewNote }">
            <el-tag :type="resultType(row.result)" effect="plain">{{ resultLabel(row.result) }}</el-tag>
          </template>
        </el-table-column>
        <el-table-column label="复盘" min-width="220">
          <template #default="{ row }: { row: InterviewNote }">
            <span class="muted small">{{ row.notes || '—' }}</span>
          </template>
        </el-table-column>
        <el-table-column label="操作" width="120" align="center">
          <template #default="{ row }: { row: InterviewNote }">
            <el-button link type="primary" @click="openEdit(row)">编辑</el-button>
            <el-button link type="danger" @click="remove(row)">删除</el-button>
          </template>
        </el-table-column>
      </el-table>

      <el-empty v-if="!loading && items.length === 0" description="还没有面试记录" />
    </el-card>

    <el-dialog v-model="dialogVisible" :title="editingId === null ? '记一场面试' : '编辑面试记录'" width="640px">
      <el-form label-width="90px" label-position="left">
        <el-form-item label="公司">
          <el-input v-model="form.company" placeholder="公司名" />
        </el-form-item>
        <el-form-item label="岗位">
          <el-input v-model="form.role" placeholder="岗位名" />
        </el-form-item>
        <el-form-item label="轮次">
          <el-select v-model="form.round" style="width: 160px">
            <el-option v-for="item in ROUNDS" :key="item" :label="item" :value="item" />
          </el-select>
        </el-form-item>
        <el-form-item label="日期">
          <el-date-picker v-model="form.interviewedAt" type="date" value-format="YYYY-MM-DD" style="width: 160px" />
        </el-form-item>
        <el-form-item label="问题">
          <el-input
            v-model="form.questionsText"
            type="textarea"
            :rows="5"
            placeholder="一行一个，例如：&#10;Vue3 响应式原理&#10;为什么用 Pinia&#10;项目里最难的点"
          />
        </el-form-item>
        <el-form-item label="复盘">
          <el-input
            v-model="form.notes"
            type="textarea"
            :rows="3"
            placeholder="哪里答得好 / 哪里卡住 / 面试官关注什么"
          />
        </el-form-item>
        <el-form-item label="结果">
          <el-radio-group v-model="form.result">
            <el-radio value="pending">等结果</el-radio>
            <el-radio value="pass">通过</el-radio>
            <el-radio value="fail">未通过</el-radio>
          </el-radio-group>
        </el-form-item>
      </el-form>

      <template #footer>
        <el-button @click="dialogVisible = false">取消</el-button>
        <el-button type="primary" :loading="saving" @click="save">保存</el-button>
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

.add-btn {
  margin-left: auto;
}

.company {
  font-weight: 500;
}

.practice-card {
  margin-bottom: 12px;
}

.practice-head {
  display: flex;
  justify-content: space-between;
  align-items: baseline;
}

.practice-item {
  display: flex;
  gap: 10px;
  align-items: baseline;
  padding: 4px 0;
  font-size: 14px;
}

.practice-count {
  min-width: 42px;
  color: var(--el-color-danger);
  font-weight: 600;
}
</style>
