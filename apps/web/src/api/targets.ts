/** 目标公司接口。 */

import type { TargetCompany } from '@gap/shared';
import { get, post, request } from './client';

export function fetchTargetCompanies(): Promise<TargetCompany[]> {
  return get<TargetCompany[]>('/target-companies');
}

export function addTargetCompany(name: string, note = ''): Promise<TargetCompany> {
  return post<TargetCompany>('/target-companies', { name, note });
}

export function removeTargetCompany(name: string): Promise<{ deleted: boolean }> {
  return request<{ deleted: boolean }>(`/target-companies/${encodeURIComponent(name)}`, {
    method: 'DELETE',
  });
}
