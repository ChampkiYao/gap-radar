/** 档案材料库接口。 */

import type { Material, MaterialKind } from '@gap/shared';
import { get, post, request } from './client';

export function fetchMaterials(): Promise<Material[]> {
  return get<Material[]>('/materials');
}

export interface MaterialUpload {
  kind: MaterialKind;
  title: string;
  fileName: string;
  mime: string;
  note: string;
  dataBase64: string;
}

export function uploadMaterial(payload: MaterialUpload): Promise<Material> {
  return post<Material>('/materials', payload);
}

export function deleteMaterial(id: number): Promise<{ deleted: boolean }> {
  return request<{ deleted: boolean }>(`/materials/${id}`, { method: 'DELETE' });
}
