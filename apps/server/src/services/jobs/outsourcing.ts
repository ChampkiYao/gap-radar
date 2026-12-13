/**
 * 岗位级外包标记：人工判断优先于「外包/驻场」关键词启发式。
 *
 * 为什么按岗位而不是按公司：同一家公司可能既有自研岗也有外包/驻场岗，
 * 公司级标记会把自研岗位一起误伤。
 */

import type { Db } from '../../db/client';
import { getJob } from './query';

/** 设置/清除岗位的外包标记；`null` = 恢复关键词自动判断。 */
export function setJobOutsourcing(db: Db, jobId: number, outsourcing: boolean | null): ReturnType<typeof getJob> {
  const flag = outsourcing === null ? null : outsourcing ? 1 : 0;

  const info = db
    .prepare('update jobs set outsourcing_override = ? where id = ?')
    .run(flag, jobId);

  if (info.changes === 0) return null;
  return getJob(db, jobId);
}
