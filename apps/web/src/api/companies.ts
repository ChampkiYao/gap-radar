/** 公司聚合接口。 */

import type { CompanyDetail, CompanySummary } from '@gap/shared';
import { get } from './client';

export function fetchCompanies(q = ''): Promise<CompanySummary[]> {
  const query = q.trim() ? `?q=${encodeURIComponent(q.trim())}` : '';
  return get<CompanySummary[]>(`/companies${query}`);
}

export function fetchCompanyDetail(name: string): Promise<CompanyDetail> {
  return get<CompanyDetail>(`/companies/${encodeURIComponent(name)}`);
}
