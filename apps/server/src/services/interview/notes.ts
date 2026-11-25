/** 面试复盘：每场面试一条记录，问题与复盘长期保留。 */

import type { InterviewNote } from '@gap/shared';
import type { Db } from '../../db/client';
import { notFound } from '../../lib/errors';

interface NoteRow {
  id: number;
  job_id: number | null;
  company: string;
  role: string;
  round: string;
  interviewed_at: string;
  questions_json: string;
  notes: string;
  result: string;
  created_at: string;
  updated_at: string;
}

function parseQuestions(raw: string): string[] {
  try {
    const parsed: unknown = JSON.parse(raw);
    return Array.isArray(parsed) ? parsed.filter((item): item is string => typeof item === 'string') : [];
  } catch {
    return [];
  }
}

function mapRow(row: NoteRow): InterviewNote {
  return {
    id: row.id,
    jobId: row.job_id,
    company: row.company,
    role: row.role,
    round: row.round,
    interviewedAt: row.interviewed_at,
    questions: parseQuestions(row.questions_json),
    notes: row.notes,
    result: row.result === 'pass' ? 'pass' : row.result === 'fail' ? 'fail' : 'pending',
    createdAt: row.created_at,
    updatedAt: row.updated_at,
  };
}

export function listInterviewNotes(db: Db): InterviewNote[] {
  const rows = db
    .prepare('select * from interview_notes order by interviewed_at desc, id desc')
    .all() as unknown as NoteRow[];
  return rows.map(mapRow);
}

export function createInterviewNote(
  db: Db,
  input: {
    jobId?: number | null;
    company?: string;
    role?: string;
    round?: string;
    interviewedAt?: string;
    questions?: string[];
    notes?: string;
    result?: 'pending' | 'pass' | 'fail';
  },
): InterviewNote {
  const now = new Date().toISOString();

  const result = db
    .prepare(
      `insert into interview_notes
         (job_id, company, role, round, interviewed_at, questions_json, notes, result, created_at, updated_at)
       values (@jobId, @company, @role, @round, @interviewedAt, @questions, @notes, @result, @now, @now)`,
    )
    .run({
      jobId: input.jobId ?? null,
      company: input.company?.trim() ?? '',
      role: input.role?.trim() ?? '',
      round: input.round?.trim() ?? '',
      interviewedAt: input.interviewedAt?.trim() ?? '',
      questions: JSON.stringify(input.questions ?? []),
      notes: input.notes ?? '',
      result: input.result ?? 'pending',
      now,
    });

  const row = db
    .prepare('select * from interview_notes where id = ?')
    .get(Number(result.lastInsertRowid)) as NoteRow;

  return mapRow(row);
}

export function updateInterviewNote(
  db: Db,
  id: number,
  patch: {
    company?: string;
    role?: string;
    round?: string;
    interviewedAt?: string;
    questions?: string[];
    notes?: string;
    result?: 'pending' | 'pass' | 'fail';
  },
): InterviewNote {
  const existing = db.prepare('select * from interview_notes where id = ?').get(id) as
    | NoteRow
    | undefined;
  if (!existing) throw notFound(`面试记录 ${id} 不存在`);

  db.prepare(
    `update interview_notes set
       company = @company,
       role = @role,
       round = @round,
       interviewed_at = @interviewedAt,
       questions_json = @questions,
       notes = @notes,
       result = @result,
       updated_at = @updatedAt
     where id = @id`,
  ).run({
    id,
    company: patch.company ?? existing.company,
    role: patch.role ?? existing.role,
    round: patch.round ?? existing.round,
    interviewedAt: patch.interviewedAt ?? existing.interviewed_at,
    questions: JSON.stringify(patch.questions ?? parseQuestions(existing.questions_json)),
    notes: patch.notes ?? existing.notes,
    result: patch.result ?? existing.result,
    updatedAt: new Date().toISOString(),
  });

  const row = db.prepare('select * from interview_notes where id = ?').get(id) as NoteRow;
  return mapRow(row);
}

export function deleteInterviewNote(db: Db, id: number): boolean {
  return db.prepare('delete from interview_notes where id = ?').run(id).changes > 0;
}

/** 八股待补清单：从「未通过」的面试里汇总问题，按出现次数排序。 */
export function buildPracticeList(db: Db): Array<{
  question: string;
  count: number;
  companies: string[];
}> {
  const failed = listInterviewNotes(db).filter((note) => note.result === 'fail');
  const map = new Map<string, { question: string; count: number; companies: Set<string> }>();

  for (const note of failed) {
    for (const raw of note.questions) {
      const question = raw.trim();
      if (question.length === 0) continue;

      const key = question.toLowerCase();
      const hit = map.get(key) ?? { question, count: 0, companies: new Set<string>() };
      hit.count += 1;
      if (note.company) hit.companies.add(note.company);
      map.set(key, hit);
    }
  }

  return [...map.values()]
    .sort((a, b) => b.count - a.count || a.question.localeCompare(b.question))
    .slice(0, 50)
    .map((item) => ({
      question: item.question,
      count: item.count,
      companies: [...item.companies],
    }));
}
