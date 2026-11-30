/** 档案材料库：作品集 / 证书 / 推荐信附件，文件落在 data/uploads。 */

import { Router } from 'express';
import { existsSync, mkdirSync, rmSync, writeFileSync } from 'node:fs';
import { dirname, extname, join } from 'node:path';
import { z } from 'zod';
import { getDb } from '../db/client';
import { env } from '../env';
import { badRequest, notFound } from '../lib/errors';
import type { Material } from '@gap/shared';

export const materialsRouter: Router = Router();

const uploadDir = join(dirname(env.DB_PATH), 'uploads');
mkdirSync(uploadDir, { recursive: true });

interface Row {
  id: number;
  kind: string;
  title: string;
  file_name: string;
  mime: string;
  size: number;
  note: string;
  created_at: string;
}

const KINDS = ['portfolio', 'certificate', 'recommendation', 'other'] as const;

function mapRow(row: Row): Material {
  return {
    id: row.id,
    kind: (KINDS.find((kind) => kind === row.kind) ?? 'other') as Material['kind'],
    title: row.title,
    fileName: row.file_name,
    mime: row.mime,
    size: row.size,
    note: row.note,
    createdAt: row.created_at,
    url: `/api/materials/${row.id}/file`,
  };
}

materialsRouter.get('/materials', (_req, res) => {
  const rows = getDb()
    .prepare('select * from materials order by created_at desc')
    .all() as unknown as Row[];
  res.json({ ok: true, data: rows.map(mapRow) });
});

materialsRouter.post('/materials', (req, res) => {
  const parsed = z
    .object({
      kind: z.enum(KINDS),
      title: z.string().trim().max(120).default(''),
      fileName: z.string().trim().min(1).max(200),
      mime: z.string().max(100).default('application/octet-stream'),
      note: z.string().max(500).default(''),
      dataBase64: z.string().min(1).max(8_000_000),
    })
    .safeParse(req.body);
  if (!parsed.success) throw badRequest('材料参数不合法', parsed.error.issues);

  const buffer = Buffer.from(parsed.data.dataBase64, 'base64');
  if (buffer.length === 0) throw badRequest('文件内容为空');
  if (buffer.length > 5 * 1024 * 1024) throw badRequest('文件不能超过 5MB');

  const db = getDb();
  const now = new Date().toISOString();
  const result = db
    .prepare(
      `insert into materials (kind, title, file_name, mime, size, note, created_at)
       values (?, ?, ?, ?, ?, ?, ?)`,
    )
    .run(
      parsed.data.kind,
      parsed.data.title || parsed.data.fileName,
      parsed.data.fileName,
      parsed.data.mime,
      buffer.length,
      parsed.data.note,
      now,
    );

  const id = Number(result.lastInsertRowid);
  const ext = extname(parsed.data.fileName).slice(0, 10).replace(/[^a-zA-Z0-9.]/g, '');
  const stored = join(uploadDir, `${id}${ext || '.bin'}`);
  writeFileSync(stored, buffer);

  const row = db.prepare('select * from materials where id = ?').get(id) as Row;
  res.status(201).json({ ok: true, data: mapRow(row) });
});

materialsRouter.get('/materials/:id/file', (req, res) => {
  const id = Number(req.params.id);
  const row = getDb().prepare('select * from materials where id = ?').get(id) as
    | Row
    | undefined;
  if (!row) throw notFound('材料不存在');

  const ext = extname(row.file_name).slice(0, 10).replace(/[^a-zA-Z0-9.]/g, '');
  const filePath = join(uploadDir, `${row.id}${ext || '.bin'}`);
  if (!existsSync(filePath)) throw notFound('文件已丢失');

  res.type(row.mime || 'application/octet-stream');
  res.setHeader('Content-Disposition', `inline; filename="${encodeURIComponent(row.file_name)}"`);
  res.sendFile(filePath);
});

materialsRouter.delete('/materials/:id', (req, res) => {
  const id = Number(req.params.id);
  const db = getDb();
  const row = db.prepare('select * from materials where id = ?').get(id) as Row | undefined;
  if (!row) throw notFound('材料不存在');

  const ext = extname(row.file_name).slice(0, 10).replace(/[^a-zA-Z0-9.]/g, '');
  const filePath = join(uploadDir, `${row.id}${ext || '.bin'}`);
  if (existsSync(filePath)) rmSync(filePath, { force: true });

  db.prepare('delete from materials where id = ?').run(id);
  res.json({ ok: true, data: { deleted: true } });
});
