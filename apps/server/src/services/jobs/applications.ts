/**
 * 投递跟踪：一个岗位一行，记录状态、投递时间、跟进日期与备注。
 *
 * 设计取舍：
 * - 不做「投递历史表」：个人求职不需要审计每个状态变更，当前状态 + 时间足够；
 * - 状态流转不强制方向（可以从面试退回已投，方便手滑修正）；
 * - 跟进提醒只按日期判断，不依赖时区精确到分钟。
 */

import type {
  Application,
  ApplicationStats,
  ApplicationStatus,
  ApplicationTier,
  PrepChecklistKey,
} from '@gap/shared';
import { PREP_CHECKLIST_KEYS } from '@gap/shared';
import type { Db } from '../../db/client';
import { notFound } from '../../lib/errors';

export const APPLICATION_STATUSES: readonly ApplicationStatus[] = [
  'todo',
  'applied',
  'read',
  'interview',
  'offer',
  'rejected',
  'withdrawn',
];

interface ApplicationRow {
  job_id: number;
  status: string;
  tier: string;
  applied_at: string;
  follow_up_at: string;
  note: string;
  referral_contact: string;
  referral_status: string;
  referral_note: string;
  prep_checklist_json: string;
  updated_at: string;
  title: string;
  company: string;
  city: string;
  salary_text: string;
  url: string;
  source: string;
  archived_at: string;
  best_score: number | null;
}

const SELECT = `
  select a.job_id, a.status, a.tier, a.applied_at, a.follow_up_at, a.note,
         a.referral_contact, a.referral_status, a.referral_note, a.prep_checklist_json,
         a.updated_at,
         j.title, j.company, j.city, j.salary_text, j.url, j.source, j.archived_at,
         (select max(m.score) from matches m where m.job_id = a.job_id) as best_score
  from applications a join jobs j on j.id = a.job_id
`;

function toStatus(value: string): ApplicationStatus {
  return APPLICATION_STATUSES.find((status) => status === value) ?? 'applied';
}

function toTier(value: string | undefined): ApplicationTier {
  return value === 'recon' || value === 'trial' ? value : 'formal';
}

/**
 * 解析清单 JSON：只认 PREP_CHECKLIST_ITEMS 里的 key，顺序无关、去重。
 * 库里的坏数据（手改、旧版本）不报错，直接忽略。
 */
function parsePrepChecklist(raw: string): PrepChecklistKey[] {
  let parsed: unknown;
  try {
    parsed = JSON.parse(raw || '[]');
  } catch {
    return [];
  }
  if (!Array.isArray(parsed)) return [];

  const keys: PrepChecklistKey[] = [];
  for (const item of parsed) {
    if (
      typeof item === 'string' &&
      PREP_CHECKLIST_KEYS.includes(item as PrepChecklistKey) &&
      !keys.includes(item as PrepChecklistKey)
    ) {
      keys.push(item as PrepChecklistKey);
    }
  }
  return keys;
}

function mapRow(row: ApplicationRow): Application {
  return {
    jobId: row.job_id,
    status: toStatus(row.status),
    tier: toTier(row.tier),
    appliedAt: row.applied_at,
    followUpAt: row.follow_up_at,
    note: row.note,
    referralContact: row.referral_contact,
    referralStatus:
      row.referral_status === 'requested' ||
      row.referral_status === 'submitted' ||
      row.referral_status === 'interview'
        ? row.referral_status
        : '',
    referralNote: row.referral_note,
    prepChecklist: parsePrepChecklist(row.prep_checklist_json),
    updatedAt: row.updated_at,
    job: {
      title: row.title,
      company: row.company,
      city: row.city,
      salaryText: row.salary_text,
      url: row.url,
      source: row.source === 'manual' ? 'manual' : 'boss',
      archived: row.archived_at !== '',
      bestScore: row.best_score,
    },
  };
}

/** 新增/更新一条投递记录。 */
export function upsertApplication(
  db: Db,
  jobId: number,
  patch: {
    status?: ApplicationStatus;
    tier?: ApplicationTier;
    appliedAt?: string;
    followUpAt?: string;
    note?: string;
    referralContact?: string;
    referralStatus?: '' | 'requested' | 'submitted' | 'interview';
    referralNote?: string;
    prepChecklist?: PrepChecklistKey[];
  },
): Application {
  const job = db.prepare('select id from jobs where id = ?').get(jobId) as
    | { id: number }
    | undefined;
  if (!job) throw notFound(`岗位 ${jobId} 不存在`);

  const existing = db.prepare('select * from applications where job_id = ?').get(jobId) as
    | {
        status: string;
        tier: string;
        applied_at: string;
        follow_up_at: string;
        note: string;
        referral_contact: string;
        referral_status: string;
        referral_note: string;
        prep_checklist_json: string;
      }
    | undefined;

  const now = new Date().toISOString();
  const status = patch.status ?? (existing ? toStatus(existing.status) : 'applied');
  const tier = patch.tier ?? (existing ? toTier(existing.tier) : 'formal');
  const appliedAt =
    patch.appliedAt ??
    existing?.applied_at ??
    (status === 'todo' ? '' : status === 'applied' || status === 'read' ? now : now);
  const prepChecklistJson = JSON.stringify(
    patch.prepChecklist ?? parsePrepChecklist(existing?.prep_checklist_json ?? '[]'),
  );

  db.prepare(
    `insert into applications (
       job_id, status, tier, applied_at, follow_up_at, note,
       referral_contact, referral_status, referral_note, prep_checklist_json, updated_at
     )
     values (
       @jobId, @status, @tier, @appliedAt, @followUpAt, @note,
       @referralContact, @referralStatus, @referralNote, @prepChecklistJson, @updatedAt
     )
     on conflict (job_id) do update set
       status = excluded.status,
       tier = excluded.tier,
       applied_at = excluded.applied_at,
       follow_up_at = excluded.follow_up_at,
       note = excluded.note,
       referral_contact = excluded.referral_contact,
       referral_status = excluded.referral_status,
       referral_note = excluded.referral_note,
       prep_checklist_json = excluded.prep_checklist_json,
       updated_at = excluded.updated_at`,
  ).run({
    jobId,
    status,
    tier,
    appliedAt,
    followUpAt: patch.followUpAt ?? existing?.follow_up_at ?? '',
    note: patch.note ?? existing?.note ?? '',
    referralContact: patch.referralContact ?? existing?.referral_contact ?? '',
    referralStatus: patch.referralStatus ?? existing?.referral_status ?? '',
    referralNote: patch.referralNote ?? existing?.referral_note ?? '',
    prepChecklistJson,
    updatedAt: now,
  });

  const saved = getApplication(db, jobId);
  if (!saved) throw notFound(`岗位 ${jobId} 的投递记录保存失败`);
  return saved;
}

/** 单条记录。 */
export function getApplication(db: Db, jobId: number): Application | null {
  const row = db.prepare(`${SELECT} where a.job_id = ?`).get(jobId) as
    | ApplicationRow
    | undefined;
  return row ? mapRow(row) : null;
}

/** 列表；可按状态过滤。 */
export function listApplications(db: Db, status?: ApplicationStatus): Application[] {
  const rows = status
    ? (db.prepare(`${SELECT} where a.status = ? order by a.updated_at desc`).all(status) as unknown as ApplicationRow[])
    : (db.prepare(`${SELECT} order by a.updated_at desc`).all() as unknown as ApplicationRow[]);

  return rows.map(mapRow);
}

/** 删除记录（岗位本身不动）。 */
export function deleteApplication(db: Db, jobId: number): boolean {
  const result = db.prepare('delete from applications where job_id = ?').run(jobId);
  return result.changes > 0;
}

/** 漏斗统计 + 待跟进。 */
export function applicationStats(db: Db): ApplicationStats {
  const rows = db
    .prepare('select status, count(*) as total from applications group by status')
    .all() as unknown as Array<{ status: string; total: number }>;

  const counts = Object.fromEntries(
    APPLICATION_STATUSES.map((status) => [status, 0]),
  ) as Record<ApplicationStatus, number>;

  for (const row of rows) counts[toStatus(row.status)] = row.total;

  const appliedTotal =
    counts.applied + counts.read + counts.interview + counts.offer + counts.rejected + counts.withdrawn;
  const interviewTotal = counts.interview + counts.offer;
  const offerTotal = counts.offer;

  const today = new Date().toISOString().slice(0, 10);
  const due = listApplications(db).filter(
    (item) =>
      item.followUpAt !== '' &&
      item.followUpAt <= today &&
      ['applied', 'read', 'interview'].includes(item.status),
  );

  return {
    counts,
    appliedTotal,
    interviewTotal,
    offerTotal,
    applyToInterview: appliedTotal > 0 ? interviewTotal / appliedTotal : null,
    interviewToOffer: interviewTotal > 0 ? offerTotal / interviewTotal : null,
    dueFollowUps: due.slice(0, 20),
  };
}
