/**
 * 简历接口：列表 / 新建 / 更新 / 启用。
 *
 * 表单是整份提交的，所以 PUT 语义就是「整份覆盖」，不搞字段级 PATCH。
 */

import { Router } from 'express';
import { resumeInputSchema } from '@gap/shared';
import { z } from 'zod';
import { existsSync, mkdirSync, rmSync, writeFileSync } from 'node:fs';
import { dirname, extname, join } from 'node:path';
import { getDb } from '../db/client';
import { env } from '../env';
import { badRequest, notFound } from '../lib/errors';
import { parseResumeFile } from '../services/resume/parse';
import { generateResumeAdvice, latestAdvice } from '../services/resume/advice';
import { tailorResumeForJob } from '../services/resume/tailor';
import { getLlmSettings, getProfileSettings } from '../services/settings/store';
import {
  activateResume,
  createResume,
  deleteResume,
  getResume,
  listResumes,
  updateResume,
} from '../services/resume/store';

export const resumesRouter: Router = Router();

/** 原始简历文件落 data/uploads，与材料库分开命名，避免撞号。 */
const uploadDir = join(dirname(env.DB_PATH), 'uploads');
mkdirSync(uploadDir, { recursive: true });

const SOURCE_EXTENSIONS = ['.pdf', '.doc', '.docx', '.md', '.txt'];

function safeExt(fileName: string): string {
  const ext = extname(fileName).toLowerCase().replace(/[^a-z0-9.]/g, '');
  return SOURCE_EXTENSIONS.includes(ext) ? ext : '';
}

const parseFileSchema = z.object({
  filename: z.string().min(1).max(200),
  contentBase64: z.string().min(1),
});

/** POST /api/resumes/parse —— 上传 PDF/DOCX/MD/TXT，返回结构化草稿（不落库）。 */
resumesRouter.post('/resumes/parse', async (req, res) => {
  const parsed = parseFileSchema.safeParse(req.body);
  if (!parsed.success) throw badRequest('需要 { filename, contentBase64 }', parsed.error.issues);

  const buffer = Buffer.from(parsed.data.contentBase64, 'base64');
  const draft = await parseResumeFile(getDb(), parsed.data.filename, buffer);

  res.json({ ok: true, data: draft });
});

/** GET /api/resumes */
resumesRouter.get('/resumes', (_req, res) => {
  res.json({ ok: true, data: listResumes(getDb()) });
});

/** GET /api/resumes/:id */
resumesRouter.get('/resumes/:id', (req, res) => {
  const resume = getResume(getDb(), req.params.id);
  if (!resume) throw notFound(`简历 ${req.params.id} 不存在`);
  res.json({ ok: true, data: resume });
});

/** POST /api/resumes */
resumesRouter.post('/resumes', (req, res) => {
  const parsed = resumeInputSchema.safeParse(req.body);
  if (!parsed.success) throw badRequest('简历内容不合法', parsed.error.issues);
  res.status(201).json({ ok: true, data: createResume(getDb(), parsed.data) });
});

/** PUT /api/resumes/:id */
resumesRouter.put('/resumes/:id', (req, res) => {
  const parsed = resumeInputSchema.safeParse(req.body);
  if (!parsed.success) throw badRequest('简历内容不合法', parsed.error.issues);
  res.json({ ok: true, data: updateResume(getDb(), req.params.id, parsed.data) });
});

/** POST /api/resumes/:id/file —— 保存原始简历文件（PDF/DOCX/MD/TXT，≤5MB，覆盖旧文件）。 */
resumesRouter.post('/resumes/:id/file', (req, res) => {
  const db = getDb();
  const resume = getResume(db, req.params.id);
  if (!resume) throw notFound(`简历 ${req.params.id} 不存在`);

  const parsed = z
    .object({
      fileName: z.string().trim().min(1).max(200),
      dataBase64: z.string().min(1).max(8_000_000),
    })
    .safeParse(req.body);
  if (!parsed.success) throw badRequest('文件参数不合法', parsed.error.issues);

  const ext = safeExt(parsed.data.fileName);
  if (!ext) throw badRequest('只支持 PDF / DOCX / MD / TXT 文件');

  const buffer = Buffer.from(parsed.data.dataBase64, 'base64');
  if (buffer.length === 0) throw badRequest('文件内容为空');
  if (buffer.length > 5 * 1024 * 1024) throw badRequest('原始简历文件不能超过 5MB');

  const stored = join(uploadDir, `resume-${resume.id}${ext}`);
  writeFileSync(stored, buffer);

  db.prepare(
    `update resume set source_path = ?, source_name = ?, source_size = ?, updated_at = ?
     where id = ?`,
  ).run(stored, parsed.data.fileName, buffer.length, new Date().toISOString(), resume.id);

  res.status(201).json({ ok: true, data: getResume(db, resume.id) });
});

/** GET /api/resumes/:id/file —— 下载原始简历文件。 */
resumesRouter.get('/resumes/:id/file', (req, res) => {
  const row = getDb()
    .prepare('select source_path, source_name from resume where id = ?')
    .get(req.params.id) as { source_path: string; source_name: string } | undefined;

  if (!row || !row.source_path) throw notFound('这份简历还没有原始文件');
  if (!existsSync(row.source_path)) throw notFound('原始文件已丢失，请重新上传');

  const pdf = extname(row.source_name).toLowerCase() === '.pdf';
  res.type(pdf ? 'application/pdf' : 'application/octet-stream');
  res.setHeader('Content-Disposition', `inline; filename="${encodeURIComponent(row.source_name)}"`);
  res.sendFile(row.source_path);
});

/** DELETE /api/resumes/:id —— 删除简历（启用中 / 有历史批次的不让删）。 */
resumesRouter.delete('/resumes/:id', (req, res) => {
  const db = getDb();
  const row = db
    .prepare('select source_path from resume where id = ?')
    .get(req.params.id) as { source_path: string } | undefined;

  deleteResume(db, req.params.id);

  if (row?.source_path && existsSync(row.source_path)) rmSync(row.source_path, { force: true });
  res.json({ ok: true, data: { deleted: true } });
});

/** POST /api/resumes/:id/activate */
resumesRouter.post('/resumes/:id/activate', (req, res) => {
  res.json({ ok: true, data: activateResume(getDb(), req.params.id) });
});

/** GET /api/resumes/:id/advice —— 最近一份优化建议。 */
resumesRouter.get('/resumes/:id/advice', (req, res) => {
  const advice = latestAdvice(getDb(), req.params.id);
  if (!advice) throw notFound('还没有生成过建议');
  res.json({ ok: true, data: advice });
});

/** POST /api/resumes/:id/tailor —— 针对某个岗位改写简历（覆盖 + 摘要 + 要点）。 */
resumesRouter.post('/resumes/:id/tailor', async (req, res) => {
  const parsed = z.object({ jobId: z.number().int().positive() }).safeParse(req.body);
  if (!parsed.success) throw badRequest('jobId 必须是正整数', parsed.error.issues);

  const db = getDb();
  const result = await tailorResumeForJob({
    db,
    settings: getLlmSettings(db),
    resumeId: req.params.id,
    jobId: parsed.data.jobId,
    direction: getProfileSettings(db).targetDirections,
  });

  res.json({ ok: true, data: result });
});

/** POST /api/resumes/:id/advice —— 生成优化建议（可带 analysisId 做针对性分析）。 */
resumesRouter.post('/resumes/:id/advice', async (req, res) => {
  const schema = z.object({ analysisId: z.string().nullable().optional() });
  const parsed = schema.safeParse(req.body ?? {});
  if (!parsed.success) throw badRequest('参数不合法', parsed.error.issues);

  const advice = await generateResumeAdvice(
    getDb(),
    req.params.id,
    parsed.data.analysisId ?? null,
  );
  res.status(201).json({ ok: true, data: advice });
});
