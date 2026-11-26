// Importing these modules registers their job handlers with the queue.
import './knowledge';
import './post-call';
import './dialer';
import './simulator';
import './automation';
import './hooks';
import './features';
import './devapi-jobs';
import './crawler';
import { config } from '../config';
import { logger } from '../lib/logger';
import { startQueueWorker, stopQueueWorker } from '../queue/queue';
import { schedulerTick } from './dialer';
import { runMaintenance } from './maintenance';
import { runIntervalTasks } from './hooks';

let timers: NodeJS.Timeout[] = [];

/** Starts the queue consumers, campaign scheduler and maintenance loops. */
export function startWorkers() {
  startQueueWorker({ concurrency: config.WORKER_CONCURRENCY, pollMs: 700 });
  let ticking = false;
  timers.push(
    setInterval(async () => {
      if (ticking) return;
      ticking = true;
      try {
        await schedulerTick();
      } catch (err) {
        logger.error({ err }, 'scheduler tick failed');
      } finally {
        ticking = false;
      }
    }, 3000),
  );
  timers.push(setInterval(() => void runMaintenance(), 10 * 60_000));
  timers.push(setInterval(() => void runIntervalTasks(), 5000));
  setTimeout(() => void runMaintenance(), 15_000);
  logger.info('campaign scheduler and maintenance loops started');
}

export async function stopWorkers() {
  timers.forEach(clearInterval);
  timers = [];
  await stopQueueWorker();
}
