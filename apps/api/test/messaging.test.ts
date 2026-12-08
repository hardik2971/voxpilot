import crypto from 'node:crypto';
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import request from 'supertest';
import { and, eq, sql } from 'drizzle-orm';
import type { Express } from 'express';

// Spy on the Google Sheets contract used by the append_google_sheet workflow action.
const appendSheetRowSpy = vi.fn(async (_tenantId: string, _opts: any) => ({ ok: true, mode: 'sandbox' as const, message: 'Row appended (test)' }));
vi.mock('../src/services/google', async (importOriginal) => ({ ...(await importOriginal<Record<string, unknown>>()), appendSheetRow: (t: string, o: any) => appendSheetRowSpy(t, o) }));

import { renderTemplateBody, templateVariableCount, templateVariableIssue } from '@voxpilot/shared';
import { runMigrations } from '../src/db/migrate';
import { ensureBaseData } from '../src/db/seed/base';
import { db } from '../src/db/client';
import * as s from '../src/db/schema';
import { createApp } from '../src/app';
import '../src/engine';
import { config } from '../src/config';
import { drainQueue } from '../src/queue/queue';
import { computeTwilioSignature } from '../src/providers/telephony/twilio';
import { isForwardStatus } from '../src/services/messaging';

let app: Express;
const PW = 'Str0ngPassw0rd!';
interface Ctx {
  token: string;
  tenantId: string;
}
const auth = (c: Ctx | string) => ({ authorization: `Bearer ${typeof c === 'string' ? c : c.token}` });

async function register(email: string, company: string): Promise<Ctx> {
  const res = await request(app).post('/api/v1/auth/register').send({ name: 'Test Owner', email, password: PW, companyName: company, acceptTerms: true, country: 'US', timezone: 'UTC' });
  expect(res.status).toBe(201);
  return { token: res.body.accessToken, tenantId: res.body.tenant.id };
}

async function contact(c: Ctx, phone: string, firstName = 'Ada', consentStatus = 'granted') {
  const r = await request(app).post('/api/v1/contacts').set(auth(c)).send({ firstName, lastName: 'Lovelace', phone, consentStatus });
  expect(r.status).toBe(201);
  return r.body.id as string;
}

/** Run everything queued, including delayed jobs (sandbox progression, template review). */
async function fastForward(rounds = 3) {
  for (let i = 0; i < rounds; i++) {
    await db.execute(sql`update jobs set run_at = now() where status = 'pending'`);
    await drainQueue(30);
  }
}

const realFetch = globalThis.fetch;
type FetchHandler = (url: string, init?: RequestInit) => { status?: number; body: unknown } | undefined;
let fetchHandler: FetchHandler = () => undefined;
const fetchCalls: { url: string; init?: RequestInit }[] = [];

let A: Ctx; // sandbox
let B: Ctx; // meta
let C: Ctx; // twilio
let D: Ctx; // workflows

beforeAll(async () => {
  await runMigrations();
  await ensureBaseData();
  app = createApp();
  globalThis.fetch = (async (input: any, init?: RequestInit) => {
    const url = typeof input === 'string' ? input : input.url;
    fetchCalls.push({ url, init });
    const r = fetchHandler(url, init);
    if (!r) throw new Error(`Unexpected fetch in test: ${url}`);
    return new Response(JSON.stringify(r.body), { status: r.status ?? 200, headers: { 'content-type': 'application/json' } });
  }) as typeof fetch;
  A = await register('wa-a@example.com', 'WA Alpha');
  B = await register('wa-b@example.com', 'WA Beta');
  C = await register('wa-c@example.com', 'WA Gamma');
  D = await register('wa-d@example.com', 'WA Delta');
});

afterAll(() => {
  globalThis.fetch = realFetch;
});

beforeEach(() => {
  fetchCalls.length = 0;
});

describe('template variables', () => {
  it('counts, validates and renders positional variables', () => {
    expect(templateVariableCount('Hi {{1}}, see you {{2}}')).toBe(2);
    expect(renderTemplateBody('Hi {{1}}, see you {{ 2 }}', ['Ada', 'Monday'])).toBe('Hi Ada, see you Monday');
    expect(renderTemplateBody('Hi {{1}} {{2}}', ['Ada'])).toBe('Hi Ada {{2}}');
    expect(templateVariableIssue('Hi {{1}} {{3}}')).toMatch(/missing \{\{2\}\}/);
    expect(templateVariableIssue('Hi {{1}}')).toBeNull();
  });
  it('only applies forward status transitions', () => {
    expect(isForwardStatus('sent', 'delivered')).toBe(true);
    expect(isForwardStatus('read', 'delivered')).toBe(false);
    expect(isForwardStatus('delivered', 'failed')).toBe(true);
    expect(isForwardStatus('read', 'failed')).toBe(false);
    expect(isForwardStatus('failed', 'read')).toBe(false);
  });
});

describe('sandbox connection, templates and sending', () => {
  let adaId: string;
  let templateId: string;

  it('refuses to send before WhatsApp is connected', async () => {
    adaId = await contact(A, '+14155550111');
    const r = await request(app).post('/api/v1/messages').set(auth(A)).send({ contactId: adaId, body: 'hello' });
    expect(r.status).toBe(409);
    expect(r.body.error.code).toBe('whatsapp_not_connected');
  });

  it('connects the sandbox and shows webhook setup without secrets', async () => {
    const put = await request(app).put('/api/v1/whatsapp/connection').set(auth(A)).send({ provider: 'sandbox', displayNumber: '+1 415 555 0100' });
    expect(put.status).toBe(200);
    expect(put.body.connection.mode).toBe('sandbox');
    const get = await request(app).get('/api/v1/whatsapp/connection').set(auth(A));
    expect(get.body.connected).toBe(true);
    expect(get.body.webhooks.metaUrl).toMatch(/\/api\/v1\/webhooks\/whatsapp\/meta$/);
    expect(get.body.webhooks.verifyToken).toBeTruthy();
    expect(JSON.stringify(get.body)).not.toMatch(/encrypted|accessToken/);
  });

  it('auto-approves sandbox templates after review', async () => {
    const bad = await request(app).post('/api/v1/whatsapp/templates').set(auth(A)).send({ name: 'bad_vars', body: 'Hi {{1}} {{3}}' });
    expect(bad.status).toBe(400);
    const r = await request(app).post('/api/v1/whatsapp/templates').set(auth(A)).send({ name: 'appt_confirm', category: 'UTILITY', body: 'Hi {{1}}, your visit is on {{2}}.' });
    expect(r.status).toBe(201);
    expect(r.body.status).toBe('pending');
    expect(r.body.variableCount).toBe(2);
    templateId = r.body.id;
    const early = await request(app).post('/api/v1/messages').set(auth(A)).send({ contactId: adaId, templateId, templateVars: ['Ada', 'Monday'] });
    expect(early.status).toBe(422);
    expect(early.body.error.code).toBe('template_not_approved');
    await fastForward();
    const list = await request(app).get('/api/v1/whatsapp/templates').set(auth(A));
    expect(list.body.items.find((t: any) => t.id === templateId).status).toBe('approved');
  });

  it('blocks free text outside the 24h window but allows approved templates', async () => {
    const free = await request(app).post('/api/v1/messages').set(auth(A)).send({ contactId: adaId, body: 'Hi there' });
    expect(free.status).toBe(422);
    expect(free.body.error.code).toBe('whatsapp_window_closed');
    // An inbound message 25h ago does not reopen the window.
    await db.insert(s.messages).values({ tenantId: A.tenantId, direction: 'inbound', contactId: adaId, toNumber: '+14155550100', fromNumber: '+14155550111', body: 'old', status: 'read', provider: 'simulator', providerMessageId: `old_${crypto.randomUUID()}`, source: 'inbound', createdAt: new Date(Date.now() - 25 * 3600_000) });
    expect((await request(app).post('/api/v1/messages').set(auth(A)).send({ contactId: adaId, body: 'Hi there' })).status).toBe(422);

    const missing = await request(app).post('/api/v1/messages').set(auth(A)).send({ contactId: adaId, templateId, templateVars: ['Ada'] });
    expect(missing.status).toBe(400);
    const ok = await request(app).post('/api/v1/messages').set(auth(A)).send({ contactId: adaId, templateId, templateVars: ['Ada', 'Monday 10am'] });
    expect(ok.status).toBe(202);
    expect(ok.body.body).toBe('Hi Ada, your visit is on Monday 10am.');
    expect(ok.body.status).toBe('queued');
    expect(ok.body.simulated).toBe(true);
  });

  it('progresses sandbox statuses sent → delivered → read via jobs', async () => {
    await drainQueue(10);
    const [m1] = await db.select().from(s.messages).where(and(eq(s.messages.tenantId, A.tenantId), eq(s.messages.direction, 'outbound')));
    expect(m1!.status).toBe('sent');
    expect(m1!.providerMessageId).toMatch(/^sandbox_/);
    await fastForward();
    const [m2] = await db.select().from(s.messages).where(eq(s.messages.id, m1!.id));
    expect(m2!.status).toBe('read');
    expect(fetchCalls.length).toBe(0); // the sandbox never calls a provider
  });

  it('opens the window after an inbound reply and masks the conversation per contact', async () => {
    const sim = await request(app).post('/api/v1/whatsapp/sandbox/inbound').set(auth(A)).send({ contactId: adaId, body: 'YES see you then' });
    expect(sim.status).toBe(201);
    const conv = await request(app).get(`/api/v1/whatsapp/conversations/${adaId}`).set(auth(A));
    expect(conv.body.window.open).toBe(true);
    expect(conv.body.unread).toBe(1);
    const list = await request(app).get('/api/v1/whatsapp/conversations').set(auth(A));
    expect(list.body.items[0].contactId).toBe(adaId);
    expect(list.body.items[0].unread).toBe(1);
    await request(app).post(`/api/v1/whatsapp/conversations/${adaId}/read`).set(auth(A)).expect(200);
    expect((await request(app).get('/api/v1/whatsapp/conversations').set(auth(A))).body.items[0].unread).toBe(0);
    const free = await request(app).post('/api/v1/messages').set(auth(A)).send({ contactId: adaId, body: 'Great, thanks!' });
    expect(free.status).toBe(202);
    const filtered = await request(app).get('/api/v1/messages').set(auth(A)).query({ contactId: adaId, direction: 'inbound' });
    expect(filtered.body.items.every((m: any) => m.direction === 'inbound')).toBe(true);
  });

  it('blocks suppressed contacts and denied/revoked consent', async () => {
    const bob = await contact(A, '+14155550122', 'Bob');
    const ok = await request(app).post('/api/v1/messages').set(auth(A)).send({ contactId: bob, templateId, templateVars: ['Bob', 'Tue'] });
    expect(ok.status).toBe(202);
    await request(app).post('/api/v1/suppression').set(auth(A)).send({ phone: '+14155550122', reason: 'Asked to stop' }).expect(201);
    await db.update(s.contacts).set({ consentStatus: 'granted' }).where(eq(s.contacts.id, bob)); // isolate the suppression check
    const blocked = await request(app).post('/api/v1/messages').set(auth(A)).send({ contactId: bob, templateId, templateVars: ['Bob', 'Tue'] });
    expect(blocked.status).toBe(422);
    expect(blocked.body.error.code).toBe('messaging_blocked');
    expect(blocked.body.error.message).toMatch(/suppression/);

    const cara = await contact(A, '+14155550133', 'Cara');
    await db.update(s.contacts).set({ consentStatus: 'revoked' }).where(eq(s.contacts.id, cara));
    const revoked = await request(app).post('/api/v1/messages').set(auth(A)).send({ contactId: cara, templateId, templateVars: ['Cara', 'Wed'] });
    expect(revoked.status).toBe(422);
    expect(revoked.body.error.message).toMatch(/consent/);
  });

  it('exposes POST /messages to API keys with the messages:write scope', async () => {
    const k = await request(app).post('/api/v1/api-keys').set(auth(A)).send({ name: 'wa', scopes: ['messages:write'], expiresInDays: 30 });
    expect(k.status).toBe(201);
    const r = await request(app).post('/api/v1/messages').set(auth(k.body.key)).send({ to: '+14155550144', templateId, templateVars: ['Dee', 'Thu'] });
    expect(r.status).toBe(202);
    expect(r.body.source).toBe('api');
    const ro = await request(app).post('/api/v1/api-keys').set(auth(A)).send({ name: 'ro', scopes: ['contacts:read'], expiresInDays: 30 });
    expect((await request(app).post('/api/v1/messages').set(auth(ro.body.key)).send({ to: '+14155550144', templateId, templateVars: ['Dee', 'Thu'] })).status).toBe(403);
  });
});

describe('tenant isolation', () => {
  it('keeps conversations, messages and templates per workspace', async () => {
    const [aMsg] = await db.select().from(s.messages).where(eq(s.messages.tenantId, A.tenantId)).limit(1);
    const [aTpl] = await db.select().from(s.messageTemplates).where(eq(s.messageTemplates.tenantId, A.tenantId)).limit(1);
    expect((await request(app).get(`/api/v1/messages/${aMsg!.id}`).set(auth(B))).status).toBe(404);
    expect((await request(app).get(`/api/v1/whatsapp/conversations/${aMsg!.contactId}`).set(auth(B))).status).toBe(404);
    expect((await request(app).get('/api/v1/messages').set(auth(B))).body.items).toHaveLength(0);
    expect((await request(app).get('/api/v1/whatsapp/templates').set(auth(B))).body.items).toHaveLength(0);
    await request(app).put('/api/v1/whatsapp/connection').set(auth(D)).send({ provider: 'sandbox' }).expect(200);
    expect((await request(app).post('/api/v1/messages').set(auth(D)).send({ contactId: aMsg!.contactId, body: 'x' })).status).toBe(404);
    expect((await request(app).post('/api/v1/messages').set(auth(D)).send({ to: '+14155550199', templateId: aTpl!.id, templateVars: ['a', 'b'] })).status).toBe(404);
    expect((await request(app).patch(`/api/v1/whatsapp/templates/${aTpl!.id}`).set(auth(D)).send({ body: 'hacked' })).status).toBe(404);
  });
});

describe('Meta Cloud API', () => {
  const APP_SECRET = 'meta-app-secret-for-tests-123456';
  const PHONE_ID = '109876543210';
  let verifyToken: string;
  const sign = (body: string, secret = APP_SECRET) => `sha256=${crypto.createHmac('sha256', secret).update(body).digest('hex')}`;
  const post = (payload: unknown, signature?: string) => {
    const body = JSON.stringify(payload);
    return request(app)
      .post('/api/v1/webhooks/whatsapp/meta')
      .set('content-type', 'application/json')
      .set('x-hub-signature-256', signature ?? sign(body))
      .send(body);
  };
  const inbound = (id: string, text: string) => ({
    object: 'whatsapp_business_account',
    entry: [{ id: 'WABA', changes: [{ field: 'messages', value: { messaging_product: 'whatsapp', metadata: { display_phone_number: '14155550100', phone_number_id: PHONE_ID }, contacts: [{ wa_id: '14155550177', profile: { name: 'Grace' } }], messages: [{ from: '14155550177', id, timestamp: String(Math.floor(Date.now() / 1000)), type: 'text', text: { body: text } }] } }] }],
  });
  const statusPayload = (id: string, status: string, errors?: unknown[]) => ({
    object: 'whatsapp_business_account',
    entry: [{ id: 'WABA', changes: [{ field: 'messages', value: { metadata: { phone_number_id: PHONE_ID }, statuses: [{ id, status, recipient_id: '14155550177', timestamp: '1', ...(errors ? { errors } : {}) }] } }] }],
  });

  it('connects with verified credentials and keeps the token encrypted', async () => {
    fetchHandler = (url) => (url.includes(`/${PHONE_ID}?fields=`) ? { body: { display_phone_number: '+1 415-555-0100', verified_name: 'Beta Co', quality_rating: 'GREEN' } } : undefined);
    const r = await request(app).put('/api/v1/whatsapp/connection').set(auth(B)).send({ provider: 'meta', phoneNumberId: PHONE_ID, businessAccountId: '2222333344445', accessToken: 'EAAG-test-access-token-0123456789', appSecret: APP_SECRET });
    expect(r.status).toBe(200);
    expect(r.body.connection.tokenHint).toMatch(/6789$/);
    expect(JSON.stringify(r.body)).not.toContain('EAAG-test-access-token');
    const [row] = await db.select().from(s.integrationConnections).where(eq(s.integrationConnections.tenantId, B.tenantId));
    expect(row!.encryptedTokens).toMatch(/^v1\./);
    verifyToken = r.body.webhooks.verifyToken;
    // The same number cannot be claimed by another workspace.
    const steal = await request(app).put('/api/v1/whatsapp/connection').set(auth(C)).send({ provider: 'meta', phoneNumberId: PHONE_ID, businessAccountId: '2222333344445', accessToken: 'EAAG-attacker-token-0123456789' });
    expect(steal.status).toBe(409);
  });

  it('answers the verification challenge only for a known verify token', async () => {
    const ok = await request(app).get('/api/v1/webhooks/whatsapp/meta').query({ 'hub.mode': 'subscribe', 'hub.verify_token': verifyToken, 'hub.challenge': '1158201444' });
    expect(ok.status).toBe(200);
    expect(ok.text).toBe('1158201444');
    const bad = await request(app).get('/api/v1/webhooks/whatsapp/meta').query({ 'hub.mode': 'subscribe', 'hub.verify_token': 'nope', 'hub.challenge': '1158201444' });
    expect(bad.status).toBe(403);
  });

  it('rejects unsigned / wrongly signed webhooks', async () => {
    const body = inbound('wamid.BAD', 'hi');
    expect((await post(body, 'sha256=deadbeef')).status).toBe(401);
    expect((await post(body, sign(JSON.stringify(body), 'wrong-secret-wrong-secret'))).status).toBe(401);
    expect(await db.select().from(s.messages).where(eq(s.messages.providerMessageId, 'wamid.BAD'))).toHaveLength(0);
  });

  it('stores inbound messages, creates the contact, emits message.received and dedupes', async () => {
    const r = await post(inbound('wamid.IN1', 'Is the offer still valid?'));
    expect(r.status).toBe(200);
    expect((await post(inbound('wamid.IN1', 'Is the offer still valid?'))).status).toBe(200); // Meta retry
    const rows = await db.select().from(s.messages).where(eq(s.messages.providerMessageId, 'wamid.IN1'));
    expect(rows).toHaveLength(1);
    expect(rows[0]!.tenantId).toBe(B.tenantId);
    const [c] = await db.select().from(s.contacts).where(and(eq(s.contacts.tenantId, B.tenantId), eq(s.contacts.phoneE164, '+14155550177')));
    expect(c!.firstName).toBe('Grace');
    const events = await db.select().from(s.domainEvents).where(and(eq(s.domainEvents.tenantId, B.tenantId), eq(s.domainEvents.type, 'message.received')));
    expect(events).toHaveLength(1);
    const data = (events[0]!.payload as any).data;
    expect(data.message).toMatchObject({ id: rows[0]!.id, body: 'Is the offer still valid?', from: '+14155550177' });
    expect(data.contact).toMatchObject({ id: c!.id, phone: '+14155550177' });
  });

  it('sends via the Graph API and applies status webhooks (incl. failure event)', async () => {
    const [grace] = await db.select().from(s.contacts).where(and(eq(s.contacts.tenantId, B.tenantId), eq(s.contacts.phoneE164, '+14155550177')));
    fetchHandler = (url, init) => {
      if (url.endsWith(`/${PHONE_ID}/messages`) && init?.method === 'POST') return { body: { messages: [{ id: String(init.body).includes('Yes it is!') ? 'wamid.OUT1' : 'wamid.OUT2' }] } };
      return undefined;
    };
    const r1 = await request(app).post('/api/v1/messages').set(auth(B)).send({ contactId: grace!.id, body: 'Yes it is!' });
    expect(r1.status).toBe(202);
    const r2 = await request(app).post('/api/v1/messages').set(auth(B)).send({ contactId: grace!.id, body: 'Book here: example.com' });
    expect(r2.status).toBe(202);
    await drainQueue(10);
    const sent = JSON.parse(String(fetchCalls.find((c) => c.url.endsWith('/messages'))!.init!.body));
    expect(sent).toMatchObject({ messaging_product: 'whatsapp', to: '14155550177', type: 'text' });
    const [m1] = await db.select().from(s.messages).where(eq(s.messages.id, r1.body.id));
    expect(m1!.status).toBe('sent');
    expect(m1!.providerMessageId).toBe('wamid.OUT1');

    expect((await post(statusPayload('wamid.OUT1', 'read'))).status).toBe(200);
    expect((await post(statusPayload('wamid.OUT1', 'delivered'))).status).toBe(200); // late, out of order
    expect((await db.select().from(s.messages).where(eq(s.messages.id, r1.body.id)))[0]!.status).toBe('read');

    await post(statusPayload('wamid.OUT2', 'failed', [{ code: 131026, title: 'Message undeliverable', error_data: { details: 'Receiver is incapable of receiving this message' } }]));
    const [m2] = await db.select().from(s.messages).where(eq(s.messages.id, r2.body.id));
    expect(m2!.status).toBe('failed');
    expect(m2!.error).toMatch(/undeliverable/);
    const failed = await db.select().from(s.domainEvents).where(and(eq(s.domainEvents.tenantId, B.tenantId), eq(s.domainEvents.type, 'message.failed')));
    expect(failed).toHaveLength(1);
  });

  it('marks a message failed on a permanent provider error', async () => {
    const [grace] = await db.select().from(s.contacts).where(and(eq(s.contacts.tenantId, B.tenantId), eq(s.contacts.phoneE164, '+14155550177')));
    fetchHandler = (url) => (url.endsWith('/messages') ? { status: 400, body: { error: { message: 'Invalid parameter', code: 100 } } } : undefined);
    const r = await request(app).post('/api/v1/messages').set(auth(B)).send({ contactId: grace!.id, body: 'x' });
    await drainQueue(10);
    const [m] = await db.select().from(s.messages).where(eq(s.messages.id, r.body.id));
    expect(m!.status).toBe('failed');
    expect(m!.error).toMatch(/Invalid parameter/);
  });

  it('submits templates to the WABA and syncs their status', async () => {
    fetchHandler = (url, init) => {
      if (url.endsWith('/2222333344445/message_templates') && init?.method === 'POST') return { body: { id: '777', status: 'PENDING', category: 'UTILITY' } };
      if (url.includes('/2222333344445/message_templates?fields=')) return { body: { data: [{ id: '777', name: 'order_update', language: 'en_US', status: 'APPROVED' }] } };
      return undefined;
    };
    const t = await request(app).post('/api/v1/whatsapp/templates').set(auth(B)).send({ name: 'order_update', body: 'Hi {{1}}, order {{2}} shipped.' });
    expect(t.status).toBe(201);
    expect(t.body.status).toBe('pending');
    const submitted = JSON.parse(String(fetchCalls.find((c) => c.init?.method === 'POST')!.init!.body));
    expect(submitted.components[0]).toMatchObject({ type: 'BODY', example: { body_text: [['sample1', 'sample2']] } });
    const sync = await request(app).post('/api/v1/whatsapp/templates/sync').set(auth(B));
    expect(sync.body.updated).toBe(1);
    const list = await request(app).get('/api/v1/whatsapp/templates').set(auth(B));
    expect(list.body.items[0].status).toBe('approved');
  });
});

describe('Twilio WhatsApp', () => {
  const AUTH_TOKEN = 'twilio-auth-token-test-0123456789';
  beforeAll(() => {
    (config as any).TWILIO_ACCOUNT_SID = 'AC00000000000000000000000000000000';
    (config as any).TWILIO_AUTH_TOKEN = AUTH_TOKEN;
  });
  afterAll(() => {
    (config as any).TWILIO_ACCOUNT_SID = '';
    (config as any).TWILIO_AUTH_TOKEN = '';
  });

  it('routes signed inbound webhooks by the To number and rejects bad signatures', async () => {
    fetchHandler = (url) => (url.endsWith('/AC00000000000000000000000000000000.json') ? { body: { status: 'active', friendly_name: 'Test' } } : undefined);
    await request(app).put('/api/v1/whatsapp/connection').set(auth(C)).send({ provider: 'twilio', fromNumber: '+14155550188' }).expect(200);
    const params = { MessageSid: 'SM1234567890', SmsStatus: 'received', From: 'whatsapp:+14155550166', To: 'whatsapp:+14155550188', Body: 'Hello from Twilio', NumMedia: '0', ProfileName: 'Linus' };
    const url = `${config.webhookBaseUrl}/api/v1/webhooks/whatsapp/twilio`;
    const bad = await request(app).post('/api/v1/webhooks/whatsapp/twilio').type('form').set('x-twilio-signature', 'nope').send(params);
    expect(bad.status).toBe(403);
    const ok = await request(app).post('/api/v1/webhooks/whatsapp/twilio').type('form').set('x-twilio-signature', computeTwilioSignature(AUTH_TOKEN, url, params)).send(params);
    expect(ok.status).toBe(200);
    const [m] = await db.select().from(s.messages).where(eq(s.messages.providerMessageId, 'SM1234567890'));
    expect(m!.tenantId).toBe(C.tenantId);
    expect(m!.body).toBe('Hello from Twilio');
  });
});

describe('workflow actions', () => {
  let contactId: string;
  let templateId: string;

  it('send_whatsapp renders template variables from the contact and event', async () => {
    contactId = await contact(D, '+14155550155', 'Maya');
    const t = await request(app).post('/api/v1/whatsapp/templates').set(auth(D)).send({ name: 'appt', body: 'Hi {{1}}, see you {{2}}.' });
    templateId = t.body.id;
    await fastForward();
    const wf = await request(app)
      .post('/api/v1/workflows')
      .set(auth(D))
      .send({ name: 'Booked → WhatsApp', trigger: 'appointment.booked', actions: [{ type: 'send_whatsapp', config: { templateId, templateVars: ['{{first_name}}', '{{startsAt}}'] } }] });
    expect(wf.status).toBe(201);
    await request(app)
      .post(`/api/v1/workflows/${wf.body.id}/test`)
      .set(auth(D))
      .send({ payload: { contactId, appointmentId: crypto.randomUUID(), startsAt: '2026-12-01T15:30:00.000Z' } })
      .expect(200);
    await drainQueue(30);
    const [run] = await db.select().from(s.workflowRuns).where(eq(s.workflowRuns.workflowId, wf.body.id));
    expect(run!.status).toBe('succeeded');
    const [m] = await db.select().from(s.messages).where(and(eq(s.messages.tenantId, D.tenantId), eq(s.messages.source, 'workflow')));
    expect(m!.templateVars).toEqual(['Maya', 'Dec 1, 2026, 3:30 PM']);
    expect(m!.body).toBe('Hi Maya, see you Dec 1, 2026, 3:30 PM.');
  });

  it('message.received → free-text reply + append_google_sheet call the contracts', async () => {
    const wf = await request(app)
      .post('/api/v1/workflows')
      .set(auth(D))
      .send({
        name: 'Inbound → reply + sheet',
        trigger: 'message.received',
        actions: [
          { type: 'send_whatsapp', config: { body: 'Thanks {{first_name}}! We got: {{message.body}}' } },
          { type: 'append_google_sheet', config: { spreadsheetId: '1AbCdEfGhIjKlMnOp', sheetName: 'Leads', columns: [{ header: 'Phone', path: 'contact.phone' }, { header: 'Text', path: 'message.body' }, { header: 'Event', path: '$event.type' }] } },
        ],
      });
    expect(wf.status).toBe(201);
    appendSheetRowSpy.mockClear();
    await request(app).post('/api/v1/whatsapp/sandbox/inbound').set(auth(D)).send({ contactId, body: 'Interested in solar' }).expect(201);
    await drainQueue(30);
    const [run] = await db.select().from(s.workflowRuns).where(eq(s.workflowRuns.workflowId, wf.body.id));
    expect(run!.status).toBe('succeeded');
    const replies = await db.select().from(s.messages).where(and(eq(s.messages.tenantId, D.tenantId), eq(s.messages.source, 'workflow'), eq(s.messages.body, 'Thanks Maya! We got: Interested in solar')));
    expect(replies).toHaveLength(1);
    expect(appendSheetRowSpy).toHaveBeenCalledTimes(1);
    expect(appendSheetRowSpy.mock.calls[0]![0]).toBe(D.tenantId);
    expect(appendSheetRowSpy.mock.calls[0]![1]).toMatchObject({ spreadsheetId: '1AbCdEfGhIjKlMnOp', sheetName: 'Leads', header: ['Phone', 'Text', 'Event'], values: ['+14155550155', 'Interested in solar', 'message.received'] });
  });

  it('fails the run with a clear error when the 24h window is closed', async () => {
    const other = await contact(D, '+14155550156', 'Noor');
    const wf = await request(app)
      .post('/api/v1/workflows')
      .set(auth(D))
      .send({ name: 'Booked → text', trigger: 'appointment.booked', actions: [{ type: 'send_whatsapp', config: { body: 'See you soon' } }] });
    await request(app).post(`/api/v1/workflows/${wf.body.id}/test`).set(auth(D)).send({ payload: { contactId: other } }).expect(200);
    await drainQueue(30);
    const [run] = await db.select().from(s.workflowRuns).where(eq(s.workflowRuns.workflowId, wf.body.id));
    expect(run!.status).toBe('failed');
    expect(run!.error).toMatch(/24 hours/);
  });
});
