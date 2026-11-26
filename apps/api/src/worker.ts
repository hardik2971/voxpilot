import { config } from './config';
import { closeDb } from './db/client';
import { logger } from './lib/logger';
import { startWorkers, stopWorkers } from './engine';
// Provider webhook module registers the recording fetch job.
import './modules/provider-webhooks';

/**
 * Standalone worker process (queue consumers + campaign scheduler + maintenance).
 * Use with managed PostgreSQL and RUN_WORKER_IN_PROCESS=false on the API.
 */
if (config.usePglite) {
  logger.error('The standalone worker requires PostgreSQL (DATABASE_URL). With embedded PGlite the worker runs inside the API process.');
  process.exit(1);
}
startWorkers();
logger.info('VoxPilot worker started');

const shutdown = async () => {
  await stopWorkers();
  await closeDb();
  process.exit(0);
};
process.on('SIGINT', () => void shutdown());
process.on('SIGTERM', () => void shutdown());
