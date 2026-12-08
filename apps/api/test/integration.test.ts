import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import request from 'supertest';
import { and, eq, sql } from 'drizzle-orm';
import type { Express } from 'express';
import { runMigrations } from '../src/db/migrate';
import { ensureBaseData } from '../src/db/seed/base';
import { db } from '../src/db/client';
import * as s from '../src/db/schema';
import { createApp } from '../src/app';
import '../src/engine';
import { drainQueue } from '../src/queue/queue';
import { schedulerTick } from '../src/engine/dialer';
import { applyCallStatus } from '../src/engine/call-lifecycle';
import { handlePaymentWebhook } from '../src/services/billing';
import { signSandboxEvent } from '../src/providers/payments/adapters';
import { getBalance, reserveForCall, settleCall } from '../src/services/credits';

let app: Express;
const PW = 'Str0ngPassw0rd!';

interface Ctx {
  token: string;
  tenantId: string;
  userId: string;
}

async function register(email: string, company: string): Promise<Ctx> {
  const res = await request(app).post('/api/v1/auth/register').send({ name: 'Test Owner', email, password: PW, companyName: company, acceptTerms: true, country: 'US', timezone: 'UTC' });
  expect(res.status).toBe(201);
  return { token: res.body.accessToken, tenantId: res.body.tenant.id, userId: res.body.user.id };
}

const auth = (c: Ctx | string) => ({ authorization: `Bearer ${typeof c === 'string' ? c : c.token}` });

async function settleQueue(predicate: () => Promise<boolean>, timeoutMs = 20_000) {
  const start = Date.now();
  while (Date.now() - start < timeoutMs) {
    await drainQueue(20);
    if (await predicate()) return true;
    await new Promise((r) => setTimeout(r, 60));
  }
  return false;
}

async function publishableAgent(c: Ctx) {
  const create = await request(app)
    .post('/api/v1/agents')
    .set(auth(c))
    .send({ name: 'Test Agent', direction: 'outbound', config: { greeting: 'Hi {{first_name}}', systemPrompt: 'Be helpful.', voice: { provider: 'simulator', voiceId: 'demo-aria', voiceName: 'Aria', model: 'eleven_turbo_v2_5' }, tools: ['book_appointment'] } });
  expect(create.status).toBe(201);
  const pub = await request(app).post(`/api/v1/agents/${create.body.id}/publish`).set(auth(c)).send({ notes: 'v1' });
  expect(pub.status).toBe(200);
  return create.body.id as string;
}

async function completeCompliance(c: Ctx) {
  const r = await request(app)
    .patch('/api/v1/tenants/current')
    .set(auth(c))
    .send({ compliance: { allowedCountries: ['US'], acknowledgedTerms: true, dncListReviewed: true, aiDisclosureEnabled: true, callingHoursStart: '00:00', callingHoursEnd: '00:00' } });
  expect(r.status).toBe(200);
}

let A: Ctx;
let B: Ctx;

beforeAll(async () => {
  await runMigrations();
  await ensureBaseData();
  app = createApp();
  A = await register('owner-a@example.com', 'Tenant Alpha');
  B = await register('owner-b@example.com', 'Tenant Beta');
  const [scale] = await db.select().from(s.plans).where(eq(s.plans.slug, 'scale'));
  await db.update(s.tenants).set({ planId: scale!.id }).where(eq(s.tenants.id, A.tenantId));
});

afterAll(async () => {
  /* in-memory database is discarded with the worker */
});

describe('authentication & sessions', () => {
  it('rejects bad credentials without revealing account existence', async () => {
    const r1 = await request(app).post('/api/v1/auth/login').send({ email: 'owner-a@example.com', password: 'wrong' });
    const r2 = await request(app).post('/api/v1/auth/login').send({ email: 'nobody@example.com', password: 'wrong' });
    expect(r1.status).toBe(401);
    expect(r2.status).toBe(401);
    expect(r1.body.error.message).toBe(r2.body.error.message);
  });

  it('rotates refresh tokens and detects reuse', async () => {
    const login = await request(app).post('/api/v1/auth/login').send({ email: 'owner-a@example.com', password: PW });
    const cookie = login.headers['set-cookie']![0]!.split(';')[0]!;
    const r1 = await request(app).post('/api/v1/auth/refresh').set('cookie', cookie).set('x-requested-with', 'voxpilot');
    expect(r1.status).toBe(200);
    // A concurrent replay within the 30s grace window (parallel tabs) is tolerated…
    const grace = await request(app).post('/api/v1/auth/refresh').set('cookie', cookie).set('x-requested-with', 'voxpilot');
    expect(grace.status).toBe(200);
    // …but replaying a token rotated long ago is treated as theft and revokes the whole session family.
    await db.update(s.sessions).set({ rotatedAt: new Date(Date.now() - 120_000) }).where(sql`${s.sessions.rotatedAt} is not null`);
    const replay = await request(app).post('/api/v1/auth/refresh').set('cookie', cookie).set('x-requested-with', 'voxpilot');
    expect(replay.status).toBe(401);
    const newer = r1.headers['set-cookie']![0]!.split(';')[0]!;
    const r2 = await request(app).post('/api/v1/auth/refresh').set('cookie', newer).set('x-requested-with', 'voxpilot');
    expect(r2.status).toBe(401);
  });

  it('requires the CSRF header on cookie endpoints', async () => {
    const r = await request(app).post('/api/v1/auth/refresh');
    expect(r.status).toBe(403);
  });
});

describe('tenant isolation (IDOR)', () => {
  it('prevents cross-tenant reads and writes', async () => {
    const contact = await request(app).post('/api/v1/contacts').set(auth(A)).send({ firstName: 'Ada', phone: '+14155550111', consentStatus: 'granted' });
    expect(contact.status).toBe(201);
    const agentId = await publishableAgent(A);
    expect((await request(app).get(`/api/v1/contacts/${contact.body.id}`).set(auth(B))).status).toBe(404);
    expect((await request(app).patch(`/api/v1/contacts/${contact.body.id}`).set(auth(B)).send({ firstName: 'Hacked' })).status).toBe(404);
    expect((await request(app).get(`/api/v1/agents/${agentId}`).set(auth(B))).status).toBe(404);
    const listB = await request(app).get('/api/v1/contacts').set(auth(B));
    expect(listB.body.items.find((c: any) => c.id === contact.body.id)).toBeUndefined();
    // Attaching another tenant's contact to a campaign silently drops it.
    const bAgent = await publishableAgent(B);
    const camp = await request(app).post('/api/v1/campaigns').set(auth(B)).send({ name: 'Sneaky', agentId: bAgent, contactIds: [contact.body.id] });
    expect(camp.status).toBe(201);
    const recips = await request(app).get(`/api/v1/campaigns/${camp.body.id}/contacts`).set(auth(B));
    expect(recips.body.total).toBe(0);
    // Using another tenant's agent is rejected.
    expect((await request(app).post('/api/v1/campaigns').set(auth(B)).send({ name: 'X', agentId })).status).toBe(400);
  });

  it('ignores client-supplied tenant ids', async () => {
    const r = await request(app).get('/api/v1/tenants/current').set(auth(B)).query({ tenantId: A.tenantId });
    expect(r.body.id).toBe(B.tenantId);
  });
});

describe('RBAC & API keys', () => {
  it('enforces role permissions server-side', async () => {
    const inv = await request(app).post('/api/v1/tenants/current/invitations').set(auth(A)).send({ email: 'analyst@example.com', role: 'analyst' });
    expect(inv.status).toBe(201);
    const token = String(inv.body.inviteUrl).split('/invite/')[1];
    const accept = await request(app).post('/api/v1/auth/invitations/accept').send({ token, name: 'Ana Lyst', password: PW });
    expect(accept.status).toBe(200);
    const analyst = accept.body.accessToken as string;
    expect((await request(app).get('/api/v1/calls').set(auth(analyst))).status).toBe(200);
    expect((await request(app).post('/api/v1/agents').set(auth(analyst)).send({ name: 'Nope' })).status).toBe(403);
    expect((await request(app).get('/api/v1/billing/summary').set(auth(analyst))).status).toBe(403);
    expect((await request(app).get('/api/v1/admin/overview').set(auth(analyst))).status).toBe(403);
  });

  it('limits API keys to their scopes', async () => {
    const k = await request(app).post('/api/v1/api-keys').set(auth(A)).send({ name: 'ro', scopes: ['contacts:read'], expiresInDays: 30 });
    expect(k.status).toBe(201);
    expect(k.body.key).toMatch(/^vp_live_/);
    const listed = await request(app).get('/api/v1/api-keys').set(auth(A));
    expect(JSON.stringify(listed.body)).not.toContain(k.body.key);
    expect((await request(app).get('/api/v1/contacts').set(auth(k.body.key))).status).toBe(200);
    expect((await request(app).post('/api/v1/contacts').set(auth(k.body.key)).send({ phone: '+14155550122' })).status).toBe(403);
    expect((await request(app).get('/api/v1/agents').set(auth(k.body.key))).status).toBe(403);
    await request(app).delete(`/api/v1/api-keys/${k.body.id}`).set(auth(A));
    expect((await request(app).get('/api/v1/contacts').set(auth(k.body.key))).status).toBe(401);
  });
});

describe('credit ledger', () => {
  it('reserve and settle are idempotent and balanced', async () => {
    const before = await getBalance(A.tenantId);
    const [call] = await db.insert(s.calls).values({ tenantId: A.tenantId, direction: 'outbound', provider: 'simulator', idempotencyKey: `t:${Date.now()}`, status: 'queued' }).returning();
    await reserveForCall(A.tenantId, call!.id, 5);
    await reserveForCall(A.tenantId, call!.id, 5); // duplicate → no-op
    let bal = await getBalance(A.tenantId);
    expect(bal.available).toBe(before.available - 5);
    expect(bal.reserved).toBe(before.reserved + 5);
    await settleCall(A.tenantId, call!.id, 5, 2, 'test');
    await settleCall(A.tenantId, call!.id, 5, 2, 'test'); // duplicate → no-op
    bal = await getBalance(A.tenantId);
    expect(bal.available).toBe(before.available - 2);
    expect(bal.reserved).toBe(before.reserved);
    const entries = await db.select().from(s.creditLedger).where(eq(s.creditLedger.referenceId, call!.id));
    expect(entries.map((e) => e.type).sort()).toEqual(['consume', 'release', 'reserve']);
  });

  it('blocks reservations beyond the available balance', async () => {
    const { available } = await getBalance(B.tenantId);
    const [call] = await db.insert(s.calls).values({ tenantId: B.tenantId, direction: 'outbound', provider: 'simulator', idempotencyKey: `t2:${Date.now()}`, status: 'queued' }).returning();
    await expect(reserveForCall(B.tenantId, call!.id, available + 1)).rejects.toMatchObject({ status: 402 });
  });
});

describe('payments', () => {
  it('rejects forged webhooks and processes signed ones exactly once', async () => {
    const forged = await request(app).post('/api/v1/webhooks/payments/sandbox').set('x-sandbox-signature', 't=1,v1=deadbeef').send({ id: 'evt', type: 'payment.succeeded' });
    expect(forged.status).toBe(400);
    const [pkg] = await db.select().from(s.creditPackages).limit(1);
    const co = await request(app).post('/api/v1/billing/credits/purchase').set(auth(A)).send({ packageId: pkg!.id, provider: 'sandbox' });
    expect(co.status).toBe(200);
    const before = await getBalance(A.tenantId);
    const body = JSON.stringify({ id: 'sbx_evt_test_1', type: 'payment.succeeded', paymentId: co.body.paymentId });
    const r1 = await handlePaymentWebhook('sandbox', Buffer.from(body), { 'x-sandbox-signature': signSandboxEvent(body) });
    const r2 = await handlePaymentWebhook('sandbox', Buffer.from(body), { 'x-sandbox-signature': signSandboxEvent(body) });
    expect(r1.ok).toBe(true);
    expect(r2.duplicate).toBe(true);
    const after = await getBalance(A.tenantId);
    expect(after.available - before.available).toBe(pkg!.credits + pkg!.bonusCredits);
    const pay = await request(app).get(`/api/v1/billing/payments/${co.body.paymentId}`).set(auth(A));
    expect(pay.body.status).toBe('paid');
  });
});

describe('call lifecycle & campaigns', () => {
  it('dedupes provider callbacks', async () => {
    const [call] = await db.insert(s.calls).values({ tenantId: A.tenantId, direction: 'outbound', provider: 'simulator', idempotencyKey: `dup:${Date.now()}`, status: 'initiated' }).returning();
    const first = await applyCallStatus(call!.id, 'ringing', { dedupeKey: 'CA1:ringing:1' });
    const again = await applyCallStatus(call!.id, 'ringing', { dedupeKey: 'CA1:ringing:1' });
    const regress = await applyCallStatus(call!.id, 'initiated', { dedupeKey: 'CA1:initiated:0' });
    expect(first.applied).toBe(true);
    expect(again.applied).toBe(false);
    expect(regress.applied).toBe(false);
    const evts = await db.select().from(s.callEvents).where(eq(s.callEvents.callId, call!.id));
    expect(evts.filter((e) => e.dedupeKey === 'CA1:ringing:1')).toHaveLength(1);
  });

  it('blocks launch until compliance is complete, then runs end-to-end', async () => {
    const agentId = await publishableAgent(A);
    const c1 = await request(app).post('/api/v1/contacts').set(auth(A)).send({ firstName: 'Grace', phone: '+12125550144', consentStatus: 'granted' });
    const c2 = await request(app).post('/api/v1/contacts').set(auth(A)).send({ firstName: 'Unk', phone: '+12125550145' }); // consent unknown
    const camp = await request(app)
      .post('/api/v1/campaigns')
      .set(auth(A))
      .send({ name: 'E2E', agentId, contactIds: [c1.body.id, c2.body.id], schedule: { weekdays: [0, 1, 2, 3, 4, 5, 6], windowStart: '00:00', windowEnd: '00:00', startAt: null, endAt: null }, retry: { maxAttempts: 1, retryDelayMinutes: 1, backoffMultiplier: 1, retryOn: [] } });
    expect(camp.status).toBe(201);
    const blocked = await request(app).post(`/api/v1/campaigns/${camp.body.id}/start`).set(auth(A));
    expect(blocked.status).toBe(400);
    expect(blocked.body.error.message).toMatch(/compliance/i);
    await completeCompliance(A);
    const v = await request(app).post(`/api/v1/campaigns/${camp.body.id}/validate`).set(auth(A));
    expect(v.body.eligible).toBe(1);
    expect(v.body.ineligible['Consent is missing or unknown']).toBe(1);
    const start = await request(app).post(`/api/v1/campaigns/${camp.body.id}/start`).set(auth(A));
    expect(start.status).toBe(200);
    await schedulerTick();
    const done = await settleQueue(async () => {
      const [c] = await db.select().from(s.campaigns).where(eq(s.campaigns.id, camp.body.id));
      return c?.status === 'completed';
    });
    if (!done) {
      console.log('JOBS', JSON.stringify(await db.select({ n: s.jobs.name, st: s.jobs.status, e: s.jobs.lastError, r: s.jobs.runAt }).from(s.jobs)));
      console.log('CC', JSON.stringify(await db.select().from(s.campaignContacts).where(eq(s.campaignContacts.campaignId, camp.body.id))));
      console.log('CALLS', JSON.stringify(await db.select({ st: s.calls.status, set: s.calls.settledAt }).from(s.calls).where(eq(s.calls.campaignId, camp.body.id))));
    }
    expect(done).toBe(true);
    const calls = await db.select().from(s.calls).where(eq(s.calls.campaignId, camp.body.id));
    expect(calls).toHaveLength(1);
    expect(calls[0]!.settledAt).not.toBeNull();
    expect(calls[0]!.toNumber).toBe('+12125550144');
    const { reserved } = await getBalance(A.tenantId);
    expect(reserved).toBe(0);
    const events = await db.select().from(s.domainEvents).where(and(eq(s.domainEvents.tenantId, A.tenantId), sql`${s.domainEvents.type} in ('call.completed','call.failed')`));
    expect(events.length).toBeGreaterThanOrEqual(1);
  });

  it('pause stops new calls from being dispatched', async () => {
    const agentId = await publishableAgent(A);
    const ids: string[] = [];
    for (let i = 0; i < 3; i++) ids.push((await request(app).post('/api/v1/contacts').set(auth(A)).send({ firstName: `P${i}`, phone: `+1312555017${i}`, consentStatus: 'granted' })).body.id);
    const camp = await request(app).post('/api/v1/campaigns').set(auth(A)).send({ name: 'Pause test', agentId, contactIds: ids, schedule: { weekdays: [0, 1, 2, 3, 4, 5, 6], windowStart: '00:00', windowEnd: '00:00', startAt: null, endAt: null } });
    expect((await request(app).post(`/api/v1/campaigns/${camp.body.id}/start`).set(auth(A))).status).toBe(200);
    expect((await request(app).post(`/api/v1/campaigns/${camp.body.id}/pause`).set(auth(A))).status).toBe(200);
    await schedulerTick();
    await drainQueue();
    const calls = await db.select().from(s.calls).where(eq(s.calls.campaignId, camp.body.id));
    expect(calls).toHaveLength(0);
  });
});

describe('recordings', () => {
  it('requires authorization, issues short-lived URLs, and rejects tampering', async () => {
    const [call] = await db.insert(s.calls).values({ tenantId: A.tenantId, direction: 'outbound', provider: 'simulator', idempotencyKey: `rec:${Date.now()}`, status: 'completed', durationSec: 12 }).returning();
    await db.insert(s.recordings).values({ callId: call!.id, tenantId: A.tenantId, storageKey: `tenants/${A.tenantId}/recordings/${call!.id}.wav`, source: 'simulator', durationSec: 12 });
    expect((await request(app).post(`/api/v1/calls/${call!.id}/recording-access`).set(auth(B))).status).toBe(404);
    const ok = await request(app).post(`/api/v1/calls/${call!.id}/recording-access`).set(auth(A));
    expect(ok.status).toBe(200);
    const file = await request(app).get(ok.body.url);
    expect(file.status).toBe(200);
    expect(file.headers['content-type']).toContain('audio/wav');
    const tampered = ok.body.url.replace(/.$/, (c: string) => (c === 'a' ? 'b' : 'a'));
    expect((await request(app).get(tampered)).status).toBe(403);
    const logged = await db.select().from(s.auditLogs).where(and(eq(s.auditLogs.action, 'calls.recording_accessed'), eq(s.auditLogs.tenantId, A.tenantId)));
    expect(logged.length).toBeGreaterThan(0);
  });
});

describe('knowledge base & SSRF', () => {
  it('indexes text sources and keeps retrieval tenant-scoped', async () => {
    const src = await request(app).post('/api/v1/knowledge/sources').set(auth(A)).send({ type: 'text', name: 'FAQ', content: 'Our warranty covers panels for 25 years. Financing starts at 4.99 percent APR for qualified buyers.' });
    expect(src.status).toBe(201);
    await settleQueue(async () => (await db.select().from(s.knowledgeSources).where(eq(s.knowledgeSources.id, src.body.id)))[0]?.status === 'ready');
    const hitA = await request(app).post('/api/v1/knowledge/search').set(auth(A)).send({ query: 'how long is the warranty', sourceIds: [src.body.id] });
    expect(hitA.body.items[0].content).toContain('25 years');
    const hitB = await request(app).post('/api/v1/knowledge/search').set(auth(B)).send({ query: 'how long is the warranty', sourceIds: [src.body.id] });
    expect(hitB.body.items).toHaveLength(0);
  });

  it('rejects internal URLs for ingestion and webhooks', async () => {
    const kb = await request(app).post('/api/v1/knowledge/sources').set(auth(A)).send({ type: 'url', url: 'http://127.0.0.1:4000/health/live', authorized: true });
    expect(kb.status).toBe(400);
    const md = await request(app).post('/api/v1/knowledge/sources').set(auth(A)).send({ type: 'url', url: 'http://169.254.169.254/latest/meta-data/', authorized: true });
    expect(md.status).toBe(400);
    const wh = await request(app).post('/api/v1/webhook-endpoints').set(auth(A)).send({ url: 'http://localhost:9999/hook', enabledEvents: ['call.completed'] });
    expect(wh.status).toBe(400);
  });

  it('rejects files whose contents do not match the extension', async () => {
    const r = await request(app).post('/api/v1/knowledge/sources').set(auth(A)).attach('file', Buffer.from('not a pdf'), 'fake.pdf');
    expect(r.status).toBe(400);
  });
});

describe('contacts import', () => {
  it('reports invalid, duplicate, suppressed and consent-unknown rows', async () => {
    await request(app).post('/api/v1/suppression').set(auth(A)).send({ phone: '+14155550177', reason: 'DNC' });
    const csv = ['Name,Phone,Opt In', 'Good One,+1 415 555 0170,yes', 'Bad Number,12345,yes', 'Dup,+14155550170,yes', 'Unknown,+14155550171,', 'Blocked,+14155550177,yes', 'Formula,=1+1,yes'].join('\n');
    const r = await request(app)
      .post('/api/v1/contacts/imports')
      .set(auth(A))
      .send({ fileName: 't.csv', csv, mapping: { name: 'Name', phone: 'Phone', consent: 'Opt In' }, dryRun: true });
    expect(r.status).toBe(200);
    expect(r.body.totals).toMatchObject({ rows: 6, invalid: 2, suppressed: 1, consentUnknown: 1 });
    expect(r.body.totals.duplicates).toBeGreaterThanOrEqual(1);
  });

  it('exports CSV with formula escaping and audit logging', async () => {
    await request(app).post('/api/v1/contacts').set(auth(A)).send({ firstName: '=HYPERLINK("x")', phone: '+14155550188' });
    const r = await request(app).get('/api/v1/contacts/export/csv').set(auth(A));
    expect(r.status).toBe(200);
    expect(r.text).toContain(`"'=HYPERLINK(""x"")"`);
  });
});

describe('health & platform', () => {
  it('exposes liveness and readiness', async () => {
    expect((await request(app).get('/health/live')).status).toBe(200);
    expect((await request(app).get('/health/ready')).body.database).toBe('ok');
  });
  it('publishes OpenAPI', async () => {
    const r = await request(app).get('/api/v1/openapi.json');
    expect(r.body.openapi).toBe('3.1.0');
  });
});
