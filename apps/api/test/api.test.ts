import { beforeAll, describe, expect, it } from 'vitest';
import request from 'supertest';
import { eq } from 'drizzle-orm';
import type { Express } from 'express';
import { runMigrations } from '../src/db/migrate';
import { ensureBaseData } from '../src/db/seed/base';
import { db } from '../src/db/client';
import * as s from '../src/db/schema';
import { createApp } from '../src/app';
import '../src/engine';
import { drainQueue } from '../src/queue/queue';
import { ipAllowed, parseIpRule } from '../src/lib/ip-allowlist';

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

async function makeKey(c: Ctx, body: Record<string, unknown>) {
  const r = await request(app).post('/api/v1/api-keys').set(auth(c)).send({ name: 'test key', expiresInDays: 30, ...body });
  expect(r.status).toBe(201);
  return r.body as { id: string; key: string; ipAllowlist: string[]; rateLimitPerMin: number };
}

async function publishedAgent(c: Ctx) {
  const create = await request(app)
    .post('/api/v1/agents')
    .set(auth(c))
    .send({ name: 'API Agent', direction: 'outbound', config: { greeting: 'Hi {{first_name}}', systemPrompt: 'Be helpful.', voice: { provider: 'simulator', voiceId: 'demo-aria', voiceName: 'Aria', model: 'eleven_turbo_v2_5' } } });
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
let agentId: string;

beforeAll(async () => {
  await runMigrations();
  await ensureBaseData();
  app = createApp();
  A = await register('api-owner-a@example.com', 'API Alpha');
  B = await register('api-owner-b@example.com', 'API Beta');
  const [scale] = await db.select().from(s.plans).where(eq(s.plans.slug, 'scale'));
  await db.update(s.tenants).set({ planId: scale!.id }).where(eq(s.tenants.id, A.tenantId));
  await completeCompliance(A);
  agentId = await publishedAgent(A);
});

describe('API key scopes', () => {
  it('allows scoped endpoints and denies the rest (including new scopes)', async () => {
    const credits = await makeKey(A, { scopes: ['credits:read'] });
    const summary = await request(app).get('/api/v1/billing/summary').set(auth(credits.key));
    expect(summary.status).toBe(200);
    expect(summary.body.credits).toHaveProperty('available');
    expect((await request(app).get('/api/v1/billing/ledger').set(auth(credits.key))).status).toBe(200);
    expect((await request(app).get('/api/v1/calls').set(auth(credits.key))).status).toBe(403);
    // User-only billing areas reject keys even though billing.view is granted.
    expect((await request(app).get('/api/v1/billing/invoices').set(auth(credits.key))).body.error.code).toBe('api_key_not_allowed');
    expect((await request(app).post('/api/v1/billing/checkout').set(auth(credits.key)).send({})).status).toBe(403);

    const hooks = await makeKey(A, { scopes: ['webhooks:read', 'webhooks:write'] });
    const ep = await request(app)
      .post('/api/v1/webhook-endpoints')
      .set(auth(hooks.key))
      .send({ url: 'https://8.8.8.8/hook', enabledEvents: ['call.completed'], filters: { agentIds: [agentId, agentId], formIds: [] } });
    expect(ep.status).toBe(201);
    expect(ep.body.filters).toEqual({ agentIds: [agentId] });
    expect(ep.body.secret).toMatch(/^whsec_/);
    const patched = await request(app).patch(`/api/v1/webhook-endpoints/${ep.body.id}`).set(auth(hooks.key)).send({ filters: { nodeIds: ['node-1'] } });
    expect(patched.status).toBe(200);
    expect(patched.body.filters).toEqual({ nodeIds: ['node-1'] });
    expect(patched.body.enabledEvents).toEqual(['call.completed']);
    const listed = await request(app).get('/api/v1/webhook-endpoints').set(auth(hooks.key));
    expect(listed.body.items[0].filters).toEqual({ nodeIds: ['node-1'] });
    expect(JSON.stringify(listed.body)).not.toContain('encryptedSecret');
    // webhooks:* maps to integrations.* — key management, workflows, members, admin stay closed.
    expect((await request(app).get('/api/v1/api-keys').set(auth(hooks.key))).status).toBe(403);
    expect((await request(app).post('/api/v1/api-keys').set(auth(hooks.key)).send({ name: 'escalate', scopes: ['contacts:write'] })).status).toBe(403);
    expect((await request(app).get('/api/v1/workflows').set(auth(hooks.key))).status).toBe(403);
    expect((await request(app).get('/api/v1/tenants/current/members').set(auth(hooks.key))).status).toBe(403);
    expect((await request(app).get('/api/v1/admin/overview').set(auth(hooks.key))).status).toBe(403);
    expect((await request(app).get('/api/v1/kyc').set(auth(hooks.key))).status).toBe(403);
    expect((await request(app).put('/api/v1/whatsapp/connection').set(auth(hooks.key)).send({})).status).toBe(403);

    const agentsW = await makeKey(A, { scopes: ['agents:write'] });
    expect((await request(app).post('/api/v1/agents').set(auth(agentsW.key)).send({ name: 'Key-made agent' })).status).toBe(201);
    expect((await request(app).get('/api/v1/contacts').set(auth(agentsW.key))).status).toBe(403);

    const forms = await makeKey(A, { scopes: ['forms:read'] });
    expect((await request(app).get('/api/v1/forms').set(auth(forms.key))).status).not.toBe(403);
    expect((await request(app).post('/api/v1/forms').set(auth(forms.key)).send({ name: 'x' })).status).toBe(403);

    const readCalls = await makeKey(A, { scopes: ['calls:read'] });
    expect((await request(app).post('/api/v1/calls').set(auth(readCalls.key)).send({ agentId, phone: '+14155550140' })).status).toBe(403);
    expect((await request(app).post('/api/v1/campaigns').set(auth(readCalls.key)).send({})).status).toBe(403);

    // calls:write does not grant campaign management.
    const callW = await makeKey(A, { scopes: ['calls:write'] });
    expect((await request(app).post('/api/v1/campaigns').set(auth(callW.key)).send({ name: 'nope', agentId })).status).toBe(403);
  });

  it('validates and updates key settings', async () => {
    const bad = await request(app).post('/api/v1/api-keys').set(auth(A)).send({ name: 'bad', scopes: ['calls:read'], ipAllowlist: ['10.0.0.0/33'] });
    expect(bad.status).toBe(400);
    const tooMany = await request(app).post('/api/v1/api-keys').set(auth(A)).send({ name: 'many', scopes: ['calls:read'], ipAllowlist: Array.from({ length: 21 }, (_, i) => `10.0.0.${i}`) });
    expect(tooMany.status).toBe(400);
    expect((await request(app).post('/api/v1/api-keys').set(auth(A)).send({ name: 'slow', scopes: ['calls:read'], rateLimitPerMin: 5 })).status).toBe(400);
    const k = await makeKey(A, { scopes: ['calls:read'] });
    expect(k.rateLimitPerMin).toBe(100);
    expect(k.ipAllowlist).toEqual([]);
    const upd = await request(app).patch(`/api/v1/api-keys/${k.id}`).set(auth(A)).send({ ipAllowlist: ['203.0.113.7', '2001:DB8::/32'], rateLimitPerMin: 250, scopes: ['calls:read', 'calls:write'] });
    expect(upd.status).toBe(200);
    expect(upd.body).toMatchObject({ ipAllowlist: ['203.0.113.7', '2001:db8::/32'], rateLimitPerMin: 250, scopes: ['calls:read', 'calls:write'] });
    expect((await request(app).patch(`/api/v1/api-keys/${k.id}`).set(auth(B)).send({ rateLimitPerMin: 300 })).status).toBe(404);
    const list = await request(app).get('/api/v1/api-keys').set(auth(A));
    expect(list.body.items.find((i: any) => i.id === k.id)).toMatchObject({ rateLimitPerMin: 250, lastUsedAt: null });
  });
});

describe('IP allowlist', () => {
  it('matches exact, CIDR and IPv6 rules', () => {
    expect(parseIpRule('10.0.0.0/8')).toBe('10.0.0.0/8');
    expect(parseIpRule('300.1.1.1')).toBeNull();
    expect(parseIpRule('::1/129')).toBeNull();
    expect(ipAllowed('::ffff:10.1.2.3', ['10.0.0.0/8'])).toBe(true);
    expect(ipAllowed('2001:db8::1', ['2001:db8::/32'])).toBe(true);
    expect(ipAllowed('2001:db9::1', ['2001:db8::/32'])).toBe(false);
    expect(ipAllowed('1.2.3.4', [])).toBe(true);
  });

  it('enforces the allowlist on requests (trust proxy honoured)', async () => {
    const k = await makeKey(A, { scopes: ['calls:read'], ipAllowlist: ['10.0.0.0/8', '198.51.100.7', '2001:db8::/32'] });
    const call = (ip: string) => request(app).get('/api/v1/calls').set(auth(k.key)).set('x-forwarded-for', ip);
    expect((await call('10.20.30.40')).status).toBe(200);
    expect((await call('198.51.100.7')).status).toBe(200);
    expect((await call('2001:db8:abcd::42')).status).toBe(200);
    const denied = await call('192.168.1.1');
    expect(denied.status).toBe(403);
    expect(denied.body.error.code).toBe('ip_not_allowed');
    expect((await call('198.51.100.8')).status).toBe(403);
    expect((await call('2001:db9::1')).status).toBe(403);
  });
});

describe('per-key rate limit', () => {
  it('returns 429 with RateLimit headers once the per-minute limit is used', async () => {
    const k = await makeKey(A, { scopes: ['calls:read'], rateLimitPerMin: 10 });
    for (let i = 0; i < 10; i++) {
      const r = await request(app).get('/api/v1/calls').set(auth(k.key));
      expect(r.status).toBe(200);
      if (i === 0) {
        expect(r.headers['ratelimit-policy']).toContain('10');
        expect(r.headers['ratelimit']).toBeTruthy();
      }
    }
    const limited = await request(app).get('/api/v1/calls').set(auth(k.key));
    expect(limited.status).toBe(429);
    expect(limited.body.error.code).toBe('rate_limited');
    expect(limited.headers['retry-after']).toBeTruthy();
    // Another key is unaffected.
    const other = await makeKey(A, { scopes: ['calls:read'] });
    expect((await request(app).get('/api/v1/calls').set(auth(other.key))).status).toBe(200);
  });
});

describe('POST /calls', () => {
  let callKey: string;
  beforeAll(async () => {
    callKey = (await makeKey(A, { scopes: ['calls:read', 'calls:write', 'contacts:write'], rateLimitPerMin: 1000 })).key;
  });

  it('blocks numbers on the do-not-call list', async () => {
    await request(app).post('/api/v1/suppression').set(auth(A)).send({ phone: '+14155550161', reason: 'DNC request' });
    const r = await request(app).post('/api/v1/calls').set(auth(callKey)).send({ agentId, phone: '+14155550161', consent: { status: 'granted', source: 'web form' } });
    expect(r.status).toBe(422);
    expect(r.body.error.code).toBe('call_blocked');
    expect(r.body.error.message).toMatch(/do-not-call/i);
    // A blocked request leaves no CRM record behind.
    const [c] = await db.select().from(s.contacts).where(eq(s.contacts.phoneE164, '+14155550161'));
    expect(c).toBeUndefined();
  });

  it('blocks contacts without consent', async () => {
    const r = await request(app).post('/api/v1/calls').set(auth(callKey)).send({ agentId, phone: '+14155550162' });
    expect(r.status).toBe(422);
    expect(r.body.error.message).toMatch(/consent/i);
    const contact = await request(app).post('/api/v1/contacts').set(auth(A)).send({ firstName: 'Una', phone: '+14155550163', consentStatus: 'unknown' });
    const r2 = await request(app).post('/api/v1/calls').set(auth(callKey)).send({ agentId, contactId: contact.body.id });
    expect(r2.status).toBe(422);
  });

  it('enforces tenant compliance settings and validates input', async () => {
    const otherKey = (await makeKey(B, { scopes: ['calls:write'] })).key;
    const bAgent = await publishedAgent(B);
    const r = await request(app).post('/api/v1/calls').set(auth(otherKey)).send({ agentId: bAgent, phone: '+14155550164', consent: { status: 'granted', source: 'form' } });
    expect(r.status).toBe(422);
    expect(r.body.error.details.gaps.length).toBeGreaterThan(0);
    // Cross-tenant agent ids are invisible.
    expect((await request(app).post('/api/v1/calls').set(auth(otherKey)).send({ agentId, phone: '+14155550164' })).status).toBe(404);
    expect((await request(app).post('/api/v1/calls').set(auth(callKey)).send({ agentId, phone: '+14155550165', contactId: agentId })).status).toBe(400);
    expect((await request(app).post('/api/v1/calls').set(auth(callKey)).set('idempotency-key', 'bad key!').send({ agentId, phone: '+14155550165' })).status).toBe(400);
  });

  it('places a call, is idempotent, and hangs up idempotently', async () => {
    const body = { agentId, phone: '+1 (415) 555-0166', variables: { first_name: 'Grace', plan: 'pro' }, metadata: { crmId: 'abc-123' }, consent: { status: 'granted', source: 'signup form' } };
    const first = await request(app).post('/api/v1/calls').set(auth(callKey)).set('idempotency-key', 'order-0001-call').send(body);
    expect(first.status).toBe(201);
    expect(first.body).toMatchObject({ toNumber: '+14155550166', channel: 'phone', direction: 'outbound', agentId, simulated: true, firstName: 'Grace' });
    const again = await request(app).post('/api/v1/calls').set(auth(callKey)).set('idempotency-key', 'order-0001-call').send(body);
    expect(again.status).toBe(200);
    expect(again.body.id).toBe(first.body.id);
    expect(again.headers['idempotent-replayed']).toBe('true');
    const rows = await db.select().from(s.calls).where(eq(s.calls.toNumber, '+14155550166'));
    expect(rows).toHaveLength(1);
    expect(rows[0]!.creditsReserved).toBeGreaterThan(0);
    const [evt] = await db.select().from(s.callEvents).where(eq(s.callEvents.eventType, 'api.requested'));
    expect(evt!.payload).toMatchObject({ metadata: { crmId: 'abc-123' } });
    const h1 = await request(app).post(`/api/v1/calls/${first.body.id}/hangup`).set(auth(callKey));
    expect(h1.status).toBe(200);
    expect(['canceled', 'completed']).toContain(h1.body.status);
    const h2 = await request(app).post(`/api/v1/calls/${first.body.id}/hangup`).set(auth(callKey));
    expect(h2.status).toBe(200);
    expect(h2.body.alreadyEnded).toBe(true);
    expect((await request(app).post(`/api/v1/calls/${first.body.id}/hangup`).set(auth(B))).status).toBe(404);
    await drainQueue(50);
  });

  it('lets dashboard users with campaigns.manage trigger calls', async () => {
    const contact = await request(app).post('/api/v1/contacts').set(auth(A)).send({ firstName: 'Ida', phone: '+14155550167', consentStatus: 'granted', consentSource: 'web' });
    const r = await request(app).post('/api/v1/calls').set(auth(A)).send({ agentId, contactId: contact.body.id });
    expect(r.status).toBe(201);
    expect(r.body.contactId).toBe(contact.body.id);
  });
});

describe('GET /calls filters', () => {
  it('filters by channel and keyword and returns channel/engine', async () => {
    const base = { tenantId: A.tenantId, direction: 'inbound', provider: 'simulator', status: 'completed' } as const;
    await db.insert(s.calls).values([
      { ...base, channel: 'widget', engine: 'openai_realtime', idempotencyKey: `w:${Date.now()}`, conversation: [{ speaker: 'caller', text: 'I need a refund for my panels', at: 1 }] },
      { ...base, channel: 'sip', idempotencyKey: `s:${Date.now()}` },
    ]);
    const k = (await makeKey(A, { scopes: ['calls:read'] })).key;
    const w = await request(app).get('/api/v1/calls?channel=widget').set(auth(k));
    expect(w.status).toBe(200);
    expect(w.body.items.length).toBe(1);
    expect(w.body.items[0]).toMatchObject({ channel: 'widget', engine: 'openai_realtime' });
    const multi = await request(app).get('/api/v1/calls?channel=widget,sip').set(auth(k));
    expect(multi.body.items.length).toBe(2);
    const phone = await request(app).get('/api/v1/calls?channel=phone').set(auth(k));
    expect(phone.body.items.every((i: any) => i.channel === 'phone')).toBe(true);
    const kw = await request(app).get('/api/v1/calls?keyword=refund').set(auth(k));
    expect(kw.body.items.map((i: any) => i.channel)).toEqual(['widget']);
    const none = await request(app).get('/api/v1/calls?keyword=100%25').set(auth(k));
    expect(none.status).toBe(200);
  });
});

describe('OpenAPI & playground', () => {
  it('serves a valid OpenAPI 3.1 document covering the public surface', async () => {
    const r = await request(app).get('/api/v1/openapi.json');
    expect(r.status).toBe(200);
    const doc = r.body;
    expect(doc.openapi).toBe('3.1.0');
    expect(doc.components.securitySchemes.apiKey).toMatchObject({ type: 'http', scheme: 'bearer' });
    for (const [p, m] of [
      ['/calls', 'post'],
      ['/calls', 'get'],
      ['/calls/{id}/hangup', 'post'],
      ['/campaigns/{id}/start', 'post'],
      ['/agents', 'post'],
      ['/billing/summary', 'get'],
      ['/billing/ledger', 'get'],
      ['/webhook-endpoints', 'post'],
      ['/forms', 'get'],
      ['/forms/{id}/submissions', 'get'],
      ['/messages', 'post'],
    ] as const) {
      expect(doc.paths[p]?.[m], `${m} ${p}`).toBeTruthy();
    }
    const refs = new Set<string>();
    const walk = (v: unknown) => {
      if (Array.isArray(v)) v.forEach(walk);
      else if (v && typeof v === 'object') for (const [k, x] of Object.entries(v)) k === '$ref' ? refs.add(String(x)) : walk(x);
    };
    walk(doc);
    for (const ref of refs) expect(doc.components.schemas[ref.replace('#/components/schemas/', '')], ref).toBeTruthy();
    for (const [p, item] of Object.entries<any>(doc.paths)) {
      expect(p.startsWith('/')).toBe(true);
      for (const op of Object.values<any>(item)) {
        expect(op.security?.[0]?.apiKey?.length).toBeGreaterThan(0);
        expect(op.responses['429']).toBeTruthy();
      }
    }
    expect(doc.paths['/calls'].post.parameters.some((x: any) => x.name === 'Idempotency-Key')).toBe(true);
    expect(doc.components.schemas.TriggerCallInput.properties.agentId).toBeTruthy();
    expect(doc.webhooks['call.completed']).toBeTruthy();
  });

  it('serves the Swagger UI playground without inline scripts', async () => {
    const html = await request(app).get('/api/docs/');
    expect(html.status).toBe(200);
    expect(html.headers['content-type']).toContain('text/html');
    expect(html.text).toContain('swagger-ui-bundle.js');
    expect(html.text).not.toMatch(/<script>(?!<\/script>)/);
    expect(html.headers['content-security-policy']).toContain("script-src 'self'");
    const init = await request(app).get('/api/docs/init.js');
    expect(init.text).toContain('/api/v1/openapi.json');
    expect(init.text).toContain('persistAuthorization: true');
    expect((await request(app).get('/api/docs/assets/swagger-ui-bundle.js')).status).toBe(200);
    expect((await request(app).get('/api/docs')).status).toBe(301);
  });
});
