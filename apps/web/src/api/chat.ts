/** HR 聊天记录与话术建议接口。 */

import type { ChatAnalysis, ChatMessage, ChatReplyResult } from '@gap/shared';
import { get, post, request } from './client';

export function fetchChatMessages(jobId: number): Promise<ChatMessage[]> {
  return get<ChatMessage[]>(`/chat/messages?jobId=${jobId}`);
}

export function addChatMessage(
  jobId: number,
  role: 'hr' | 'me',
  content: string,
): Promise<ChatMessage> {
  return post<ChatMessage>('/chat/messages', { jobId, role, content });
}

export function deleteChatMessage(id: number): Promise<{ deleted: boolean }> {
  return request<{ deleted: boolean }>(`/chat/messages/${id}`, { method: 'DELETE' });
}

export function analyzeChat(jobId: number): Promise<ChatAnalysis> {
  return post<ChatAnalysis>('/chat/analyze', { jobId });
}

export function generateChatReply(
  message: string,
  jobId?: number | null,
  history?: Array<{ role: 'hr' | 'me'; content: string }>,
): Promise<ChatReplyResult> {
  return post<ChatReplyResult>('/chat/reply', { message, jobId: jobId ?? null, history });
}
