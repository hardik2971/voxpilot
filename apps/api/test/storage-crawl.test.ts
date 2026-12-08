import http from 'node:http';
import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import type { AddressInfo } from 'node:net';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import request from 'supertest';
import { and, eq } from 'drizzle-orm';
import type { Express } from 'express';
import { runMigrations } from '../src/db/migrate';
import { ensureBaseData } from '../src/db/seed/base';
import { db } from '../src/db/client';
import * as s from '../src/db/schema';
import { createApp } from '../src/app';
import '../src/engine';
import { drainQueue } from '../src/queue/queue';
import { config } from '../src/config';
import { allowHostsForTests } from '../src/lib/ssrf';
import { EMPTY_SHA256, S3Client, S3Error, signV4 } from '../src/lib/s3';
import { deleteObject, getObject, hasObject, invalidateTenantStorage, localDriver, putObject, s3Driver, setPlatformStorageDriver, signedObjectUrl } from '../src/services/storage';
import { migrateLocalObjects, readMigrationStatus } from '../src/engine/devapi-jobs';
import { applyRetention } from '../src/engine/maintenance';
import { canonicalizeUrl, crawlTuning, crawlWebsite, enqueueDueRecrawls, parseRobots, robotsAllows } from '../src/engine/crawler';

let app: Express;
const PW = 'Str0ngPassw0rd!';
interface Ctx {
  token: string;
  tenantId: string;
}
async function register(email: string, company: string): Promise<Ctx> {
  const res = await request(app).post('/api/v1/auth/register').send({ name: 'Store Owner', email, password: PW, companyName: company, acceptTerms: true, country: 'US', timezone: 'UTC' });
  expect(res.status).toBe(201);
  return { token: res.body.accessToken, tenantId: res.body.tenant.id };
}
const auth = (c: Ctx) => ({ authorization: `Bearer ${c.token}` });

// ---------------------------------------------------------------- fake S3 (verifies SigV4 on every request)

const S3_KEYS: Record<string, string> = { AKPLATFORM: 'platform-secret', AKTENANT: 'tenant-secret' };
const objects = new Map<string, Buffer>();
const s3Log: { method: string; path: string; ok: boolean }[] = [];

function fakeS3(): http.Server {
  return http.createServer((req, res) => {
    const chunks: Buffer[] = [];
    req.on('data', (c) => chunks.push(c));
    req.on('end', () => {
      const body = Buffer.concat(chunks);
      const u = new URL(req.url!, 'http://x');
      const m = String(req.headers.authorization ?? '').match(/^AWS4-HMAC-SHA256 Credential=([^/]+)\/(\d{8})\/([^/]+)\/s3\/aws4_request, SignedHeaders=([^,]+), Signature=([0-9a-f]{64})$/);
      const fail = (status: number, code: string) => {
        s3Log.push({ method: req.method!, path: u.pathname, ok: false });
        res.writeHead(status, { 'content-type': 'application/xml' }).end(`<?xml version="1.0"?><Error><Code>${code}</Code><Message>${code}</Message></Error>`);
      };
      if (!m || !S3_KEYS[m[1]!]) return fail(403, 'InvalidAccessKeyId');
      const signed = m[4]!.split(';');
      const headers: Record<string, string> = {};
      for (const h of signed) if (h !== 'host') headers[h] = String(req.headers[h] ?? '');
      const payloadHash = String(req.headers['x-amz-content-sha256'] ?? '');
      if (payloadHash !== crypto.createHash('sha256').update(body).digest('hex')) return fail(400, 'XAmzContentSHA256Mismatch');
      const amz = String(req.headers['x-amz-date']);
      const date = new Date(`${amz.slice(0, 4)}-${amz.slice(4, 6)}-${amz.slice(6, 8)}T${amz.slice(9, 11)}:${amz.slice(11, 13)}:${amz.slice(13, 15)}Z`);
      const expected = signV4({ method: req.method!, host: String(req.headers.host), canonicalPath: u.pathname, headers, payloadHash, accessKeyId: m[1]!, secretAccessKey: S3_KEYS[m[1]!]!, region: m[3]!, service: 's3', date });
      if (expected.signature !== m[5] || !signed.includes('x-amz-date') || !signed.includes('host')) return fail(403, 'SignatureDoesNotMatch');
      s3Log.push({ method: req.method!, path: u.pathname, ok: true });
      const key = decodeURIComponent(u.pathname);
      if (req.method === 'PUT') {
        objects.set(key, body);
        return res.writeHead(200, { etag: '"x"' }).end();
      }
      const obj = objects.get(key);
      if (req.method === 'DELETE') {
        objects.delete(key);
        return res.writeHead(204).end();
      }
      if (!obj) return req.method === 'HEAD' ? res.writeHead(404).end() : fail(404, 'NoSuchKey');
      res.writeHead(200, { 'content-length': obj.length, 'content-type': 'application/octet-stream' });
      return req.method === 'HEAD' ? res.end() : res.end(obj);
    });
  });
}

// ---------------------------------------------------------------- fake website

let site: http.Server;
let siteBase = '';
const siteHits: string[] = [];
const pages: Record<string, { status?: number; type?: string; body?: string; location?: string }> = {};
const layout = (title: string, main: string, links: string[] = []) =>
  `<!doctype html><html><head><title>${title}</title></head><body><nav>NAVTEXT menu</nav><header>HEADERTEXT</header><main><h1>${title}</h1><p>${main}</p>${links.map((l) => `<a href="${l}">more</a>`).join(' ')}</main><footer>FOOTERTEXT copyright</footer><script>var SCRIPTTEXT=1</script></body></html>`;

function defineSite() {
  for (const k of Object.keys(pages)) delete pages[k];
  pages['/robots.txt'] = { type: 'text/plain', body: `User-agent: *\nDisallow: /private\nAllow: /private/open\nSitemap: ${siteBase}/sitemap.xml\n` };
  pages['/sitemap.xml'] = { type: 'application/xml', body: `<?xml version="1.0"?><urlset><url><loc>${siteBase}/</loc></url><url><loc>${siteBase}/orphan</loc></url></urlset>` };
  pages['/'] = {
    body: layout('Home of Acme', 'Acme builds rockets for the whole family and ships worldwide every day.', [
      '/about',
      '/about#team',
      '/about?utm_source=newsletter',
      '/private/secret',
      '/docs/a',
      '/dup',
      '/canon',
      '/noindex',
      '/image.png',
      '/download',
      '/huge',
      '/redirect-private',
      '/redirect-local',
      'https://other.example.com/x',
    ]),
  };
  pages['/about'] = { body: layout('About Acme', 'Acme was founded in 1949 by Wile E. Coyote and employs 200 engineers.') };
  pages['/dup'] = { body: layout('About Acme', 'Acme was founded in 1949 by Wile E. Coyote and employs 200 engineers.') };
  pages['/canon'] = { body: `<html><head><title>Canon</title><link rel="canonical" href="${siteBase}/about"></head><body><main><p>Alias page that points at about with enough text to index.</p></main></body></html>` };
  pages['/noindex'] = { body: `<html><head><meta name="robots" content="noindex"><title>Hidden</title></head><body><main><p>Please do not index this page at all, thank you very much.</p></main></body></html>` };
  pages['/docs/a'] = { body: layout('Docs A', 'Documentation page A explains how to install the rocket safely.', ['/docs/b']) };
  pages['/docs/b'] = { body: layout('Docs B', 'Documentation page B explains how to land the rocket gently.') };
  pages['/orphan'] = { body: layout('Orphan', 'Only the sitemap links to this orphan page about refunds and returns.') };
  pages['/private/secret'] = { body: layout('Secret', 'This must never be fetched.') };
  pages['/download'] = { type: 'application/octet-stream', body: 'binary' };
  pages['/huge'] = { body: `<html><body>${'x'.repeat(3 * 1024 * 1024)}</body></html>` };
  pages['/redirect-private'] = { status: 302, location: 'http://169.254.169.254/latest/meta-data/' };
  pages['/redirect-local'] = { status: 302, location: 'http://127.0.0.1:9/admin' };
}

let s3: http.Server;
let s3Base = '';
let platformClient: S3Client;

beforeAll(async () => {
  await runMigrations();
  await ensureBaseData();
  app = createApp();
  s3 = fakeS3();
  await new Promise<void>((r) => s3.listen(0, '127.0.0.1', () => r()));
  s3Base = `http://127.0.0.1:${(s3.address() as AddressInfo).port}`;
  site = http.createServer((req, res) => {
    const p = new URL(req.url!, 'http://x').pathname;
    siteHits.push(p);
    const page = pages[p];
    if (!page) return res.writeHead(404, { 'content-type': 'text/html' }).end('<html><body>Not found</body></html>');
    if (page.location) return res.writeHead(page.status ?? 302, { location: page.location }).end();
    res.writeHead(page.status ?? 200, { 'content-type': page.type ?? 'text/html; charset=utf-8' }).end(page.body);
  });
  await new Promise<void>((r) => site.listen(0, '127.0.0.1', () => r()));
  siteBase = `http://127.0.0.1:${(site.address() as AddressInfo).port}`;
  allowHostsForTests([new URL(siteBase).host, new URL(s3Base).host]);
  crawlTuning.minDelayMs = 0;
  defineSite();
  platformClient = new S3Client({ endpoint: s3Base, region: 'us-east-1', bucket: 'platform-bucket', accessKeyId: 'AKPLATFORM', secretAccessKey: 'platform-secret', forcePathStyle: true, prefix: 'vp' });
});

afterAll(async () => {
  setPlatformStorageDriver(null);
  await new Promise((r) => s3.close(r));
  await new Promise((r) => site.close(r));
});

// ---------------------------------------------------------------- SigV4

describe('SigV4 signing', () => {
  it('matches the AWS SigV4 test suite (get-vanilla)', () => {
    const r = signV4({
      method: 'GET',
      host: 'example.amazonaws.com',
      canonicalPath: '/',
      headers: { 'X-Amz-Date': '20150830T123600Z' },
      payloadHash: EMPTY_SHA256,
      accessKeyId: 'AKIDEXAMPLE',
      secretAccessKey: 'wJalrXUtnFEMI/K7MDENG+bPxRfiCYEXAMPLEKEY',
      region: 'us-east-1',
      service: 'service',
      date: new Date('2015-08-30T12:36:00Z'),
    });
    expect(r.signature).toBe('5fa00fa31553b73ebf1942676e86291e8372ff2a2260956d9b8aae1d763fbf31');
    expect(r.authorization).toBe('AWS4-HMAC-SHA256 Credential=AKIDEXAMPLE/20150830/us-east-1/service/aws4_request, SignedHeaders=host;x-amz-date, Signature=5fa00fa31553b73ebf1942676e86291e8372ff2a2260956d9b8aae1d763fbf31');
  });

  it('matches the Amazon S3 documentation examples (GET object + presigned URL)', () => {
    const r = signV4({
      method: 'GET',
      host: 'examplebucket.s3.amazonaws.com',
      canonicalPath: '/test.txt',
      headers: { range: 'bytes=0-9', 'x-amz-content-sha256': EMPTY_SHA256, 'x-amz-date': '20130524T000000Z' },
      payloadHash: EMPTY_SHA256,
      accessKeyId: 'AKIAIOSFODNN7EXAMPLE',
      secretAccessKey: 'wJalrXUtnFEMI/K7MDENG/bPxRfiCYEXAMPLEKEY',
      region: 'us-east-1',
      service: 's3',
      date: new Date('2013-05-24T00:00:00Z'),
    });
    expect(r.signature).toBe('f0e8bdb87c964420e857bd35b5d6ed310bd44f0170aba48dd91039c6036bdb41');
    const client = new S3Client({ endpoint: 'https://s3.amazonaws.com', region: 'us-east-1', bucket: 'examplebucket', accessKeyId: 'AKIAIOSFODNN7EXAMPLE', secretAccessKey: 'wJalrXUtnFEMI/K7MDENG/bPxRfiCYEXAMPLEKEY' });
    const url = client.presignGet('test.txt', 86400, { date: new Date('2013-05-24T00:00:00Z') });
    expect(url).toBe(
      'https://examplebucket.s3.amazonaws.com/test.txt?X-Amz-Algorithm=AWS4-HMAC-SHA256&X-Amz-Credential=AKIAIOSFODNN7EXAMPLE%2F20130524%2Fus-east-1%2Fs3%2Faws4_request&X-Amz-Date=20130524T000000Z&X-Amz-Expires=86400&X-Amz-SignedHeaders=host&X-Amz-Signature=aeeed9bbccd4d02ee5c0109b86d86835f995330da4c265957d157751f604d404',
    );
  });
});

// ---------------------------------------------------------------- storage drivers

describe('S3-compatible storage', () => {
  it('uploads, reads, checks and deletes objects with signed requests', async () => {
    await platformClient.putObject('a/b.txt', Buffer.from('hello'), 'text/plain');
    expect(objects.get('/platform-bucket/vp/a/b.txt')?.toString()).toBe('hello');
    expect((await platformClient.getObject('a/b.txt')).toString()).toBe('hello');
    expect(await platformClient.headObject('a/b.txt')).toBe(true);
    await platformClient.deleteObject('a/b.txt');
    expect(await platformClient.headObject('a/b.txt')).toBe(false);
    await expect(platformClient.getObject('a/b.txt')).rejects.toMatchObject({ status: 404, code: 'NoSuchKey' });
    const wrong = new S3Client({ ...platformClient.cfg, secretAccessKey: 'nope' });
    await expect(wrong.putObject('x.txt', Buffer.from('x'))).rejects.toBeInstanceOf(S3Error);
    expect(s3Log.some((l) => !l.ok)).toBe(true);
  });

  it('routes platform objects through the configured driver and serves them via signed API URLs', async () => {
    setPlatformStorageDriver(s3Driver(platformClient, 'platform', 'fake'));
    try {
      const r = await putObject('branding/test-logo-abc.png', Buffer.from('PNGDATA'), { contentType: 'image/png' });
      expect(r.backend).toBe('platform');
      expect(objects.has('/platform-bucket/vp/branding/test-logo-abc.png')).toBe(true);
      expect(fs.existsSync(path.join(config.storageDir, 'branding/test-logo-abc.png'))).toBe(false);
      expect(await hasObject('branding/test-logo-abc.png')).toBe(true);
      const { url } = signedObjectUrl('branding/test-logo-abc.png', { mimeType: 'image/png' });
      const dl = await request(app).get(url).buffer(true).parse((res, cb) => {
        const parts: Buffer[] = [];
        res.on('data', (c: Buffer) => parts.push(c));
        res.on('end', () => cb(null, Buffer.concat(parts)));
      });
      expect(dl.status).toBe(200);
      expect(dl.headers['content-type']).toBe('image/png');
      expect((dl.body as Buffer).toString()).toBe('PNGDATA');
      await deleteObject('branding/test-logo-abc.png');
      expect(await hasObject('branding/test-logo-abc.png')).toBe(false);
      // Objects written before the switch stay readable from local disk.
      await localDriver.put('branding/legacy-xyz.png', Buffer.from('OLD'));
      expect((await getObject('branding/legacy-xyz.png')).toString()).toBe('OLD');
      await deleteObject('branding/legacy-xyz.png');
      expect(await localDriver.exists('branding/legacy-xyz.png')).toBe(false);
    } finally {
      setPlatformStorageDriver(null);
    }
  });

  it('lets a workspace bring its own bucket (encrypted keys, SSRF-guarded endpoint, test connection)', async () => {
    const T = await register('bucket-owner@example.com', 'Bucket Co');
    const O = await register('other-owner@example.com', 'Other Co');
    const base = { enabled: true, provider: 'minio', endpoint: s3Base, region: 'us-east-1', bucket: 'tenant-bucket', forcePathStyle: true };
    // Endpoints on private / metadata addresses are refused.
    expect((await request(app).put('/api/v1/tenants/current/storage').set(auth(T)).send({ ...base, endpoint: 'http://169.254.169.254', accessKeyId: 'AKTENANT', secretAccessKey: 'tenant-secret' })).status).toBe(400);
    expect((await request(app).put('/api/v1/tenants/current/storage').set(auth(T)).send({ ...base, endpoint: 'http://127.0.0.1:9', accessKeyId: 'AKTENANT', secretAccessKey: 'tenant-secret' })).status).toBe(400);
    // Wrong keys: the connection test fails and the bucket is not enabled.
    const bad = await request(app).put('/api/v1/tenants/current/storage').set(auth(T)).send({ ...base, accessKeyId: 'AKTENANT', secretAccessKey: 'wrong' });
    expect(bad.status).toBe(400);
    expect(bad.body.error.message).toMatch(/Connection test failed/);
    const test = await request(app).post('/api/v1/tenants/current/storage/test').set(auth(T)).send({ ...base, accessKeyId: 'AKTENANT', secretAccessKey: 'tenant-secret' });
    expect(test.body).toMatchObject({ ok: true });
    const ok = await request(app).put('/api/v1/tenants/current/storage').set(auth(T)).send({ ...base, accessKeyId: 'AKTENANT', secretAccessKey: 'tenant-secret' });
    expect(ok.status).toBe(200);
    expect(ok.body.settings).toMatchObject({ enabled: true, hasCredentials: true, bucket: 'tenant-bucket' });
    expect(JSON.stringify(ok.body)).not.toContain('tenant-secret');
    const [row] = await db.select().from(s.tenantStorageSettings).where(eq(s.tenantStorageSettings.tenantId, T.tenantId));
    expect(row!.credentialsEnc).toBeTruthy();
    expect(row!.credentialsEnc).not.toContain('tenant-secret');
    const got = await request(app).get('/api/v1/tenants/current/storage').set(auth(T));
    expect(got.body.settings.accessKeyHint).toBe('••••NANT');
    // Saving without keys keeps the stored ones.
    expect((await request(app).put('/api/v1/tenants/current/storage').set(auth(T)).send(base)).status).toBe(200);

    // Recordings of this workspace go to its bucket; other workspaces keep platform storage (local here).
    const callId = crypto.randomUUID();
    const key = `tenants/${T.tenantId}/recordings/${callId}.wav`;
    const put = await putObject(key, Buffer.from('RIFFWAVE'), { contentType: 'audio/wav' });
    expect(put.backend).toBe('tenant');
    expect(objects.get(`/tenant-bucket/${key}`)?.toString()).toBe('RIFFWAVE');
    const otherKey = `tenants/${O.tenantId}/recordings/${crypto.randomUUID()}.wav`;
    expect((await putObject(otherKey, Buffer.from('LOCAL'))).backend).toBe('local');
    await deleteObject(otherKey);

    // Retention deletes from the bucket; legal hold keeps the object.
    const insertCall = async () => (await db.insert(s.calls).values({ tenantId: T.tenantId, direction: 'outbound', provider: 'simulator', idempotencyKey: `t:${crypto.randomUUID()}` }).returning())[0]!;
    const c1 = await insertCall();
    const c2 = await insertCall();
    const k1 = `tenants/${T.tenantId}/recordings/${c1.id}.wav`;
    const k2 = `tenants/${T.tenantId}/recordings/${c2.id}.wav`;
    await putObject(k1, Buffer.from('one'));
    await putObject(k2, Buffer.from('two'));
    const past = new Date(Date.now() - 86_400_000);
    await db.insert(s.recordings).values([
      { callId: c1.id, tenantId: T.tenantId, storageKey: k1, source: 'provider', retentionUntil: past, storageBackend: 'tenant' },
      { callId: c2.id, tenantId: T.tenantId, storageKey: k2, source: 'provider', retentionUntil: past, legalHold: true, storageBackend: 'tenant' },
    ]);
    await applyRetention();
    expect(objects.has(`/tenant-bucket/${k1}`)).toBe(false);
    expect(objects.has(`/tenant-bucket/${k2}`)).toBe(true);
    const [r1] = await db.select().from(s.recordings).where(eq(s.recordings.callId, c1.id));
    expect(r1!.deletedAt).toBeTruthy();

    // Signed download of a tenant-bucket recording streams through the API.
    const { url } = signedObjectUrl(k2, { mimeType: 'audio/wav', tenantId: T.tenantId });
    const dl = await request(app).get(url).buffer(true).parse((res, cb) => {
      const parts: Buffer[] = [];
      res.on('data', (ch: Buffer) => parts.push(ch));
      res.on('end', () => cb(null, Buffer.concat(parts)));
    });
    expect((dl.body as Buffer).toString()).toBe('two');

    // Migration job moves existing local files of this workspace into its bucket.
    const c3 = await insertCall();
    const k3 = `tenants/${T.tenantId}/recordings/${c3.id}.wav`;
    await localDriver.put(k3, Buffer.from('legacy-local'));
    await db.insert(s.recordings).values({ callId: c3.id, tenantId: T.tenantId, storageKey: k3, source: 'provider' });
    const mig = await request(app).post('/api/v1/tenants/current/storage/migrate').set(auth(T));
    expect(mig.status).toBe(202);
    await drainQueue();
    expect(objects.get(`/tenant-bucket/${k3}`)?.toString()).toBe('legacy-local');
    expect(await localDriver.exists(k3)).toBe(false);
    const [r3] = await db.select().from(s.recordings).where(eq(s.recordings.callId, c3.id));
    expect(r3!.storageBackend).toBe('tenant');
    const status = await readMigrationStatus(T.tenantId);
    expect(status).toMatchObject({ status: 'completed', migrated: 1, failed: 0 });
    // Re-running is a no-op.
    expect((await migrateLocalObjects({ tenantId: T.tenantId })).migrated).toBe(0);

    // Disabling: new writes go back to platform storage; existing bucket objects stay readable.
    expect((await request(app).put('/api/v1/tenants/current/storage').set(auth(T)).send({ ...base, enabled: false })).status).toBe(200);
    expect((await putObject(`tenants/${T.tenantId}/misc/after.txt`, 'x')).backend).toBe('local');
    expect((await getObject(k2)).toString()).toBe('two');
    await deleteObject(`tenants/${T.tenantId}/misc/after.txt`);
    expect((await request(app).delete('/api/v1/tenants/current/storage').set(auth(T))).status).toBe(200);
    invalidateTenantStorage();
  });

  it('shows the active driver to the Super Admin only', async () => {
    const login = await request(app).post('/api/v1/auth/login').send({ email: process.env.SUPERADMIN_EMAIL ?? 'superadmin@voxpilot.test', password: process.env.SUPERADMIN_PASSWORD ?? 'SuperAdmin@123' });
    const T = await register('not-admin@example.com', 'Not Admin');
    expect((await request(app).get('/api/v1/admin/storage').set(auth(T))).status).toBe(403);
    if (login.status !== 200) return; // base data may not create a super admin in every environment
    const r = await request(app).get('/api/v1/admin/storage').set({ authorization: `Bearer ${login.body.accessToken}` });
    expect(r.status).toBe(200);
    expect(r.body).toMatchObject({ driver: 'local', downloadMode: 'proxy' });
    expect(r.body).toHaveProperty('tenantBuckets');
  });
});

// ---------------------------------------------------------------- website crawl

async function websiteSource(tenantId: string, options: Record<string, unknown>) {
  const [row] = await db
    .insert(s.knowledgeSources)
    .values({ tenantId, type: 'website', name: 'Acme site', sourceRef: `${siteBase}/`, options: { startUrl: `${siteBase}/`, ...options } })
    .returning();
  return row!.id;
}
const pageRows = async (sourceId: string) => db.select().from(s.knowledgePages).where(eq(s.knowledgePages.sourceId, sourceId));
const pathOf = (u: string) => new URL(u).pathname;

describe('website crawl', () => {
  let W: Ctx;
  beforeAll(async () => {
    W = await register('crawl-owner@example.com', 'Crawl Co');
    const [scale] = await db.select().from(s.plans).where(eq(s.plans.slug, 'scale'));
    await db.update(s.tenants).set({ planId: scale!.id }).where(eq(s.tenants.id, W.tenantId));
  });

  it('parses robots.txt with longest-match precedence and canonicalizes URLs', () => {
    const r = parseRobots('User-agent: *\nDisallow: /private\nAllow: /private/open\nCrawl-delay: 2\n\nUser-agent: OtherBot\nDisallow: /');
    expect(robotsAllows(r, new URL('http://x/private/a'))).toBe(false);
    expect(robotsAllows(r, new URL('http://x/private/open/b'))).toBe(true);
    expect(robotsAllows(r, new URL('http://x/public'))).toBe(true);
    expect(r.crawlDelaySec).toBe(2);
    const specific = parseRobots('User-agent: *\nDisallow:\n\nUser-agent: VoxPilotKnowledgeBot\nDisallow: /');
    expect(robotsAllows(specific, new URL('http://x/anything'))).toBe(false);
    expect(canonicalizeUrl('HTTP://Example.COM:80/a/index.html?utm_source=x&b=2&a=1#frag')).toBe('http://example.com/a?a=1&b=2');
  });

  it('crawls same-host pages, respects robots.txt, blocks SSRF redirects and dedupes', async () => {
    siteHits.length = 0;
    const id = await websiteSource(W.tenantId, { maxPages: 50, maxDepth: 3, useSitemap: true });
    const progress = await crawlWebsite(id);
    expect(progress?.phase).toBe('done');
    const rows = await pageRows(id);
    const byPath = Object.fromEntries(rows.map((r) => [pathOf(r.canonicalUrl), r]));
    expect(siteHits).not.toContain('/private/secret');
    expect(siteHits).not.toContain('/image.png');
    expect(rows.some((r) => r.canonicalUrl.includes('other.example.com'))).toBe(false);
    for (const p of ['/', '/about', '/docs/a', '/docs/b', '/orphan']) expect(byPath[p]?.status, p).toBe('indexed');
    expect(byPath['/dup']).toMatchObject({ status: 'skipped' });
    expect(byPath['/dup']!.error).toMatch(/Same content/);
    expect(byPath['/noindex']).toMatchObject({ status: 'skipped' });
    expect(byPath['/download']!.error).toMatch(/content type/);
    expect(byPath['/huge']).toMatchObject({ status: 'failed' });
    expect(byPath['/redirect-private']).toMatchObject({ status: 'failed' });
    expect(byPath['/redirect-private']!.error).toMatch(/not allowed|Private/i);
    expect(byPath['/redirect-local']).toMatchObject({ status: 'failed' });
    // about, about#team and about?utm_source=… are one page; /canon points at /about.
    expect(rows.filter((r) => pathOf(r.canonicalUrl) === '/about')).toHaveLength(1);
    expect(rows.filter((r) => r.status === 'indexed').map((r) => pathOf(r.canonicalUrl))).not.toContain('/canon');
    const chunks = await db.select().from(s.knowledgeChunks).where(eq(s.knowledgeChunks.sourceId, id));
    const all = chunks.map((c) => c.content).join('\n');
    expect(all).toContain('Wile E. Coyote');
    for (const junk of ['NAVTEXT', 'FOOTERTEXT', 'HEADERTEXT', 'SCRIPTTEXT']) expect(all).not.toContain(junk);
    expect(chunks.every((c) => c.pageId && c.tenantId === W.tenantId)).toBe(true);
    const [src] = await db.select().from(s.knowledgeSources).where(eq(s.knowledgeSources.id, id));
    expect(src).toMatchObject({ status: 'ready', chunkCount: chunks.length });
    expect((src!.progress as any).indexed).toBe(5);
  });

  it('honours max pages, max depth and include patterns', async () => {
    const capped = await websiteSource(W.tenantId, { maxPages: 2, useSitemap: false });
    const p1 = await crawlWebsite(capped);
    expect(p1).toMatchObject({ fetched: 2, capped: true });
    expect((await pageRows(capped)).length).toBeLessThanOrEqual(2);
    const shallow = await websiteSource(W.tenantId, { maxDepth: 0, useSitemap: false });
    await crawlWebsite(shallow);
    expect((await pageRows(shallow)).map((r) => pathOf(r.canonicalUrl))).toEqual(['/']);
    const docs = await websiteSource(W.tenantId, { includePatterns: ['/docs/*'], useSitemap: false });
    await crawlWebsite(docs);
    const indexed = (await pageRows(docs)).filter((r) => r.status === 'indexed').map((r) => pathOf(r.canonicalUrl)).sort();
    expect(indexed).toEqual(['/', '/docs/a', '/docs/b']);
  });

  it('re-crawls only changed pages and removes pages that disappeared', async () => {
    const id = await websiteSource(W.tenantId, { includePatterns: ['/docs/*', '/about'], useSitemap: false, refreshIntervalHours: 24 });
    await crawlWebsite(id);
    const before = await db.select().from(s.knowledgeChunks).where(eq(s.knowledgeChunks.sourceId, id));
    const pageA = (await pageRows(id)).find((r) => pathOf(r.canonicalUrl) === '/docs/a')!;
    const chunkIdsA = before.filter((c) => c.pageId === pageA.id).map((c) => c.id);
    pages['/about'] = { body: layout('About Acme', 'Acme was founded in 1949 and now employs 350 engineers across three continents.') };
    delete pages['/docs/b']; // now 404
    const p = await crawlWebsite(id);
    expect(p).toMatchObject({ indexed: 1, unchanged: 2, removed: 1 });
    const rows = Object.fromEntries((await pageRows(id)).map((r) => [pathOf(r.canonicalUrl), r]));
    expect(rows['/about']!.status).toBe('indexed');
    expect(rows['/docs/a']!.status).toBe('unchanged');
    expect(rows['/docs/b']!.status).toBe('removed');
    const after = await db.select().from(s.knowledgeChunks).where(eq(s.knowledgeChunks.sourceId, id));
    expect(after.filter((c) => c.pageId === pageA.id).map((c) => c.id)).toEqual(chunkIdsA); // not re-embedded
    expect(after.map((c) => c.content).join(' ')).toContain('350 engineers');
    expect(after.some((c) => c.pageId === rows['/docs/b']!.id)).toBe(false);
    // Scheduled refresh picks the source up once due.
    const [src] = await db.select().from(s.knowledgeSources).where(eq(s.knowledgeSources.id, id));
    expect(src!.nextRefreshAt).toBeTruthy();
    expect(await enqueueDueRecrawls(new Date(Date.now() + 25 * 3_600_000))).toBeGreaterThanOrEqual(1);
    defineSite();
  });

  it('creates website sources through the API with SSRF checks, page list and settings', async () => {
    expect((await request(app).post('/api/v1/knowledge/sources').set(auth(W)).send({ type: 'website', startUrl: 'http://169.254.169.254/', authorized: true })).status).toBe(400);
    expect((await request(app).post('/api/v1/knowledge/sources').set(auth(W)).send({ type: 'website', startUrl: 'http://localhost/', authorized: true })).status).toBe(400);
    expect((await request(app).post('/api/v1/knowledge/sources').set(auth(W)).send({ type: 'website', startUrl: `${siteBase}/` })).status).toBe(400); // authorization checkbox
    expect((await request(app).post('/api/v1/knowledge/sources').set(auth(W)).send({ type: 'website', startUrl: `${siteBase}/`, authorized: true, maxPages: 501 })).status).toBe(400);
    const created = await request(app).post('/api/v1/knowledge/sources').set(auth(W)).send({ type: 'website', name: 'Acme docs', startUrl: `${siteBase}/`, authorized: true, maxPages: 20, useSitemap: true });
    expect(created.status).toBe(201);
    expect(created.body).toMatchObject({ type: 'website', status: 'pending' });
    await drainQueue();
    const list = await request(app).get('/api/v1/knowledge/sources').set(auth(W));
    const src = list.body.items.find((i: any) => i.id === created.body.id);
    expect(src).toMatchObject({ status: 'ready', progress: { phase: 'done' } });
    const pagesRes = await request(app).get(`/api/v1/knowledge/sources/${created.body.id}/pages`).set(auth(W)).query({ status: 'indexed' });
    expect(pagesRes.status).toBe(200);
    expect(pagesRes.body.items.length).toBe(5);
    expect(pagesRes.body.counts.indexed).toBe(5);
    const patch = await request(app).patch(`/api/v1/knowledge/sources/${created.body.id}/crawl-settings`).set(auth(W)).send({ maxPages: 10, excludePatterns: ['/docs/*'], refreshIntervalHours: 168 });
    expect(patch.status).toBe(200);
    expect(patch.body.options).toMatchObject({ maxPages: 10, excludePatterns: ['/docs/*'], startUrl: `${siteBase}/` });
    expect((await request(app).post(`/api/v1/knowledge/sources/${created.body.id}/reindex`).set(auth(W))).status).toBe(200);
    await drainQueue();
    const counts = (await request(app).get(`/api/v1/knowledge/sources/${created.body.id}/pages`).set(auth(W))).body.counts;
    expect(counts.removed).toBe(2); // docs pages excluded now
    // Retrieval finds crawled content; other tenants cannot see the page list.
    const search = await request(app).post('/api/v1/knowledge/search').set(auth(W)).send({ query: 'refunds and returns', sourceIds: [created.body.id] });
    expect(search.body.items.length).toBeGreaterThan(0);
    const other = await register('crawl-other@example.com', 'Crawl Other');
    expect((await request(app).get(`/api/v1/knowledge/sources/${created.body.id}/pages`).set(auth(other))).status).toBe(404);
    const [row] = await db.select().from(s.knowledgeSources).where(and(eq(s.knowledgeSources.id, created.body.id), eq(s.knowledgeSources.tenantId, W.tenantId)));
    expect(row!.chunkCount).toBeGreaterThan(0);
  });
});
