import { config } from './config';
import { createApp } from './app';
import { closeDb } from './db/client';
import { runMigrations } from './db/migrate';
import { logger } from './lib/logger';
import { startWorkers, stopWorkers } from './engine';
import { ensureBaseData } from './db/seed/base';
import { attachRealtime } from './providers/realtime';

async function main() {
  // Embedded PGlite applies migrations automatically; managed Postgres uses `npm run db:migrate`.
  if (config.usePglite) await runMigrations();
  await ensureBaseData();
  const app = createApp();
  const server = app.listen(config.port, () => {
    logger.info(`🚀 VoxPilot API listening on http://localhost:${config.port}  (db: ${config.usePglite ? 'embedded PGlite' : 'PostgreSQL'}, simulator: ${config.callSimulator ? 'on' : 'off'})`);
  });
  attachRealtime(server);
  if (config.runWorkerInProcess) startWorkers();

  const shutdown = async (signal: string) => {
    logger.info({ signal }, 'shutting down gracefully');
    server.close();
    await stopWorkers();
    await closeDb();
    process.exit(0);
  };
  process.on('SIGINT', () => void shutdown('SIGINT'));
  process.on('SIGTERM', () => void shutdown('SIGTERM'));
}

main().catch((err) => {
  logger.fatal({ err }, 'failed to start');
  process.exit(1);
});
