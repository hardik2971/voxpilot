import fs from 'node:fs';
import path from 'node:path';
import { eq } from 'drizzle-orm';
import { bulkContactOptionsSchema } from '@voxpilot/shared';
import { config } from '../config';
import { db } from '../db/client';
import { contactImports, platformSettings, recordings } from '../db/schema';
import { logger } from '../lib/logger';
import { registerJob } from '../queue/queue';
import { addTotals, emptyTotals, upsertContacts, type UpsertTotals } from '../services/contact-upsert';
import { deleteObject, driverFor, getObject, localDriver } from '../services/storage';

// ---------------------------------------------------------------- async contact import (public API)

const IMPORT_CHUNK = 500;

/** Processes an API import job in chunks; resumable (restarts continue from processedRows). */
export async function runContactImportJob(importId: string) {
  const [imp] = await db.select().from(contactImports).where(eq(contactImports.id, importId));
  if (!imp || imp.status === 'completed' || imp.status === 'failed' || !imp.payloadKey) return;
  await db.update(contactImports).set({ status: 'processing', startedAt: imp.startedAt ?? new Date() }).where(eq(contactImports.id, imp.id));
  try {
    const rows = JSON.parse((await getObject(imp.payloadKey)).toString('utf8')) as unknown[];
    const opts = bulkContactOptionsSchema.parse({ ...(imp.options ?? {}), dryRun: false });
    let totals: UpsertTotals = { ...emptyTotals(), ...(imp.totals as Partial<UpsertTotals>) };
    const issues = [...(imp.issues ?? [])];
    for (let start = imp.processedRows; start < rows.length; start += IMPORT_CHUNK) {
      const part = rows.slice(start, start + IMPORT_CHUNK);
      const r = await upsertContacts(imp.tenantId, part, opts, { userId: imp.createdBy, indexOffset: start, sourceLabel: `API import: ${imp.fileName}` });
      totals = addTotals(totals, r.totals);
      for (const row of r.results) {
        if (row.status === 'error' && issues.length < 1000) issues.push({ row: row.index + 1, reason: row.errors?.map((e) => `${e.field}: ${e.message}`).join('; ') ?? 'Invalid row' });
      }
      await db.update(contactImports).set({ processedRows: start + part.length, totals: totals as any, issues }).where(eq(contactImports.id, imp.id));
    }
    await db.update(contactImports).set({ status: 'completed', completedAt: new Date(), processedRows: rows.length }).where(eq(contactImports.id, imp.id));
    await deleteObject(imp.payloadKey).catch(() => undefined);
  } catch (err) {
    logger.warn({ err: (err as Error).message, importId }, 'contact import job failed');
    await db.update(contactImports).set({ status: 'failed', error: (err as Error).message.slice(0, 500), completedAt: new Date() }).where(eq(contactImports.id, imp.id));
  }
}

registerJob('contacts.import_job', 'contacts', async (d: { importId: string }) => runContactImportJob(d.importId));

// ---------------------------------------------------------------- local → bucket migration

export interface MigrationStatus {
  status: 'running' | 'completed' | 'failed';
  tenantId: string | null;
  startedAt: string;
  finishedAt?: string;
  scanned: number;
  migrated: number;
  skipped: number;
  failed: number;
  bytes: number;
  errors: string[];
}

export const migrationStatusKey = (tenantId: string | null) => (tenantId ? `storage_migration:${tenantId}` : 'storage_migration');

async function saveStatus(s: MigrationStatus) {
  const key = migrationStatusKey(s.tenantId);
  await db.insert(platformSettings).values({ key, value: s }).onConflictDoUpdate({ target: platformSettings.key, set: { value: s, updatedAt: new Date() } });
}

export async function readMigrationStatus(tenantId: string | null): Promise<MigrationStatus | null> {
  const [row] = await db.select().from(platformSettings).where(eq(platformSettings.key, migrationStatusKey(tenantId)));
  return (row?.value as MigrationStatus) ?? null;
}

async function* walk(dir: string, base: string): AsyncGenerator<string> {
  let entries: fs.Dirent[];
  try {
    entries = await fs.promises.readdir(dir, { withFileTypes: true });
  } catch {
    return;
  }
  for (const e of entries) {
    const full = path.join(dir, e.name);
    if (e.isDirectory()) yield* walk(full, base);
    else if (e.isFile()) yield path.relative(base, full).split(path.sep).join('/');
  }
}

const MIME: Record<string, string> = { wav: 'audio/wav', mp3: 'audio/mpeg', pdf: 'application/pdf', json: 'application/json', txt: 'text/plain', png: 'image/png', jpg: 'image/jpeg', jpeg: 'image/jpeg', svg: 'image/svg+xml', webp: 'image/webp', ico: 'image/x-icon', docx: 'application/vnd.openxmlformats-officedocument.wordprocessingml.document' };

/**
 * Moves files from the local private directory to the bucket each key now maps to (platform or
 * workspace bucket). Each object is uploaded, verified with HEAD, then removed locally; recording
 * rows are tagged with their new backend. Safe to re-run: already-moved files are no longer local.
 */
export async function migrateLocalObjects(opts: { tenantId?: string | null } = {}): Promise<MigrationStatus> {
  const tenantId = opts.tenantId ?? null;
  const status: MigrationStatus = { status: 'running', tenantId, startedAt: new Date().toISOString(), scanned: 0, migrated: 0, skipped: 0, failed: 0, bytes: 0, errors: [] };
  await saveStatus(status);
  const root = tenantId ? path.join(config.storageDir, 'tenants', tenantId) : config.storageDir;
  try {
    for await (const rel of walk(root, config.storageDir)) {
      if (!/^[a-zA-Z0-9/_\-.]+$/.test(rel) || rel.startsWith('healthchecks/')) continue;
      status.scanned++;
      const target = await driverFor(rel);
      if (target.kind === 'local') {
        status.skipped++;
        continue;
      }
      try {
        const buf = await localDriver.get(rel);
        await target.put(rel, buf, MIME[rel.split('.').pop()!.toLowerCase()] ?? 'application/octet-stream');
        if (!(await target.exists(rel))) throw new Error('uploaded object not found on verification');
        await localDriver.delete(rel);
        await db
          .update(recordings)
          .set({ storageBackend: target.backend })
          .where(eq(recordings.storageKey, rel));
        status.migrated++;
        status.bytes += buf.byteLength;
      } catch (err) {
        status.failed++;
        if (status.errors.length < 20) status.errors.push(`${rel}: ${(err as Error).message}`.slice(0, 300));
      }
      if (status.scanned % 50 === 0) await saveStatus(status);
    }
    status.status = 'completed';
  } catch (err) {
    status.status = 'failed';
    status.errors.push((err as Error).message);
  }
  status.finishedAt = new Date().toISOString();
  await saveStatus(status);
  logger.info({ tenantId, migrated: status.migrated, failed: status.failed }, 'storage migration finished');
  return status;
}

registerJob('storage.migrate_local', 'storage', async (d: { tenantId?: string | null }) => {
  await migrateLocalObjects({ tenantId: d.tenantId ?? null });
});
