import fs from 'node:fs';
import { drizzle as drizzleNodePg, type NodePgDatabase } from 'drizzle-orm/node-postgres';
import { drizzle as drizzlePglite } from 'drizzle-orm/pglite';
import { PGlite } from '@electric-sql/pglite';
import { vector } from '@electric-sql/pglite/vector';
import pg from 'pg';
import { config } from '../config';
import * as schema from './schema';

export type Database = NodePgDatabase<typeof schema>;
export type Tx = Parameters<Parameters<Database['transaction']>[0]>[0];
/** Anything that can run queries: the root db or a transaction. */
export type DbOrTx = Database | Tx;

let pglite: PGlite | null = null;
let pool: pg.Pool | null = null;

function create(): Database {
  if (config.usePglite) {
    const dataDir = config.isTest ? undefined : config.pgliteDir;
    if (dataDir) fs.mkdirSync(dataDir, { recursive: true });
    // Note: an `undefined` dataDir skips extension loading in PGlite; use the explicit in-memory scheme.
    pglite = new PGlite(dataDir ?? 'memory://', { extensions: { vector } });
    return drizzlePglite(pglite, { schema }) as unknown as Database;
  }
  pool = new pg.Pool({ connectionString: config.DATABASE_URL, max: config.DB_POOL_MAX });
  return drizzleNodePg(pool, { schema });
}

export const db: Database = create();
export { schema };

export const dbDriver = config.usePglite ? 'pglite' : 'postgres';

export async function pingDb(): Promise<boolean> {
  try {
    if (pglite) await pglite.query('select 1');
    else await pool!.query('select 1');
    return true;
  } catch {
    return false;
  }
}

export async function closeDb(): Promise<void> {
  if (pglite) await pglite.close();
  if (pool) await pool.end();
}

/** Run raw SQL (used by migrations and maintenance scripts). */
export async function execRaw(sqlText: string): Promise<void> {
  if (pglite) await pglite.exec(sqlText);
  else await pool!.query(sqlText);
}
