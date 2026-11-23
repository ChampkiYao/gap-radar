/**
 * 统计接口封装。
 */

import type { SalaryBucket } from '@gap/shared';
import { get } from './client';

export function fetchSalaryDistribution(): Promise<{ buckets: SalaryBucket[] }> {
  return get<{ buckets: SalaryBucket[] }>('/stats/salary');
}
