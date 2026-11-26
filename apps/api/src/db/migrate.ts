import path from 'node:path';
import { migrate as migratePglite } from 'drizzle-orm/pglite/migrator';
import { migrate as migrateNodePg } from 'drizzle-orm/node-postgres/migrator';
import { API_DIR, config } from '../config';
import { closeDb, db, execRaw } from './client';

export async function runMigrations() {
  // Extensions must exist before tables that use them.
  await execRaw('CREATE EXTENSION IF NOT EXISTS vector;');
  await execRaw('CREATE EXTENSION IF NOT EXISTS pgcrypto;').catch(() => undefined);
  const migrationsFolder = path.join(API_DIR, 'drizzle');
  if (config.usePglite) await migratePglite(db as any, { migrationsFolder });
  else await migrateNodePg(db as any, { migrationsFolder });
}

const isMain = process.argv[1] && /migrate\.(ts|js)$/.test(process.argv[1]);
if (isMain) {
  runMigrations()
    .then(async () => {
      console.log(`✔ Migrations applied (${config.usePglite ? 'embedded PGlite at ' + config.pgliteDir : 'PostgreSQL'})`);
      await closeDb();
      process.exit(0);
    })
    .catch(async (err) => {
      console.error('Migration failed:', err);
      await closeDb().catch(() => undefined);
      process.exit(1);
    });
}
