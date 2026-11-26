import fs from 'node:fs';
import { config } from '../config';

/**
 * Development only: wipes the database (and private storage) so `npm run db:seed` starts fresh.
 * Refuses to run in production.
 */
async function main() {
  if (config.isProd) throw new Error('db:reset is disabled in production');
  if (config.usePglite) {
    fs.rmSync(config.pgliteDir, { recursive: true, force: true });
    console.log(`✔ Removed embedded database at ${config.pgliteDir}`);
  } else {
    const pg = await import('pg');
    const client = new pg.default.Client({ connectionString: config.DATABASE_URL });
    await client.connect();
    await client.query('DROP SCHEMA IF EXISTS public CASCADE; CREATE SCHEMA public; DROP SCHEMA IF EXISTS drizzle CASCADE;');
    await client.end();
    console.log('✔ Dropped and recreated the public schema');
  }
  fs.rmSync(config.storageDir, { recursive: true, force: true });
  console.log('✔ Cleared private storage. Now run: npm run db:migrate && npm run db:seed');
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
