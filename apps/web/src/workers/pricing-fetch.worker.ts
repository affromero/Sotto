import type { Job } from 'bullmq';
import type { FetchPricingPayload } from '@/lib/queue';

// Older deployments can leave durable v1 jobs pending. Acknowledge them
// without requesting rates or writing to the historical snapshot table.
export async function processPricingFetch(job: Job<FetchPricingPayload>): Promise<void> {
  await job.updateProgress(100);
}
