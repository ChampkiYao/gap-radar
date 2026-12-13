/** 公司聚合接口。 */

import type { CompanyDetail, CompanySummary } from '@gap/shared';
import { get, request } from './client';

export function fetchCompanies(q = ''): Promise<CompanySummary[]> {
  const query = q.trim() ? `?q=${encodeURIComponent(q.trim())}` : '';
  return get<CompanySummary[]>(`/companies${query}`);
}

export function fetchCompanyDetail(name: string): Promise<CompanyDetail> {
  return get<CompanyDetail>(`/companies/${encodeURIComponent(name)}`);
}

/** 人工外包标记。 */
export interface OutsourcingFlag {
  company: string;
  outsourcing: boolean;
  updatedAt: string;
}

export function fetchOutsourcingFlags(): Promise<OutsourcingFlag[]> {
  return get<OutsourcingFlag[]>('/companies/outsourcing-flags');
}

/** 设置/清除公司外包标记；null = 恢复关键词自动判断。 */
export function setOutsourcingFlag(
  company: string,
  outsourcing: boolean | null,
): Promise<OutsourcingFlag | null> {
  return request<OutsourcingFlag | null>('/companies/outsourcing-flags', {
    method: 'PUT',
    body: JSON.stringify({ company, outsourcing }),
  });
}
