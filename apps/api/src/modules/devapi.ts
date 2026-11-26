import crypto from 'node:crypto';
import { Router } from 'express';
import { and, desc, eq } from 'drizzle-orm';
import { bulkContactBatchSchema, contactImportJobSchema, CONTACT_IMPORT_JOB_MAX_ROWS } from '@voxpilot/shared';
import { db } from '../db/client';
import { contactImports } from '../db/schema';
import { badRequest, notFound } from '../lib/errors';
import { requirePermission, requireTenant, tid } from '../middleware/auth';
import { parse } from '../middleware/http';
import { enqueue } from '../queue/queue';
import { audit } from '../services/audit';
import { csvToRows, upsertContacts } from '../services/contact-upsert';
import { withIdempotency } from '../services/idempotency';
import { putObject } from '../services/storage';

/**
 * Developer API: bulk contact upsert (JSON batch, up to 1,000 rows per request) and async import
 * jobs (CSV or JSON, up to 50,000 rows) with a status endpoint. Scope: contacts:write / contacts:read.
 * A batch counts as one request against the per-key rate limit.
 */
export const devApiRouter = Router();
devApiRouter.use(requireTenant);

const sourceLabel = (req: import('express').Request) => (req.auth?.apiKeyId ? `API (${req.auth.name ?? 'key'})` : 'Bulk API');

devApiRouter.post('/contacts/batch', requirePermission('contacts.manage'), async (req, res) => {
  const input = parse(bulkContactBatchSchema, req.body);
  await withIdempotency(req, res, 'contacts.batch', async () => {
    const { contacts: rows, ...opts } = input;
    const r = await upsertContacts(tid(req), rows, opts, { userId: req.auth!.userId, sourceLabel: sourceLabel(req) });
    if (!opts.dryRun) await audit(req, 'contacts.bulk_upserted', { type: 'contact', id: null }, { ...r.totals, apiKeyId: req.auth!.apiKeyId ?? null });
    return { status: 200, body: { dryRun: opts.dryRun, totals: r.totals, results: r.results } };
  });
});

devApiRouter.post('/contacts/import-jobs', requirePermission('contacts.manage'), async (req, res) => {
  const input = parse(contactImportJobSchema, req.body);
  await withIdempotency(req, res, 'contacts.import_job', async () => {
    let rows: unknown[];
    let mapping: Record<string, string> = {};
    if (input.format === 'csv') {
      if (!input.csv) throw badRequest('csv is required when format is "csv"');
      const parsed = csvToRows(input.csv, input.mapping);
      if (!Object.values(parsed.mapping).length || !parsed.mapping.phone) throw badRequest('Could not find a phone column. Add a "phone" header or send a mapping such as {"phone": "Mobile"}.');
      rows = parsed.rows;
      mapping = parsed.mapping;
    } else {
      if (!input.contacts) throw badRequest('contacts is required when format is "json"');
      rows = input.contacts;
    }
    if (!rows.length) throw badRequest('The import has no rows');
    if (rows.length > CONTACT_IMPORT_JOB_MAX_ROWS) throw badRequest(`Import up to ${CONTACT_IMPORT_JOB_MAX_ROWS.toLocaleString('en-US')} rows per job`);
    const tenantId = tid(req);
    const id = crypto.randomUUID();
    const payloadKey = `tenants/${tenantId}/imports/${id}.json`;
    await putObject(payloadKey, JSON.stringify(rows), { contentType: 'application/json' });
    const { format, fileName, contacts: _c, csv: _csv, mapping: _m, ...opts } = input;
    const [imp] = await db
      .insert(contactImports)
      .values({ id, tenantId, fileName, status: 'queued', source: 'api', apiKeyId: req.auth!.apiKeyId ?? null, options: { ...opts, format }, mapping, payloadKey, totalRows: rows.length, createdBy: req.auth!.userId })
      .returning();
    await enqueue('contacts.import_job', { importId: id }, { tenantId, dedupeKey: `contact-import:${id}`, maxAttempts: 3 });
    await audit(req, 'contacts.import_job_created', { type: 'contact_import', id }, { rows: rows.length, format, apiKeyId: req.auth!.apiKeyId ?? null });
    return { status: 202, body: { ...publicJob(imp!), statusUrl: `/api/v1/contacts/import-jobs/${id}` } };
  });
});

function publicJob(j: typeof contactImports.$inferSelect) {
  const pct = j.totalRows ? Math.round((j.processedRows / j.totalRows) * 100) : j.status === 'completed' ? 100 : 0;
  return {
    id: j.id,
    status: j.status,
    source: j.source,
    fileName: j.fileName,
    totalRows: j.totalRows,
    processedRows: j.processedRows,
    progressPercent: pct,
    totals: j.totals,
    errorCount: j.issues.length,
    error: j.error,
    options: j.options,
    createdAt: j.createdAt,
    startedAt: j.startedAt,
    completedAt: j.completedAt,
  };
}

devApiRouter.get('/contacts/import-jobs', requirePermission('contacts.view'), async (req, res) => {
  const rows = await db.select().from(contactImports).where(and(eq(contactImports.tenantId, tid(req)), eq(contactImports.source, 'api'))).orderBy(desc(contactImports.createdAt)).limit(50);
  res.json({ items: rows.map(publicJob) });
});

devApiRouter.get('/contacts/import-jobs/:id', requirePermission('contacts.view'), async (req, res) => {
  const [j] = await db.select().from(contactImports).where(and(eq(contactImports.id, String(req.params.id)), eq(contactImports.tenantId, tid(req))));
  if (!j) throw notFound('Import job');
  res.json({ ...publicJob(j), errors: j.issues.slice(0, 1000) });
});
