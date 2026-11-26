/** HR 聊天回复建议接口。 */

import type { ChatReplyResult } from '@gap/shared';
import { post } from './client';

export function generateChatReply(
  message: string,
  jobId?: number | null,
): Promise<ChatReplyResult> {
  return post<ChatReplyResult>('/chat/reply', { message, jobId: jobId ?? null });
}
