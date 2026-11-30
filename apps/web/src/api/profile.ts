/** 结构化档案接口。 */

import type { ProfileSnapshot } from '@gap/shared';
import { get, post } from './client';

export function fetchProfile(): Promise<ProfileSnapshot | null> {
  return get<ProfileSnapshot | null>('/profile');
}

export function generateProfile(): Promise<ProfileSnapshot> {
  return post<ProfileSnapshot>('/profile/analyze', {});
}
