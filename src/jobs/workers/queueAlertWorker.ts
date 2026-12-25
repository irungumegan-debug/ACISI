import { Worker } from 'bullmq';
import { redisQueueConnection } from '../../config/redis';
import { logger } from '../../utils/logger';
import { QueueAlertJobData } from '../queue';
import { sendNearlyNextSms } from '../../services/queueStatusService';
import { sweepQms } from '../../qms/jobs';
import { recordQueueSweep } from '../../health/readiness';

/** Once a minute: "you're nearly next" SMS to waiting patients (services/queueStatusService.ts), and the ACISI QMS sweep (qms/jobs.ts). */
export function startQueueAlertWorker(): Worker<QueueAlertJobData> {
  return new Worker<QueueAlertJobData>(
    'queue-alerts',
    async () => {
      const result = await sendNearlyNextSms();
      if (result.sent + result.skipped > 0) logger.info(result, 'Nearly-next SMS sweep');
      // ACISI QMS: nearly-next and call-reminder SMS, line-stuck and long-wait alerts.
      try {
        const qms = await sweepQms();
        if (qms.nearlyNext + qms.reminders + qms.alerts > 0) logger.info(qms, 'QMS sweep');
      } catch (err) {
        logger.error({ err }, 'QMS sweep failed');
        return;
      }
      // Heartbeat for /readyz: the uptime monitor alerts when this stops.
      await recordQueueSweep().catch((err) => logger.error({ err }, 'Could not record the queue sweep heartbeat'));
    },
    { connection: redisQueueConnection },
  );
}
