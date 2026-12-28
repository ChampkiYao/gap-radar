/**
 * 采集任务接口封装。
 */

import type { CrawlFilters, CrawlLoginStatus, CrawlLog, CrawlMode, CrawlTask } from '@gap/shared';
import { get, post } from './client';

/** 新建并开始采集。 */
export function createCrawlTask(input: {
  keyword: string;
  mode?: CrawlMode;
  expectId?: string;
  expectName?: string;
  city: string;
  maxPages: number;
  filters?: CrawlFilters;
}): Promise<CrawlTask> {
  return post<CrawlTask>('/crawl/tasks', input);
}

/** BOSS 账号里的一条求职期望（推荐页按它推荐）。 */
export interface CrawlExpect {
  id: string;
  name: string;
}

/** 当前 BOSS 账号的求职期望列表。 */
export function fetchCrawlExpects(): Promise<CrawlExpect[]> {
  return get<CrawlExpect[]>('/crawl/expects');
}

/** 最近的任务列表。 */
export function fetchCrawlTasks(): Promise<CrawlTask[]> {
  return get<CrawlTask[]>('/crawl/tasks');
}

/** 单个任务状态（轮询用）。 */
export function fetchCrawlTask(id: string): Promise<CrawlTask> {
  return get<CrawlTask>(`/crawl/tasks/${id}`);
}

/** 暂停。 */
export function pauseCrawlTask(id: string): Promise<CrawlTask> {
  return post<CrawlTask>(`/crawl/tasks/${id}/pause`, {});
}

/** 续爬。 */
export function resumeCrawlTask(id: string): Promise<CrawlTask> {
  return post<CrawlTask>(`/crawl/tasks/${id}/resume`, {});
}

/** 增量日志（after 传上次最大 id）。 */
export function fetchCrawlLogs(id: string, after = 0): Promise<{ items: CrawlLog[] }> {
  return get<{ items: CrawlLog[] }>(`/crawl/tasks/${id}/logs?after=${after}`);
}

/** 兜底：关掉采集用的浏览器窗口（任务记录保留）。 */
export function closeCrawlBrowser(): Promise<{ closed: boolean }> {
  return post<{ closed: boolean }>('/crawl/browser/close', {});
}

/** 登录状态。 */
export function fetchCrawlSession(): Promise<CrawlLoginStatus> {
  return get<CrawlLoginStatus>('/crawl/session');
}

/** 打开登录窗口（会导航到登录页）。 */
export function openCrawlLogin(): Promise<CrawlLoginStatus> {
  return post<CrawlLoginStatus>('/crawl/session/open', {});
}

/** 验证登录（读实时 cookie）。 */
export function verifyCrawlLogin(): Promise<CrawlLoginStatus> {
  return post<CrawlLoginStatus>('/crawl/session/verify', {});
}

/** 页面内扫码登录：开始。 */
export interface QrLoginStart {
  qrId: string;
  imageDataUrl: string;
  expiresIn: number;
}

export type QrLoginStatus = 'waiting' | 'scanned' | 'confirmed' | 'expired' | 'failed';

export function startQrLogin(): Promise<QrLoginStart> {
  return post<QrLoginStart>('/crawl/qr/start', {});
}

/** 页面内扫码登录：轮询。 */
export function pollQrLogin(): Promise<{ status: QrLoginStatus; message?: string }> {
  return get<{ status: QrLoginStatus; message?: string }>('/crawl/qr/poll');
}

/** 退出登录：关窗口并清空本地 profile。 */
export function logoutCrawlSession(): Promise<{ cleared: boolean; profileDir: string }> {
  return post<{ cleared: boolean; profileDir: string }>('/crawl/session/logout', {});
}

/** 用采集浏览器（带登录态）打开 BOSS 链接。 */
export function openUrlInCrawlBrowser(url: string): Promise<{ url: string; loggedIn: boolean }> {
  return post<{ url: string; loggedIn: boolean }>('/crawl/open-url', { url });
}
