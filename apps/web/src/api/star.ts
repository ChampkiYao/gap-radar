/** STAR 案例库接口。 */

import type { StarStory } from '@gap/shared';
import { get, post, request } from './client';

export type StarStoryPayload = Omit<StarStory, 'id' | 'createdAt'>;

export function fetchStarStories(): Promise<StarStory[]> {
  return get<StarStory[]>('/star-stories');
}

export function createStarStory(payload: StarStoryPayload): Promise<StarStory> {
  return post<StarStory>('/star-stories', payload);
}

export function updateStarStory(id: number, payload: StarStoryPayload): Promise<StarStory> {
  return request<StarStory>(`/star-stories/${id}`, {
    method: 'PUT',
    body: JSON.stringify(payload),
  });
}

export function deleteStarStory(id: number): Promise<{ deleted: boolean }> {
  return request<{ deleted: boolean }>(`/star-stories/${id}`, { method: 'DELETE' });
}
