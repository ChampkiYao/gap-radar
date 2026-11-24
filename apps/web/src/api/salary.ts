/** 薪资基准接口。 */

import type { SalaryBenchmark } from '@gap/shared';
import { get } from './client';

export function fetchSalaryBenchmark(keyword: string, city: string): Promise<SalaryBenchmark> {
  const params = new URLSearchParams({ keyword, city });
  return get<SalaryBenchmark>(`/salary/benchmark?${params.toString()}`);
}
