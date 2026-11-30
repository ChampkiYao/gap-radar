/** ATS 模拟检测接口。 */

import type { AtsReport } from '@gap/shared';
import { get } from './client';

export function fetchAtsReport(jobId: number, resumeId: string): Promise<AtsReport> {
  return get<AtsReport>(`/jobs/${jobId}/ats?resumeId=${encodeURIComponent(resumeId)}`);
}
