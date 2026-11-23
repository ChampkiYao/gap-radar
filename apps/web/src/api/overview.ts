/**
 * 概览统计接口。
 */

import type { OverviewData } from '@gap/shared';
import { get } from './client';

export function fetchOverview(): Promise<OverviewData> {
  return get<OverviewData>('/overview');
}
