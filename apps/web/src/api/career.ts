/** 转岗路径接口。 */

import type { CareerPath, CareerRole } from '@gap/shared';
import { get } from './client';

export function fetchCareerRoles(): Promise<CareerRole[]> {
  return get<CareerRole[]>('/career/roles');
}

export function fetchCareerPath(keyword: string): Promise<CareerPath> {
  return get<CareerPath>(`/career/path?keyword=${encodeURIComponent(keyword)}`);
}
