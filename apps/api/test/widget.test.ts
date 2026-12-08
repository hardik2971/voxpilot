import { beforeAll, describe, expect, it } from 'vitest';
import request from 'supertest';
import { and, eq } from 'drizzle-orm';
import type { Express } from 'express';
import { runMigrations } from '../src/db/migrate';
import { ensureBaseData } from '../src/db/seed/base';
import { db } from '../src/db/client';
import * as s from '../src/db/schema';
import { createApp } from '../src/app';
import '../src/engine';
import { grantCredits } from '../src/services/credits';
import { originAllowed } from '../src/modules/widget';
import { sweepWidgetSessions, signWidgetSession } from '../src/engine/widget-engine';

let app: Express;
const PW = 'Str0ngPassw0rd!';
const SITE = 'https://shop.example.com';
const OTHER_SITE = 'https://blog.example.com';

interface Ctx {
  token: string;
  tenantId: string;
}

async function register(email: string, company: string): Promise<Ctx> {
  const res = await request(app).post('/api/v1/auth/register').send({ name: 'Widget Owner', email, password: PW, companyName: company, acceptTerms: true, country: 'US', timezone: 'UTC' });
  expect(res.status).toBe(201);
  return { token: res.body.accessToken, tenantId: res.body.tenant.id };
}
const auth = (c: Ctx | string) => ({ authorization: `Bearer ${typeof c === 'string' ? c : c.token}` });

async function publishedAgent(c: Ctx, name = 'Widget Agent') {
  const create = await request(app)
    .post('/api/v1/agents')
    .set(auth(c))
    .send({ name, direction: 'inbound', config: { greeting: 'Hi {{first_name}}, thanks for visiting {{company}}!', systemPrompt: 'Answer questions about solar.', voice: { provider: 'simulator', voiceId: 'demo-aria', voiceName: 'Aria', model: 'eleven_turbo_v2_5' }, tools: ['book_appointment'] } });
  expect(create.status).toBe(201);
  const pub = await request(app).post(`/api/v1/agents/${create.body.id}/publish`).set(auth(c)).send({ notes: 'v1' });
  expect(pub.status).toBe(200);
  return create.body.id as string;
}

async function createWidget(c: Ctx, agentId: string, body: Record<string, unknown> = {}) {
  const r = await request(app)
    .post('/api/v1/widgets')
    .set(auth(c))
    .send({ name: 'Homepage', agentId, allowedDomains: ['*.example.com', 'acme.test'], ...body });
  expect(r.status).toBe(201);
  return r.body as { id: string; publicKey: string; warnings: string[] };
}

async function startSession(key: string, origin = SITE, body: Record<string, unknown> = { consent: true }) {
  return request(app).post(`/api/v1/widget/${key}/sessions`).set('origin', origin).send(body);
}

let A: Ctx;
let B: Ctx;
let agentA: string;
let widget: { id: string; publicKey: string; warnings: string[] };

beforeAll(async () => {
  await runMigrations();
  await ensureBaseData();
  app = createApp();
  A = await register('widget-a@example.com', 'Widget Alpha');
  B = await register('widget-b@example.com', 'Widget Beta');
  const [scale] = await db.select().from(s.plans).where(eq(s.plans.slug, 'scale'));
  if (scale) await db.update(s.tenants).set({ planId: scale.id }).where(eq(s.tenants.id, A.tenantId));
  await grantCredits(A.tenantId, 1000, { description: 'test credits', idempotencyKey: 'widget-test-credits' });
  agentA = await publishedAgent(A);
  widget = await createWidget(A, agentA);
});

describe('widget origin allowlist', () => {
  it('matches exact hosts, wildcard subdomains and ports', () => {
    expect(originAllowed('https://shop.example.com', ['*.example.com'])).toBe(true);
    expect(originAllowed('https://a.b.example.com', ['*.example.com'])).toBe(true);
    expect(originAllowed('https://example.com', ['*.example.com'])).toBe(false);
    expect(originAllowed('https://evil-example.com', ['*.example.com'])).toBe(false);
    expect(originAllowed('https://example.com.evil.test', ['example.com'])).toBe(false);
    expect(originAllowed('http://localhost:3000', ['localhost:3000'])).toBe(true);
    expect(originAllowed('http://localhost:4000', ['localhost:3000'])).toBe(false);
    expect(originAllowed('javascript:alert(1)', ['*'])).toBe(false);
    expect(originAllowed(null, ['example.com'])).toBe(false);
  });

  it('reflects allowed origins and blocks others', async () => {
    const ok = await request(app).get(`/api/v1/widget/${widget.publicKey}/config`).set('origin', SITE);
    expect(ok.status).toBe(200);
    expect(ok.headers['access-control-allow-origin']).toBe(SITE);
    expect(ok.body.available).toBe(true);
    expect(ok.body.settings.requireConsent).toBe(true);
    expect(JSON.stringify(ok.body)).not.toContain(A.tenantId);

    const blocked = await request(app).get(`/api/v1/widget/${widget.publicKey}/config`).set('origin', 'https://evil.test');
    expect(blocked.status).toBe(403);
    expect(blocked.body.error.code).toBe('origin_not_allowed');
    expect(blocked.headers['access-control-allow-origin']).toBeUndefined();

    const apex = await request(app).get(`/api/v1/widget/${widget.publicKey}/config`).set('origin', 'https://example.com');
    expect(apex.status).toBe(403);
    // Missing Origin with an allowlist configured (non-browser client) is rejected too.
    expect((await request(app).get(`/api/v1/widget/${widget.publicKey}/config`)).status).toBe(403);
  });

  it('answers preflight only for allowed origins', async () => {
    const pre = await request(app).options(`/api/v1/widget/${widget.publicKey}/sessions`).set('origin', SITE).set('access-control-request-method', 'POST').set('access-control-request-headers', 'content-type');
    expect(pre.status).toBe(204);
    expect(pre.headers['access-control-allow-origin']).toBe(SITE);
    expect(pre.headers['access-control-allow-headers']).toContain('authorization');
    const bad = await request(app).options(`/api/v1/widget/${widget.publicKey}/sessions`).set('origin', 'https://evil.test').set('access-control-request-method', 'POST');
    expect(bad.status).toBe(403);
    expect(bad.headers['access-control-allow-origin']).toBeUndefined();
  });

  it('an empty allowlist accepts any origin and is flagged', async () => {
    const open = await createWidget(A, agentA, { name: 'Open widget', allowedDomains: [] });
    expect(open.warnings).toContain('any_origin');
    const r = await request(app).get(`/api/v1/widget/${open.publicKey}/config`).set('origin', 'https://anything.test');
    expect(r.status).toBe(200);
    expect(r.headers['access-control-allow-origin']).toBe('https://anything.test');
  });

  it('serves the embed script with JS content type and cross-origin headers', async () => {
    const r = await request(app).get('/widget.js');
    expect(r.status).toBe(200);
    expect(r.headers['content-type']).toMatch(/application\/javascript/);
    expect(r.headers['cross-origin-resource-policy']).toBe('cross-origin');
    expect(r.headers['cache-control']).toMatch(/max-age/);
    expect(r.text).toContain('data-key');
    const again = await request(app).get('/widget.js').set('if-none-match', r.headers.etag!);
    expect(again.status).toBe(304);
  });
});

describe('widget sessions', () => {
  it('enforces consent', async () => {
    const r = await startSession(widget.publicKey, SITE, { consent: false });
    expect(r.status).toBe(400);
    expect(r.body.error.code).toBe('consent_required');
  });

  it('rejects oversized bodies', async () => {
    const r = await startSession(widget.publicKey, SITE, { consent: true, pageUrl: 'x'.repeat(40_000) });
    expect(r.status).toBe(413);
  });

  it('requires a session token scoped to its own session and origin', async () => {
    const s1 = await startSession(widget.publicKey);
    const s2 = await startSession(widget.publicKey);
    expect(s1.status).toBe(201);
    expect(s2.status).toBe(201);
    const turn = (id: string, token: string | null, origin = SITE) => {
      const r = request(app).post(`/api/v1/widget/sessions/${id}/turns`).set('origin', origin);
      if (token) r.set('authorization', `Bearer ${token}`);
      return r.send({ text: 'Hello there' });
    };
    expect((await turn(s1.body.sessionId, null)).status).toBe(401);
    expect((await turn(s1.body.sessionId, s2.body.token)).status).toBe(403);
    expect((await turn(s1.body.sessionId, `${s1.body.token}x`)).status).toBe(401);
    // A valid token replayed from another (also allowlisted) site is refused.
    expect((await turn(s1.body.sessionId, s1.body.token, OTHER_SITE)).status).toBe(403);
    // Forged claims for another tenant's widget cannot be signed without the server secret.
    const forged = signWidgetSession({ s: s1.body.sessionId, w: widget.id, t: B.tenantId, o: SITE }, 60).token;
    expect((await turn(s1.body.sessionId, forged)).status).toBe(403);
    expect((await turn(s1.body.sessionId, s1.body.token)).status).toBe(200);
    for (const x of [s1, s2]) {
      const end = await request(app).post(`/api/v1/widget/sessions/${x.body.sessionId}/end`).set('origin', SITE).set('authorization', `Bearer ${x.body.token}`).send({});
      expect(end.status).toBe(200);
    }
  });

  it('runs a full conversation through the post-call pipeline', async () => {
    const start = await startSession(widget.publicKey, SITE, { consent: true, name: 'Wendy Visitor', phone: '+14155550177', email: 'wendy@example.com', pageUrl: `${SITE}/pricing` });
    expect(start.status).toBe(201);
    expect(start.body.reply.text).toContain('Wendy');
    expect(start.body.offline).toBe(true);
    expect(start.body.voice).toBe('browser');
    const { sessionId, token } = start.body;
    const headers = { origin: SITE, authorization: `Bearer ${token}` };
    const t1 = await request(app).post(`/api/v1/widget/sessions/${sessionId}/turns`).set(headers).send({ text: 'What would solar panels cost for my house? Do you offer financing?' });
    expect(t1.status).toBe(200);
    expect(t1.body.reply.text.length).toBeGreaterThan(5);
    expect(t1.body.ended).toBe(false);
    const t2 = await request(app).post(`/api/v1/widget/sessions/${sessionId}/turns`).set(headers).send({ text: 'We own the home and our electric bill is around $250 a month. I am interested in the tax credit.' });
    expect(t2.status).toBe(200);
    const end = await request(app).post(`/api/v1/widget/sessions/${sessionId}/end`).set(headers).send({});
    expect(end.status).toBe(200);

    const [call] = await db.select().from(s.calls).where(eq(s.calls.id, sessionId));
    expect(call!.status).toBe('completed');
    expect(call!.channel).toBe('widget');
    expect(call!.provider).toBe('widget');
    expect(call!.engine).toBe('pipeline');
    expect(call!.widgetId).toBe(widget.id);
    expect(call!.settledAt).not.toBeNull();
    expect(call!.contactId).not.toBeNull();
    const [contact] = await db.select().from(s.contacts).where(eq(s.contacts.id, call!.contactId!));
    expect(contact!.phoneE164).toBe('+14155550177');
    expect(contact!.tags).toContain('website-widget');
    const [tr] = await db.select().from(s.transcripts).where(eq(s.transcripts.callId, sessionId));
    expect(tr!.text).toContain('financing');
    const [ins] = await db.select().from(s.callInsights).where(eq(s.callInsights.callId, sessionId));
    expect(ins!.summary.length).toBeGreaterThan(10);
    expect(ins!.keywords.length).toBeGreaterThan(0);
    const events = await db.select().from(s.domainEvents).where(and(eq(s.domainEvents.tenantId, A.tenantId), eq(s.domainEvents.type, 'widget.conversation.completed')));
    const ev = events.find((e) => (e.payload as any).data.call.id === sessionId);
    expect(ev).toBeTruthy();
    expect((ev!.payload as any).data.transcript).toContain('financing');
    const [w] = await db.select().from(s.widgets).where(eq(s.widgets.id, widget.id));
    expect(w!.conversationCount).toBeGreaterThanOrEqual(1);
    // Ending twice is harmless; further turns are refused.
    expect((await request(app).post(`/api/v1/widget/sessions/${sessionId}/end`).set(headers).send({})).status).toBe(200);
    expect((await request(app).post(`/api/v1/widget/sessions/${sessionId}/turns`).set(headers).send({ text: 'hi' })).status).toBe(409);

    // Visible to the tenant as a widget conversation.
    const conv = await request(app).get(`/api/v1/widgets/${widget.id}/conversations`).set(auth(A));
    expect(conv.status).toBe(200);
    expect(conv.body.items.some((c: any) => c.id === sessionId)).toBe(true);
  });

  it('ends the session when the agent ends the conversation', async () => {
    const start = await startSession(widget.publicKey);
    const r = await request(app).post(`/api/v1/widget/sessions/${start.body.sessionId}/turns`).set({ origin: SITE, authorization: `Bearer ${start.body.token}` }).send({ text: "That's all, thanks. Goodbye!" });
    expect(r.status).toBe(200);
    expect(r.body.ended).toBe(true);
    const [call] = await db.select().from(s.calls).where(eq(s.calls.id, start.body.sessionId));
    expect(call!.status).toBe('completed');
  });

  it('accepts a sendBeacon-style end with the token in a text/plain body', async () => {
    const start = await startSession(widget.publicKey);
    const r = await request(app).post(`/api/v1/widget/sessions/${start.body.sessionId}/end`).set('origin', SITE).set('content-type', 'text/plain').send(JSON.stringify({ token: start.body.token }));
    expect(r.status).toBe(200);
    const [call] = await db.select().from(s.calls).where(eq(s.calls.id, start.body.sessionId));
    expect(call!.status).toBe('completed');
    // No visitor speech → nothing billed.
    expect(call!.billableSec).toBe(0);
    expect(call!.creditsCharged).toBe(0);
  });

  it('enforces the maximum session duration', async () => {
    const short = await createWidget(A, agentA, { name: 'Short', settings: { maxSessionSec: 30 } });
    const start = await startSession(short.publicKey);
    expect(start.status).toBe(201);
    expect(start.body.maxSessionSec).toBe(30);
    await db.update(s.calls).set({ answeredAt: new Date(Date.now() - 45_000) }).where(eq(s.calls.id, start.body.sessionId));
    const r = await request(app).post(`/api/v1/widget/sessions/${start.body.sessionId}/turns`).set({ origin: SITE, authorization: `Bearer ${start.body.token}` }).send({ text: 'Are you still there?' });
    expect(r.status).toBe(200);
    expect(r.body.ended).toBe(true);
    expect(r.body.reason).toBe('max_duration');
    const [call] = await db.select().from(s.calls).where(eq(s.calls.id, start.body.sessionId));
    expect(call!.status).toBe('completed');
    expect(call!.durationSec).toBeLessThanOrEqual(30);
  });

  it('finalizes abandoned sessions from the periodic sweep', async () => {
    const start = await startSession(widget.publicKey);
    await db.update(s.calls).set({ updatedAt: new Date(Date.now() - 10 * 60_000) }).where(eq(s.calls.id, start.body.sessionId));
    const closed = await sweepWidgetSessions();
    expect(closed).toBeGreaterThanOrEqual(1);
    const [call] = await db.select().from(s.calls).where(eq(s.calls.id, start.body.sessionId));
    expect(call!.status).toBe('completed');
  });

  it('refuses sessions when the widget is disabled', async () => {
    const w = await createWidget(A, agentA, { name: 'Disabled' });
    expect((await request(app).patch(`/api/v1/widgets/${w.id}`).set(auth(A)).send({ isActive: false })).status).toBe(200);
    const cfg = await request(app).get(`/api/v1/widget/${w.publicKey}/config`).set('origin', SITE);
    expect(cfg.body.available).toBe(false);
    expect((await startSession(w.publicKey)).status).toBe(409);
  });
});

describe('tenant widget API', () => {
  it('validates, updates partially and regenerates keys', async () => {
    expect((await request(app).post('/api/v1/widgets').set(auth(A)).send({ name: 'Bad', agentId: agentA, allowedDomains: ['https://bad domain'] })).status).toBe(400);
    const w = await createWidget(A, agentA, { name: 'Pricing page', appearance: { primaryColor: '#0EA5E9', title: 'Questions?' } });
    const patched = await request(app).patch(`/api/v1/widgets/${w.id}`).set(auth(A)).send({ appearance: { buttonLabel: 'Ask us' } });
    expect(patched.status).toBe(200);
    expect(patched.body.appearance.primaryColor).toBe('#0EA5E9');
    expect(patched.body.appearance.buttonLabel).toBe('Ask us');
    const regen = await request(app).post(`/api/v1/widgets/${w.id}/regenerate-key`).set(auth(A));
    expect(regen.body.publicKey).not.toBe(w.publicKey);
    expect((await request(app).get(`/api/v1/widget/${w.publicKey}/config`).set('origin', SITE)).status).toBe(404);
    const logs = await db.select().from(s.auditLogs).where(and(eq(s.auditLogs.tenantId, A.tenantId), eq(s.auditLogs.action, 'widgets.key_regenerated')));
    expect(logs.length).toBe(1);
  });

  it('isolates widgets between tenants', async () => {
    expect((await request(app).get(`/api/v1/widgets/${widget.id}`).set(auth(B))).status).toBe(404);
    expect((await request(app).patch(`/api/v1/widgets/${widget.id}`).set(auth(B)).send({ name: 'Hijacked' })).status).toBe(404);
    expect((await request(app).delete(`/api/v1/widgets/${widget.id}`).set(auth(B))).status).toBe(404);
    expect((await request(app).post(`/api/v1/widgets/${widget.id}/regenerate-key`).set(auth(B))).status).toBe(404);
    expect((await request(app).get(`/api/v1/widgets/${widget.id}/conversations`).set(auth(B))).status).toBe(404);
    const list = await request(app).get('/api/v1/widgets').set(auth(B));
    expect(list.status).toBe(200);
    expect(list.body.items).toHaveLength(0);
    // Another tenant's agent cannot be attached.
    expect((await request(app).post('/api/v1/widgets').set(auth(B)).send({ name: 'Steal', agentId: agentA })).status).toBe(400);
    const mine = await request(app).get('/api/v1/widgets').set(auth(A));
    expect(mine.body.items.length).toBeGreaterThan(0);
  });
});
