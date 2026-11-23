/**
 * 黑名单规则接口。
 */

import type { BlacklistRule } from '@gap/shared';
import { get, post, request } from './client';

export function fetchBlacklist(): Promise<BlacklistRule[]> {
  return get<BlacklistRule[]>('/blacklist/rules');
}

export function addBlacklistRule(type: 'company' | 'keyword', value: string): Promise<BlacklistRule> {
  return post<BlacklistRule>('/blacklist/rules', { type, value });
}

export function toggleBlacklistRule(id: number): Promise<BlacklistRule> {
  return post<BlacklistRule>(`/blacklist/rules/${id}/toggle`, {});
}

export function deleteBlacklistRule(id: number): Promise<{ id: number; deleted: boolean }> {
  return request<{ id: number; deleted: boolean }>(`/blacklist/rules/${id}`, { method: 'DELETE' });
}
