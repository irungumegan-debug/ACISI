import { Worker } from 'bullmq';
import { redisQueueConnection } from '../../config/redis';
import { logger } from '../../utils/logger';
import { deliverQueued, QMS_WEBHOOK_QUEUE, QmsWebhookJobData } from '../../qms/integration/webhooks';

/** Sends queued ACISI QMS webhooks to hospitals' systems (src/qms/integration/webhooks.ts). */
export function startQmsWebhookWorker(): Worker<QmsWebhookJobData> {
  const worker = new Worker<QmsWebhookJobData>(
    QMS_WEBHOOK_QUEUE,
    async (job) => {
      const attempts = job.opts.attempts ?? 1;
      await deliverQueued(job.data, job.attemptsMade + 1 >= attempts);
    },
    { connection: redisQueueConnection, concurrency: 4 },
  );
  worker.on('failed', (job, err) => logger.warn({ webhookId: job?.data.webhookId, attempt: job?.attemptsMade, reason: err.message }, 'QMS webhook delivery failed'));
  return worker;
}
