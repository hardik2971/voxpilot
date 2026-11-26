import { Router } from 'express';
import { count, eq, isNotNull, and, isNull } from 'drizzle-orm';
import { STORAGE_PROVIDER_LABELS, tenantStorageInputSchema } from '@voxpilot/shared';
import { db } from '../db/client';
import { recordings, tenantStorageSettings } from '../db/schema';
import { decryptJson, encryptJson, secretHint } from '../lib/crypto';
import { badRequest, notFound } from '../lib/errors';
import { SsrfError } from '../lib/ssrf';
import { requirePermission, requirePlatform, requireTenant, tid } from '../middleware/auth';
import { parse } from '../middleware/http';
import { enqueue } from '../queue/queue';
import { audit } from '../services/audit';
import { invalidateTenantStorage, platformDriver, probeDriver, s3Driver, storageStatus, tenantEndpointGuard, tenantS3Client, type TenantS3Credentials } from '../services/storage';
import { readMigrationStatus } from '../engine/devapi-jobs';

/** Workspace "bring your own bucket" settings: /tenants/current/storage (tenant.manage). */
export const tenantStorageRouter = Router();
tenantStorageRouter.use(requireTenant);

type Row = typeof tenantStorageSettings.$inferSelect;

function publicSettings(r: Row | undefined) {
  if (!r) return null;
  return {
    enabled: r.enabled,
    provider: r.provider,
    endpoint: r.endpoint,
    region: r.region,
    bucket: r.bucket,
    prefix: r.prefix,
    forcePathStyle: r.forcePathStyle,
    hasCredentials: !!r.credentialsEnc,
    accessKeyHint: r.accessKeyHint,
    lastTestedAt: r.lastTestedAt,
    lastTestOk: r.lastTestOk,
    lastTestError: r.lastTestError,
    updatedAt: r.updatedAt,
  };
}

async function loadRow(tenantId: string) {
  const [r] = await db.select().from(tenantStorageSettings).where(eq(tenantStorageSettings.tenantId, tenantId));
  return r;
}

async function guardEndpoint(endpoint: string, region: string) {
  try {
    await tenantEndpointGuard(endpoint || `https://s3.${region || 'us-east-1'}.amazonaws.com`);
  } catch (err) {
    throw badRequest(err instanceof SsrfError ? `Endpoint not allowed: ${err.message}` : 'Invalid endpoint');
  }
}

/** Probe a (possibly unsaved) configuration with a put → get → delete of a tiny object. */
async function probe(tenantId: string, cfg: { endpoint: string; region: string; bucket: string; prefix: string; forcePathStyle: boolean }, creds: TenantS3Credentials) {
  await guardEndpoint(cfg.endpoint, cfg.region);
  const driver = s3Driver(tenantS3Client(cfg, creds), 'tenant', 'test');
  return probeDriver(driver, `tenants/${tenantId}/healthchecks`);
}

tenantStorageRouter.get('/tenants/current/storage', requirePermission('tenant.manage'), async (req, res) => {
  const row = await loadRow(tid(req));
  const [recs] = await db.select({ n: count() }).from(recordings).where(and(eq(recordings.tenantId, tid(req)), isNull(recordings.deletedAt)));
  const [inTenant] = await db.select({ n: count() }).from(recordings).where(and(eq(recordings.tenantId, tid(req)), isNull(recordings.deletedAt), eq(recordings.storageBackend, 'tenant')));
  const platform = storageStatus();
  res.json({
    settings: publicSettings(row),
    platform: { driver: platform.driver, label: platform.driver === 'local' ? 'VoxPilot managed storage' : 'VoxPilot managed bucket' },
    providers: STORAGE_PROVIDER_LABELS,
    recordings: { total: recs?.n ?? 0, inWorkspaceBucket: inTenant?.n ?? 0 },
    migration: await readMigrationStatus(tid(req)),
  });
});

tenantStorageRouter.put('/tenants/current/storage', requirePermission('tenant.manage'), async (req, res) => {
  const input = parse(tenantStorageInputSchema, req.body);
  const tenantId = tid(req);
  const prev = await loadRow(tenantId);
  await guardEndpoint(input.endpoint, input.region);
  let credentialsEnc = prev?.credentialsEnc ?? null;
  let accessKeyHint = prev?.accessKeyHint ?? null;
  let creds: TenantS3Credentials | null = prev?.credentialsEnc ? decryptJson<TenantS3Credentials>(prev.credentialsEnc) : null;
  if (input.accessKeyId || input.secretAccessKey) {
    if (!input.accessKeyId || !input.secretAccessKey) throw badRequest('Enter both the access key id and the secret access key');
    creds = { accessKeyId: input.accessKeyId, secretAccessKey: input.secretAccessKey };
    credentialsEnc = encryptJson(creds);
    accessKeyHint = secretHint(input.accessKeyId);
  }
  let test: { ok: boolean; error?: string; latencyMs: number } | null = null;
  if (input.enabled) {
    // Never switch recordings to a bucket that does not work.
    if (!creds) throw badRequest('Add access keys before enabling the workspace bucket');
    test = await probe(tenantId, input, creds);
    if (!test.ok) throw badRequest(`Connection test failed: ${test.error}`, { test });
  }
  const values = {
    enabled: input.enabled,
    provider: input.provider,
    endpoint: input.endpoint,
    region: input.region,
    bucket: input.bucket,
    prefix: input.prefix,
    forcePathStyle: input.forcePathStyle,
    credentialsEnc,
    accessKeyHint,
    updatedBy: req.auth!.userId,
    updatedAt: new Date(),
    ...(test ? { lastTestedAt: new Date(), lastTestOk: test.ok, lastTestError: test.error ?? null } : {}),
  };
  const [row] = await db
    .insert(tenantStorageSettings)
    .values({ tenantId, ...values })
    .onConflictDoUpdate({ target: tenantStorageSettings.tenantId, set: values })
    .returning();
  invalidateTenantStorage(tenantId);
  await audit(req, 'storage.settings_updated', { type: 'tenant_storage', id: tenantId }, { enabled: input.enabled, provider: input.provider, bucket: input.bucket, credentialsChanged: !!input.accessKeyId });
  res.json({ settings: publicSettings(row), test });
});

/** Test connection: uses the body (unsaved form values; blank keys = stored keys) or the saved settings. */
tenantStorageRouter.post('/tenants/current/storage/test', requirePermission('tenant.manage'), async (req, res) => {
  const tenantId = tid(req);
  const prev = await loadRow(tenantId);
  const body = req.body && Object.keys(req.body).length ? parse(tenantStorageInputSchema, req.body) : null;
  const cfg = body ?? prev;
  if (!cfg) throw notFound('Storage settings');
  const creds = body?.accessKeyId && body.secretAccessKey ? { accessKeyId: body.accessKeyId, secretAccessKey: body.secretAccessKey } : prev?.credentialsEnc ? decryptJson<TenantS3Credentials>(prev.credentialsEnc) : null;
  if (!creds) throw badRequest('Enter the access key id and secret access key');
  const result = await probe(tenantId, cfg, creds);
  if (prev && !body) {
    await db.update(tenantStorageSettings).set({ lastTestedAt: new Date(), lastTestOk: result.ok, lastTestError: result.error ?? null }).where(eq(tenantStorageSettings.tenantId, tenantId));
  }
  await audit(req, 'storage.connection_tested', { type: 'tenant_storage', id: tenantId }, { ok: result.ok });
  res.json(result);
});

tenantStorageRouter.delete('/tenants/current/storage', requirePermission('tenant.manage'), async (req, res) => {
  const tenantId = tid(req);
  await db.delete(tenantStorageSettings).where(eq(tenantStorageSettings.tenantId, tenantId));
  invalidateTenantStorage(tenantId);
  await audit(req, 'storage.settings_removed', { type: 'tenant_storage', id: tenantId });
  res.json({ ok: true, note: 'New recordings use VoxPilot storage again. Files already in your bucket stay there and are no longer reachable from VoxPilot.' });
});

/** Move this workspace's files from VoxPilot local storage into its bucket (background job). */
tenantStorageRouter.post('/tenants/current/storage/migrate', requirePermission('tenant.manage'), async (req, res) => {
  const tenantId = tid(req);
  const row = await loadRow(tenantId);
  if (!row?.enabled) throw badRequest('Enable and test your workspace bucket first');
  const jobId = await enqueue('storage.migrate_local', { tenantId }, { tenantId, dedupeKey: `storage-migrate:${tenantId}:${Math.floor(Date.now() / 60_000)}`, maxAttempts: 1 });
  await audit(req, 'storage.migration_started', { type: 'tenant_storage', id: tenantId });
  res.status(202).json({ ok: true, jobId });
});

// ---------------------------------------------------------------- Super Admin

export const storageAdminRouter = Router();
storageAdminRouter.use(requirePlatform());

storageAdminRouter.get('/admin/storage', async (_req, res) => {
  const [tenantBuckets] = await db.select({ n: count() }).from(tenantStorageSettings).where(eq(tenantStorageSettings.enabled, true));
  const [configured] = await db.select({ n: count() }).from(tenantStorageSettings).where(isNotNull(tenantStorageSettings.credentialsEnc));
  const byBackend = await db.select({ backend: recordings.storageBackend, n: count() }).from(recordings).where(isNull(recordings.deletedAt)).groupBy(recordings.storageBackend);
  res.json({
    ...storageStatus(),
    tenantBuckets: { enabled: tenantBuckets?.n ?? 0, configured: configured?.n ?? 0 },
    recordingsByBackend: Object.fromEntries(byBackend.map((r) => [r.backend ?? 'local', r.n])),
    migration: await readMigrationStatus(null),
  });
});

storageAdminRouter.post('/admin/storage/test', requirePlatform('super_admin'), async (req, res) => {
  const result = await probeDriver(platformDriver());
  await audit(req, 'storage.platform_tested', { type: 'storage', id: null }, { ok: result.ok, driver: platformDriver().kind });
  res.json({ driver: platformDriver().kind, ...result });
});

storageAdminRouter.post('/admin/storage/migrate', requirePlatform('super_admin'), async (req, res) => {
  // Files whose key maps to a bucket (platform bucket, or a workspace bucket) move; the rest stay local.
  const jobId = await enqueue('storage.migrate_local', { tenantId: null }, { dedupeKey: `storage-migrate:platform:${Math.floor(Date.now() / 60_000)}`, maxAttempts: 1 });
  await audit(req, 'storage.migration_started', { type: 'storage', id: null });
  res.status(202).json({ ok: true, jobId });
});
