/**
 * PM2 process file. API and worker are separate processes from the same build.
 *
 * With embedded PGlite (no DATABASE_URL) run only the API — the worker runs in-process:
 *   pm2 start ecosystem.config.cjs --only voxpilot-api
 * With PostgreSQL (recommended for production):
 *   pm2 start ecosystem.config.cjs
 */
module.exports = {
  apps: [
    {
      name: 'voxpilot-api',
      cwd: './apps/api',
      script: 'dist/index.js',
      instances: 1,
      exec_mode: 'fork',
      max_memory_restart: '1G',
      kill_timeout: 20000,
      env: { NODE_ENV: 'production', SERVE_WEB: 'true', RUN_WORKER_IN_PROCESS: 'false' },
    },
    {
      name: 'voxpilot-worker',
      cwd: './apps/api',
      script: 'dist/worker.js',
      instances: 1,
      exec_mode: 'fork',
      max_memory_restart: '1G',
      kill_timeout: 30000,
      env: { NODE_ENV: 'production' },
    },
  ],
};
