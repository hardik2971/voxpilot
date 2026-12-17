import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import { Readable } from 'node:stream';
import { eq } from 'drizzle-orm';
import { config } from '../config';
import { db } from '../db/client';
import { tenantStorageSettings } from '../db/schema';
import { decryptJson, hmacSha256Hex, timingSafeEqualStr } from '../lib/crypto';
import { logger } from '../lib/logger';
import { S3Client, S3Error, type S3Config } from '../lib/s3';
import { assertPublicUrl } from '../lib/ssrf';

/**
 * Private object storage behind one interface with two drivers:
 *  - local: a private directory that is never served statically (default, no configuration).
 *  - s3:    any S3-compatible bucket (AWS S3, Cloudflare R2, Backblaze B2, MinIO, DigitalOcean Spaces),
 *           signed with SigV4 (lib/s3.ts). Enabled platform-wide by OBJECT_STORAGE_* env vars, or per
 *           workspace ("bring your own bucket") from tenant_storage_settings — keys under
 *           `tenants/<tenantId>/` then go to that tenant's bucket.
 * Files are reachable only through short-lived signed API URLs issued after an authorization check
 * (optionally redirected to a presigned bucket URL, see OBJECT_STORAGE_DOWNLOAD_MODE).
 * Reads and deletes fall back across backends, so objects written before a driver change (or before
 * the migration job has run) stay reachable.
 */

export type StorageBackend = 'local' | 'platform' | 'tenant';

export interface StorageDriver {
  backend: StorageBackend;
  kind: 'local' | 's3';
  label: string;
  put(key: string, data: Buffer, contentType?: string): Promise<void>;
  get(key: string): Promise<Buffer>;
  exists(key: string): Promise<boolean>;
  delete(key: string): Promise<void>;
  stream(key: string): Promise<Readable>;
  presignGet?(key: string, ttlSec: number, opts?: { contentType?: string }): string;
  /** Deletes every object under `prefix` (must end with "/"); returns how many were removed. */
  deletePrefix?(prefix: string): Promise<number>;
}

export class StorageNotFoundError extends Error {
  code = 'ENOENT';
}

function assertKey(key: string) {
  if (!/^[a-zA-Z0-9/_\-.]+$/.test(key) || key.includes('..') || key.startsWith('/')) throw new Error('Invalid storage key');
}

function safePath(key: string): string {
  assertKey(key);
  return path.join(config.storageDir, key);
}

// ---------------------------------------------------------------- drivers

export const localDriver: StorageDriver = {
  backend: 'local',
  kind: 'local',
  label: 'Local disk',
  async put(key, data) {
    const file = safePath(key);
    await fs.promises.mkdir(path.dirname(file), { recursive: true });
    await fs.promises.writeFile(file, data);
  },
  async get(key) {
    try {
      return await fs.promises.readFile(safePath(key));
    } catch (err) {
      if ((err as NodeJS.ErrnoException).code === 'ENOENT') throw new StorageNotFoundError(`Object not found: ${key}`);
      throw err;
    }
  },
  async exists(key) {
    try {
      return fs.existsSync(safePath(key));
    } catch {
      return false;
    }
  },
  async delete(key) {
    await fs.promises.rm(safePath(key), { force: true });
  },
  async stream(key) {
    const file = safePath(key);
    if (!fs.existsSync(file)) throw new StorageNotFoundError(`Object not found: ${key}`);
    return fs.createReadStream(file);
  },
  async deletePrefix(prefix) {
    const dir = safePath(prefix.replace(/\/+$/, ''));
    if (!fs.existsSync(dir)) return 0;
    const count = (await fs.promises.readdir(dir, { recursive: true, withFileTypes: true })).filter((e) => e.isFile()).length;
    await fs.promises.rm(dir, { recursive: true, force: true });
    return count;
  },
};

export function s3Driver(client: S3Client, backend: StorageBackend, label: string): StorageDriver {
  const wrapNotFound = async <T>(key: string, fn: () => Promise<T>): Promise<T> => {
    try {
      return await fn();
    } catch (err) {
      if (err instanceof S3Error && (err.status === 404 || err.code === 'NoSuchKey')) throw new StorageNotFoundError(`Object not found: ${key}`);
      throw err;
    }
  };
  return {
    backend,
    kind: 's3',
    label,
    put: (key, data, contentType) => (assertKey(key), client.putObject(key, data, contentType)),
    get: (key) => wrapNotFound(key, () => client.getObject(key)),
    exists: (key) => client.headObject(key),
    delete: (key) => client.deleteObject(key),
    stream: (key) => wrapNotFound(key, async () => (await client.getObjectStream(key)).stream),
    presignGet: (key, ttlSec, opts) => client.presignGet(key, ttlSec, { contentType: opts?.contentType }),
    async deletePrefix(prefix) {
      assertKey(prefix);
      const keys = await client.listKeys(prefix);
      for (const k of keys) await client.deleteObject(k);
      return keys.length;
    },
  };
}

const truthy = (v: string | undefined) => !!v && ['1', 'true', 'yes', 'on'].includes(v.toLowerCase());

/** Platform bucket config from env, or null when not (fully) configured. */
export function platformS3Config(): S3Config | null {
  const c = config;
  if (!c.OBJECT_STORAGE_BUCKET || !c.OBJECT_STORAGE_ACCESS_KEY || !c.OBJECT_STORAGE_SECRET_KEY) return null;
  return {
    endpoint: c.OBJECT_STORAGE_ENDPOINT || undefined,
    region: c.OBJECT_STORAGE_REGION || 'auto',
    bucket: c.OBJECT_STORAGE_BUCKET,
    accessKeyId: c.OBJECT_STORAGE_ACCESS_KEY,
    secretAccessKey: c.OBJECT_STORAGE_SECRET_KEY,
    prefix: c.OBJECT_STORAGE_PREFIX,
    forcePathStyle: truthy(c.OBJECT_STORAGE_FORCE_PATH_STYLE),
  };
}

let platformOverride: StorageDriver | null = null;
let platformCached: StorageDriver | null = null;

/** Tests / tooling: replace the platform driver (null restores env-based selection). */
export function setPlatformStorageDriver(driver: StorageDriver | null) {
  platformOverride = driver;
  platformCached = null;
}

export function platformDriver(): StorageDriver {
  if (platformOverride) return platformOverride;
  if (platformCached) return platformCached;
  const cfg = platformS3Config();
  if (!cfg) return (platformCached = localDriver);
  const client = new S3Client(cfg);
  const d = client.describe();
  platformCached = s3Driver(client, 'platform', `S3-compatible bucket "${d.bucket}" at ${d.endpoint}`);
  return platformCached;
}

// ---------------------------------------------------------------- tenant buckets

export interface TenantS3Credentials {
  accessKeyId: string;
  secretAccessKey: string;
}

/** SSRF guard for tenant-supplied endpoints: public addresses only, every request. */
export async function tenantEndpointGuard(url: string) {
  await assertPublicUrl(url);
}

export function tenantS3Client(row: { endpoint: string; region: string; bucket: string; prefix: string; forcePathStyle: boolean }, creds: TenantS3Credentials, opts: { fetchImpl?: typeof fetch } = {}) {
  return new S3Client(
    { endpoint: row.endpoint || undefined, region: row.region || 'auto', bucket: row.bucket, prefix: row.prefix, forcePathStyle: row.forcePathStyle, accessKeyId: creds.accessKeyId, secretAccessKey: creds.secretAccessKey },
    { guard: tenantEndpointGuard, fetchImpl: opts.fetchImpl, timeoutMs: 20_000 },
  );
}

const tenantCache = new Map<string, { at: number; driver: StorageDriver | null; enabled: boolean }>();
const TENANT_CACHE_MS = 60_000;

export function invalidateTenantStorage(tenantId?: string) {
  if (tenantId) tenantCache.delete(tenantId);
  else tenantCache.clear();
}

/** The tenant's own bucket driver (null if none configured). `enabled` says whether new writes go there. */
async function tenantDriverInfo(tenantId: string): Promise<{ driver: StorageDriver | null; enabled: boolean }> {
  const hit = tenantCache.get(tenantId);
  if (hit && Date.now() - hit.at < TENANT_CACHE_MS) return hit;
  let info: { driver: StorageDriver | null; enabled: boolean } = { driver: null, enabled: false };
  try {
    const [row] = await db.select().from(tenantStorageSettings).where(eq(tenantStorageSettings.tenantId, tenantId));
    if (row?.credentialsEnc && row.bucket) {
      const creds = decryptJson<TenantS3Credentials>(row.credentialsEnc);
      info = { driver: s3Driver(tenantS3Client(row, creds), 'tenant', `Workspace bucket "${row.bucket}"`), enabled: row.enabled };
    }
  } catch (err) {
    logger.warn({ err: (err as Error).message, tenantId }, 'tenant storage settings unreadable; using platform storage');
  }
  tenantCache.set(tenantId, { at: Date.now(), ...info });
  return info;
}

const TENANT_KEY = /^tenants\/([0-9a-f-]{36})\//;

export function tenantIdFromKey(key: string): string | null {
  return key.match(TENANT_KEY)?.[1] ?? null;
}

/** Where new writes for `key` go. */
export async function driverFor(key: string): Promise<StorageDriver> {
  const t = tenantIdFromKey(key);
  if (t) {
    const info = await tenantDriverInfo(t);
    if (info.driver && info.enabled) return info.driver;
  }
  return platformDriver();
}

/** Backends to try for reads/deletes, most likely first. */
async function candidates(key: string): Promise<StorageDriver[]> {
  const out: StorageDriver[] = [await driverFor(key)];
  const t = tenantIdFromKey(key);
  if (t) {
    const info = await tenantDriverInfo(t);
    if (info.driver && !out.includes(info.driver)) out.push(info.driver);
  }
  for (const d of [platformDriver(), localDriver]) if (!out.includes(d)) out.push(d);
  return out;
}

// ---------------------------------------------------------------- public API (backwards compatible)

/**
 * Erases every file a workspace has (`tenants/<id>/`) on the platform backends and on its own bucket.
 * Platform/local failures throw (the caller retries later); the workspace's own bucket is best effort,
 * since its credentials may have been revoked by the customer.
 */
export async function deleteTenantObjects(tenantId: string): Promise<number> {
  if (!/^[0-9a-f-]{36}$/.test(tenantId)) throw new Error('Invalid tenant id');
  const prefix = `tenants/${tenantId}/`;
  let removed = 0;
  const info = await tenantDriverInfo(tenantId);
  if (info.driver?.deletePrefix) {
    try {
      removed += await info.driver.deletePrefix(prefix);
    } catch (err) {
      logger.warn({ err: (err as Error).message, tenantId }, "workspace bucket could not be emptied; the workspace's own files stay in its bucket");
    }
  }
  for (const d of new Set([platformDriver(), localDriver])) {
    if (d !== info.driver && d.deletePrefix) removed += await d.deletePrefix(prefix);
  }
  invalidateTenantStorage(tenantId);
  return removed;
}

export async function putObject(key: string, data: Buffer | string, opts: { contentType?: string } = {}): Promise<{ key: string; sizeBytes: number; backend: StorageBackend }> {
  assertKey(key);
  const buf = typeof data === 'string' ? Buffer.from(data) : data;
  const d = await driverFor(key);
  await d.put(key, buf, opts.contentType);
  return { key, sizeBytes: buf.byteLength, backend: d.backend };
}

export async function getObject(key: string): Promise<Buffer> {
  assertKey(key);
  let lastErr: unknown = null;
  for (const d of await candidates(key)) {
    try {
      return await d.get(key);
    } catch (err) {
      lastErr = err;
      if (!(err instanceof StorageNotFoundError)) logger.warn({ err: (err as Error).message, backend: d.backend }, 'storage read failed; trying next backend');
    }
  }
  throw lastErr instanceof StorageNotFoundError ? lastErr : new StorageNotFoundError(`Object not found: ${key}`);
}

/** Async existence check across all backends. Prefer this over `objectExists`. */
export async function hasObject(key: string): Promise<boolean> {
  try {
    assertKey(key);
  } catch {
    return false;
  }
  for (const d of await candidates(key)) {
    try {
      if (await d.exists(key)) return true;
    } catch (err) {
      logger.warn({ err: (err as Error).message, backend: d.backend }, 'storage exists check failed');
    }
  }
  return false;
}

/** Where an existing object currently lives (null if nowhere). */
export async function locateObject(key: string): Promise<StorageDriver | null> {
  for (const d of await candidates(key)) {
    try {
      if (await d.exists(key)) return d;
    } catch {
      /* try next */
    }
  }
  return null;
}

/**
 * @deprecated Synchronous check of the LOCAL disk only. Use `await hasObject(key)`, which also sees
 * objects in S3-compatible buckets.
 */
export function objectExists(key: string): boolean {
  try {
    return fs.existsSync(safePath(key));
  } catch {
    return false;
  }
}

/** Deletes the object from every backend it may live in (retention, legal-hold release, source removal). */
export async function deleteObject(key: string): Promise<void> {
  assertKey(key);
  const [primary, ...rest] = await candidates(key);
  // A failure on the backend new writes go to is surfaced (so retention retries); fallbacks are best effort.
  await primary!.delete(key);
  for (const d of rest) {
    await d.delete(key).catch((err: Error) => logger.warn({ key, backend: d.backend, err: err.message }, 'storage delete (fallback backend) failed'));
  }
}

/** Readable stream of an object from whichever backend holds it. Errors surface as stream errors. */
export function objectStream(key: string): Readable {
  async function* gen() {
    const d = await locateObject(key);
    if (!d) throw new StorageNotFoundError(`Object not found: ${key}`);
    yield* await d.stream(key);
  }
  return Readable.from(gen(), { objectMode: false });
}

/** Presigned bucket URL when the object lives in an S3 bucket and redirects are enabled; otherwise null. */
export async function presignedDownloadUrl(key: string, ttlSec: number, contentType?: string): Promise<string | null> {
  if (config.OBJECT_STORAGE_DOWNLOAD_MODE !== 'redirect') return null;
  const d = await locateObject(key);
  return d?.presignGet ? d.presignGet(key, ttlSec, { contentType }) : null;
}

/** Summary for the Super Admin storage panel. */
export function storageStatus() {
  const d = platformDriver();
  const cfg = platformS3Config();
  return {
    driver: d.kind,
    label: d.label,
    bucket: cfg?.bucket ?? null,
    endpoint: cfg ? (cfg.endpoint || `https://s3.${cfg.region}.amazonaws.com`).replace(/\/\/[^@/]*@/, '//') : null,
    region: cfg?.region ?? null,
    prefix: cfg?.prefix || null,
    forcePathStyle: cfg?.forcePathStyle ?? false,
    downloadMode: config.OBJECT_STORAGE_DOWNLOAD_MODE,
    localDir: d.kind === 'local' ? path.relative(process.cwd(), config.storageDir) || config.storageDir : null,
    partiallyConfigured: !cfg && !!(config.OBJECT_STORAGE_BUCKET || config.OBJECT_STORAGE_ACCESS_KEY || config.OBJECT_STORAGE_ENDPOINT),
  };
}

/** Round-trip probe (put → get → delete of a tiny object). */
export async function probeDriver(d: StorageDriver, prefix = 'healthchecks'): Promise<{ ok: boolean; latencyMs: number; error?: string }> {
  const started = Date.now();
  const key = `${prefix}/voxpilot-probe-${crypto.randomBytes(6).toString('hex')}.txt`;
  const body = Buffer.from(`voxpilot storage probe ${new Date().toISOString()}`);
  try {
    await d.put(key, body, 'text/plain');
    const back = await d.get(key);
    if (!back.equals(body)) throw new Error('Read-back content did not match what was written');
    await d.delete(key);
    return { ok: true, latencyMs: Date.now() - started };
  } catch (err) {
    await d.delete(key).catch(() => undefined);
    return { ok: false, latencyMs: Date.now() - started, error: (err as Error).message.slice(0, 300) };
  }
}

// ---------------------------------------------------------------- signed API access tokens

const SIGN_SECRET = () => config.SESSION_SECRET + ':storage';

/** Create a signed, expiring access token for an object. */
export function signObjectAccess(key: string, opts: { ttlSec?: number; mimeType?: string; tenantId?: string | null } = {}): { token: string; expiresAt: Date } {
  const exp = Math.floor(Date.now() / 1000) + (opts.ttlSec ?? 300);
  const payload = Buffer.from(JSON.stringify({ k: key, e: exp, m: opts.mimeType ?? 'application/octet-stream', t: opts.tenantId ?? null, n: crypto.randomBytes(4).toString('hex') })).toString('base64url');
  const sig = hmacSha256Hex(SIGN_SECRET(), payload);
  return { token: `${payload}.${sig}`, expiresAt: new Date(exp * 1000) };
}

export function verifyObjectAccess(token: string): { key: string; mimeType: string; tenantId: string | null; expiresAt: number } | null {
  const [payload, sig] = token.split('.');
  if (!payload || !sig) return null;
  if (!timingSafeEqualStr(hmacSha256Hex(SIGN_SECRET(), payload), sig)) return null;
  try {
    const data = JSON.parse(Buffer.from(payload, 'base64url').toString('utf8')) as { k: string; e: number; m: string; t: string | null };
    if (data.e < Math.floor(Date.now() / 1000)) return null;
    return { key: data.k, mimeType: data.m, tenantId: data.t, expiresAt: data.e };
  } catch {
    return null;
  }
}

export function signedObjectUrl(key: string, opts: { ttlSec?: number; mimeType?: string; tenantId?: string | null; absolute?: boolean } = {}) {
  const { token, expiresAt } = signObjectAccess(key, opts);
  const rel = `/api/v1/files/${token}`;
  return { url: opts.absolute ? `${config.webhookBaseUrl}${rel}` : rel, expiresAt };
}
