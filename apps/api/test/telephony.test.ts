import http from 'node:http';
import type { AddressInfo } from 'node:net';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import request from 'supertest';
import { eq } from 'drizzle-orm';
import WebSocket, { WebSocketServer } from 'ws';
import type { Express } from 'express';
import { runMigrations } from '../src/db/migrate';
import { ensureBaseData } from '../src/db/seed/base';
import { db } from '../src/db/client';
import * as s from '../src/db/schema';
import { createApp } from '../src/app';
import '../src/engine';
import { config } from '../src/config';
import { signMediaToken, verifyMediaToken } from '../src/providers/realtime/token';
import { attachRealtime, parseMediaPath } from '../src/providers/realtime';
import { OpenAIRealtimeBridge } from '../src/providers/realtime/openai-bridge';
import { buildRealtimeSession, parseRealtimeEvent, realtimeTools } from '../src/providers/realtime/openai-protocol';
import { signStandardWebhook, numberFromSipHeader, verifyStandardWebhook } from '../src/providers/realtime/openai-sip';
import { computePlivoV3Signature, plivoV3BaseString, validatePlivoV3Signature } from '../src/providers/telephony/plivo';
import { computeTwilioSignature } from '../src/providers/telephony/twilio';
import { speechTimeoutAttr } from '../src/modules/provider-webhooks';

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
const auth = (c: Ctx) => ({ authorization: `Bearer ${c.token}` });
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));
async function waitFor(pred: () => boolean | Promise<boolean>, ms = 5000) {
  const start = Date.now();
  while (Date.now() - start < ms) {
    if (await pred()) return true;
    await sleep(25);
  }
  return false;
}

let A: Ctx;
let B: Ctx;
const saved = { ...config };

/** Fake OpenAI: REST (/realtime/calls/:id/accept|hangup|reject) + Realtime WebSocket (/realtime). */
interface FakeOpenAI {
  url: string;
  rest: { path: string; body: any }[];
  sockets: WebSocket[];
  received: any[];
  close(): Promise<void>;
}
async function startFakeOpenAI(): Promise<FakeOpenAI> {
  const rest: FakeOpenAI['rest'] = [];
  const sockets: WebSocket[] = [];
  const received: any[] = [];
  const server = http.createServer((req, res) => {
    let body = '';
    req.on('data', (c) => (body += c));
    req.on('end', () => {
      rest.push({ path: req.url ?? '', body: body ? JSON.parse(body) : null });
      res.writeHead(200, { 'content-type': 'application/json' }).end('{}');
    });
  });
  const wss = new WebSocketServer({ server });
  wss.on('connection', (ws, req) => {
    (ws as any).reqUrl = req.url;
    (ws as any).authHeader = req.headers.authorization;
    sockets.push(ws);
    ws.on('message', (d) => received.push(JSON.parse(d.toString())));
  });
  await new Promise<void>((r) => server.listen(0, '127.0.0.1', r));
  const port = (server.address() as AddressInfo).port;
  return {
    url: `http://127.0.0.1:${port}/v1`,
    rest,
    sockets,
    received,
    close: () =>
      new Promise((r) => {
        for (const c of wss.clients) c.terminate();
        wss.close();
        server.close(() => r());
      }),
  };
}

async function insertAgent(tenantId: string, cfg: Record<string, unknown>, direction = 'both') {
  const [a] = await db.insert(s.agents).values({ tenantId, name: 'Realtime Rita', direction, config: { greeting: 'Hi, this is Rita from {{company}}.', systemPrompt: 'Help callers book solar consultations.', tools: ['book_appointment'], ...cfg } }).returning();
  return a!;
}
async function insertCall(tenantId: string, agentId: string, provider: string, extra: Partial<typeof s.calls.$inferInsert> = {}) {
  const [c] = await db
    .insert(s.calls)
    .values({ tenantId, agentId, direction: 'outbound', provider, providerCallId: `CA${Math.random().toString(36).slice(2, 12)}`, fromNumber: '+14155550100', toNumber: '+14155550199', status: 'ringing', idempotencyKey: `t:${Math.random()}`, ...extra })
    .returning();
  return c!;
}

beforeAll(async () => {
  await runMigrations();
  await ensureBaseData();
  app = createApp();
  A = await register('tel-a@example.com', 'Tel Alpha');
  B = await register('tel-b@example.com', 'Tel Beta');
});

afterAll(() => {
  Object.assign(config, saved);
});

describe('media stream tokens', () => {
  it('signs, verifies, binds to provider and expires', () => {
    const t = signMediaToken('11111111-1111-1111-1111-111111111111', 'twilio', 60);
    expect(verifyMediaToken(t, 'twilio')).toEqual({ callId: '11111111-1111-1111-1111-111111111111' });
    expect(verifyMediaToken(t, 'plivo')).toBeNull();
    expect(verifyMediaToken(t, 'twilio', Date.now() + 61_000)).toBeNull();
    const [p, sig] = t.split('.');
    const forged = Buffer.from(JSON.stringify({ c: 'other', p: 'twilio', e: 9999999999 })).toString('base64url');
    expect(verifyMediaToken(`${forged}.${sig}`, 'twilio')).toBeNull();
    expect(verifyMediaToken(`${p}.x${sig}`, 'twilio')).toBeNull();
    expect(verifyMediaToken('', 'twilio')).toBeNull();
  });
  it('parses media paths', () => {
    expect(parseMediaPath('/media/twilio/abc.def')).toEqual({ provider: 'twilio', token: 'abc.def' });
    expect(parseMediaPath('/api/v1/media/plivo?token=xyz')).toEqual({ provider: 'plivo', token: 'xyz' });
    expect(parseMediaPath('/media/evil/x')).toBeNull();
    expect(parseMediaPath('/socket.io/')).toBe('not_media');
  });
  it('speech timeout honours turnTimeoutSec', () => {
    expect(speechTimeoutAttr(0.5)).toBe('auto');
    expect(speechTimeoutAttr(1.2)).toBe('1');
    expect(speechTimeoutAttr(2.6)).toBe('3');
  });
});

describe('Twilio answer: engine selection', () => {
  it('falls back to the pipeline without an OpenAI key, uses <Connect><Stream> with one', async () => {
    config.TWILIO_ACCOUNT_SID = 'ACtest';
    config.TWILIO_AUTH_TOKEN = 'twilio-test-token';
    config.OPENAI_API_KEY = '';
    const agent = await insertAgent(A.tenantId, { engine: 'openai_realtime', realtime: { model: 'gpt-realtime', voice: 'marin', elevenlabsAgentId: '' }, behavior: { turnTimeoutSec: 2.4 } });

    const post = async (callId: string, sid: string) => {
      const path = `/api/v1/webhooks/twilio/voice?callId=${callId}`;
      const body = { CallSid: sid, CallStatus: 'in-progress' };
      const sig = computeTwilioSignature(config.TWILIO_AUTH_TOKEN, `${config.webhookBaseUrl}${path}`, body);
      return request(app).post(path).set('x-twilio-signature', sig).type('form').send(body);
    };

    const c1 = await insertCall(A.tenantId, agent.id, 'twilio');
    const bad = await request(app).post(`/api/v1/webhooks/twilio/voice?callId=${c1.id}`).set('x-twilio-signature', 'nope').type('form').send({ CallSid: c1.providerCallId });
    expect(bad.status).toBe(403);
    const r1 = await post(c1.id, c1.providerCallId!);
    expect(r1.status).toBe(200);
    expect(r1.text).toContain('<Gather input="speech"');
    expect(r1.text).toContain('speechTimeout="2"');
    expect(r1.text).not.toContain('<Stream');
    const [row1] = await db.select().from(s.calls).where(eq(s.calls.id, c1.id));
    expect(row1!.engine).toBe('pipeline');
    const ev = await db.select().from(s.callEvents).where(eq(s.callEvents.callId, c1.id));
    const fb = ev.find((e) => e.eventType === 'engine.fallback');
    expect(String((fb?.payload as any)?.reason)).toMatch(/OpenAI/);

    config.OPENAI_API_KEY = 'sk-test-realtime';
    const c2 = await insertCall(A.tenantId, agent.id, 'twilio');
    const r2 = await post(c2.id, c2.providerCallId!);
    expect(r2.status).toBe(200);
    expect(r2.text).toMatch(/<Connect><Stream url="ws:\/\/[^"]+\/media\/twilio\/[^"]+"><Parameter name="callId"/);
    const [row2] = await db.select().from(s.calls).where(eq(s.calls.id, c2.id));
    expect(row2!.engine).toBe('openai_realtime');
    const token = r2.text.match(/\/media\/twilio\/([^"]+)"/)![1]!;
    expect(verifyMediaToken(token, 'twilio')).toEqual({ callId: c2.id });
    config.OPENAI_API_KEY = '';
  });
});

describe('Plivo V3 signatures', () => {
  it('builds the base string like the Plivo SDK', () => {
    expect(plivoV3BaseString('POST', 'https://x.example.com/a?b=2&a=1', { Z: '1', A: '2' })).toBe('https://x.example.com/a?a=1&b=2.A2Z1');
    expect(plivoV3BaseString('POST', 'https://x.example.com/a', { A: '2' })).toBe('https://x.example.com/a?A2');
    expect(plivoV3BaseString('POST', 'https://x.example.com/a', {})).toBe('https://x.example.com/a');
    expect(plivoV3BaseString('GET', 'https://x.example.com/a?b=2', { a: '1' })).toBe('https://x.example.com/a?a=1&b=2');
    const sig = computePlivoV3Signature('tok', 'POST', 'https://x.example.com/a', { A: '2' }, 'n1');
    expect(validatePlivoV3Signature('tok', { method: 'POST', url: 'https://x.example.com/a', params: { A: '2' }, nonce: 'n1', signature: `other,${sig}` })).toBe(true);
    expect(validatePlivoV3Signature('tok', { method: 'POST', url: 'https://x.example.com/a', params: { A: '3' }, nonce: 'n1', signature: sig })).toBe(false);
  });

  it('accepts signed status callbacks and rejects forged ones', async () => {
    config.PLIVO_AUTH_ID = 'MAPLIVOTEST';
    config.PLIVO_AUTH_TOKEN = 'plivo-test-token';
    const agent = await insertAgent(A.tenantId, {});
    const call = await insertCall(A.tenantId, agent.id, 'plivo');
    const path = `/api/v1/webhooks/plivo/status?callId=${call.id}`;
    const body = { CallUUID: 'uuid-1', CallStatus: 'busy', Duration: '0' };
    const nonce = '12345678901234567890';
    const sig = computePlivoV3Signature(config.PLIVO_AUTH_TOKEN, 'POST', `${config.webhookBaseUrl}${path}`, body, nonce);
    const forged = await request(app).post(path).set('x-plivo-signature-v3', 'Zm9yZ2Vk').set('x-plivo-signature-v3-nonce', nonce).type('form').send(body);
    expect(forged.status).toBe(403);
    const missing = await request(app).post(path).type('form').send(body);
    expect(missing.status).toBe(403);
    const ok = await request(app).post(path).set('x-plivo-signature-v3', sig).set('x-plivo-signature-v3-nonce', nonce).type('form').send(body);
    expect(ok.status).toBe(204);
    const [row] = await db.select().from(s.calls).where(eq(s.calls.id, call.id));
    expect(row!.status).toBe('busy');
  });

  it('answers Plivo calls with a GetInput speech loop', async () => {
    const agent = await insertAgent(A.tenantId, { behavior: { turnTimeoutSec: 0.6 } });
    const call = await insertCall(A.tenantId, agent.id, 'plivo', { providerCallId: 'req-uuid' });
    const path = `/api/v1/webhooks/plivo/answer?callId=${call.id}`;
    const body = { CallUUID: 'live-uuid-1', CallStatus: 'in-progress' };
    const nonce = 'abcdefabcdefabcdef12';
    const sig = computePlivoV3Signature(config.PLIVO_AUTH_TOKEN, 'POST', `${config.webhookBaseUrl}${path}`, body, nonce);
    const r = await request(app).post(path).set('x-plivo-signature-v3', sig).set('x-plivo-signature-v3-nonce', nonce).type('form').send(body);
    expect(r.status).toBe(200);
    expect(r.text).toContain('<GetInput');
    expect(r.text).toContain('inputType="speech"');
    expect(r.text).toContain('speechEndTimeout="auto"');
    const [row] = await db.select().from(s.calls).where(eq(s.calls.id, call.id));
    expect(row!.providerCallId).toBe('live-uuid-1');
    expect(row!.status).toBe('in_progress');
  });
});

describe('SIP trunks', () => {
  let trunkId: string;
  it('creates trunks without ever returning the password', async () => {
    const res = await request(app).post('/api/v1/sip-trunks').set(auth(A)).send({ name: 'HQ PBX', kind: 'custom', host: 'pbx.example.com', port: 5061, transport: 'tls', username: 'vox', password: 'super-secret-pw' });
    expect(res.status).toBe(201);
    trunkId = res.body.id;
    expect(res.body.hasPassword).toBe(true);
    expect(JSON.stringify(res.body)).not.toContain('super-secret-pw');
    expect(res.body.encryptedPassword).toBeUndefined();
    const [row] = await db.select().from(s.sipTrunks).where(eq(s.sipTrunks.id, trunkId));
    expect(row!.encryptedPassword).toBeTruthy();
    expect(row!.encryptedPassword).not.toContain('super-secret-pw');

    const list = await request(app).get('/api/v1/sip-trunks').set(auth(A));
    expect(list.status).toBe(200);
    expect(list.body.items).toHaveLength(1);
    expect(JSON.stringify(list.body)).not.toContain('super-secret-pw');

    const bad = await request(app).post('/api/v1/sip-trunks').set(auth(A)).send({ name: 'Bad', host: 'sip:pbx.example.com:5060' });
    expect(bad.status).toBe(400);
    const oa = await request(app).post('/api/v1/sip-trunks').set(auth(A)).send({ name: 'OpenAI', kind: 'openai_sip', host: 'ignored.example.com', settings: { projectId: 'proj_abc123XYZ' } });
    expect(oa.status).toBe(201);
    expect(oa.body.host).toBe('sip.api.openai.com');
    expect(oa.body.transport).toBe('tls');
  });

  it('isolates tenants', async () => {
    expect((await request(app).get(`/api/v1/sip-trunks/${trunkId}`).set(auth(B))).status).toBe(404);
    expect((await request(app).patch(`/api/v1/sip-trunks/${trunkId}`).set(auth(B)).send({ name: 'Hijack' })).status).toBe(404);
    expect((await request(app).delete(`/api/v1/sip-trunks/${trunkId}`).set(auth(B))).status).toBe(404);
    expect((await request(app).post(`/api/v1/sip-trunks/${trunkId}/test`).set(auth(B))).status).toBe(404);
    expect((await request(app).get('/api/v1/sip-trunks').set(auth(B))).body.items).toHaveLength(0);
    // B cannot link A's trunk to its number.
    const [nb] = await db.insert(s.phoneNumbers).values({ provider: 'simulator', numberE164: '+14155550177', country: 'US', status: 'assigned', tenantId: B.tenantId }).returning();
    expect((await request(app).patch(`/api/v1/phone-numbers/${nb!.id}`).set(auth(B)).send({ sipTrunkId: trunkId })).status).toBe(400);
    // Tenant users cannot reach the platform console.
    expect((await request(app).get('/api/v1/admin/sip-trunks').set(auth(A))).status).toBe(403);
  });

  it('updates, clears password, tests, links numbers and deletes', async () => {
    const up = await request(app).patch(`/api/v1/sip-trunks/${trunkId}`).set(auth(A)).send({ name: 'HQ PBX 2', password: null });
    expect(up.status).toBe(200);
    expect(up.body.name).toBe('HQ PBX 2');
    expect(up.body.hasPassword).toBe(false);
    expect(up.body.port).toBe(5061);

    // localhost resolves to a loopback address → refused by the SSRF guard, result stored.
    await request(app).patch(`/api/v1/sip-trunks/${trunkId}`).set(auth(A)).send({ host: 'localhost', transport: 'udp' });
    const t = await request(app).post(`/api/v1/sip-trunks/${trunkId}/test`).set(auth(A));
    expect(t.status).toBe(200);
    expect(t.body.result.ok).toBe(false);
    expect(t.body.result.steps[0].step).toBe('dns');
    expect(t.body.trunk.lastTestResult.ok).toBe(false);
    expect(t.body.trunk.status).toBe('error');

    const [na] = await db.insert(s.phoneNumbers).values({ provider: 'simulator', numberE164: '+14155550178', country: 'US', status: 'assigned', tenantId: A.tenantId }).returning();
    const link = await request(app).patch(`/api/v1/phone-numbers/${na!.id}`).set(auth(A)).send({ sipTrunkId: trunkId });
    expect(link.status).toBe(200);
    expect(link.body.sipTrunkId).toBe(trunkId);
    const nums = await request(app).get('/api/v1/phone-numbers').set(auth(A));
    expect(nums.body.items.find((n: any) => n.id === na!.id).sipTrunkName).toBe('HQ PBX 2');

    const del = await request(app).delete(`/api/v1/sip-trunks/${trunkId}`).set(auth(A));
    expect(del.status).toBe(200);
    const [after] = await db.select().from(s.phoneNumbers).where(eq(s.phoneNumbers.id, na!.id));
    expect(after!.sipTrunkId).toBeNull();
  });

  it('lets super admins manage platform trunks', async () => {
    await db.update(s.users).set({ platformRole: 'super_admin' }).where(eq(s.users.id, B.userId));
    const res = await request(app).post('/api/v1/admin/sip-trunks').set(auth(B)).send({ name: 'Platform carrier', kind: 'twilio_byoc', host: 'carrier.example.com', password: 'pw-platform' });
    expect(res.status).toBe(201);
    expect(res.body.scope).toBe('platform');
    expect(JSON.stringify(res.body)).not.toContain('pw-platform');
    const list = await request(app).get('/api/v1/admin/sip-trunks').set(auth(B));
    expect(list.body.items.map((x: any) => x.id)).toContain(res.body.id);
    // Tenants see it as a linkable platform trunk without connection details.
    const tl = await request(app).get('/api/v1/sip-trunks').set(auth(A));
    const shared = tl.body.platform.find((x: any) => x.id === res.body.id);
    expect(shared).toBeTruthy();
    expect(shared.host).toBeUndefined();
    await db.update(s.users).set({ platformRole: null }).where(eq(s.users.id, B.userId));
  });

  it('reports engine availability without secrets', async () => {
    config.OPENAI_API_KEY = 'sk-secret-should-not-leak';
    const r = await request(app).get('/api/v1/phone-numbers/engines').set(auth(A));
    expect(r.status).toBe(200);
    expect(r.body.engines.map((e: any) => e.id)).toEqual(['pipeline', 'openai_realtime', 'elevenlabs_convai']);
    expect(r.body.engines[0].available).toBe(true);
    expect(r.body.credentials.openai.configured).toBe(true);
    expect(JSON.stringify(r.body)).not.toContain('sk-secret-should-not-leak');
    config.OPENAI_API_KEY = '';
  });
});

describe('OpenAI Realtime bridge (fake OpenAI server)', () => {
  it('configures the session, plays audio, handles barge-in, transcripts and tools', async () => {
    const fake = await startFakeOpenAI();
    const sent: any[] = [];
    const leg = { provider: 'twilio' as const, sendAudio: (p: string) => sent.push({ audio: p }), clear: () => sent.push({ clear: true }), mark: () => undefined };
    const caller: string[] = [];
    const agentLines: string[] = [];
    const tools: string[] = [];
    const bridge = new OpenAIRealtimeBridge({
      url: `${fake.url.replace('http', 'ws')}/realtime?model=gpt-realtime`,
      apiKey: 'sk-fake',
      session: buildRealtimeSession({ model: 'gpt-realtime', instructions: 'Be nice', voice: 'marin', silenceMs: 1200, mulaw: true, allowInterruptions: true, tools: realtimeTools(['book_appointment'], true) }),
      leg,
      greeting: 'Hello there',
      allowInterruptions: true,
      handlers: {
        onCallerText: (t) => void caller.push(t),
        onAgentText: (t) => void agentLines.push(t),
        onTool: async (name) => {
          tools.push(name);
          return { output: { ok: true }, followUp: 'respond' };
        },
      },
    });
    await bridge.start();
    expect(await waitFor(() => fake.received.length >= 2)).toBe(true);
    const ws = fake.sockets[0]!;
    expect((ws as any).authHeader).toBe('Bearer sk-fake');
    expect((ws as any).reqUrl).toContain('model=gpt-realtime');
    const upd = fake.received[0];
    expect(upd.type).toBe('session.update');
    expect(upd.session.audio.input.format.type).toBe('audio/pcmu');
    expect(upd.session.audio.output.format.type).toBe('audio/pcmu');
    expect(upd.session.audio.input.turn_detection.silence_duration_ms).toBe(1200);
    expect(upd.session.tools.map((t: any) => t.name)).toEqual(expect.arrayContaining(['end_call', 'transfer_to_human', 'book_appointment']));
    expect(fake.received[1].type).toBe('response.create');

    bridge.pushCallerAudio('AAAA');
    const audio = Buffer.alloc(8000, 0xff).toString('base64'); // 1 s of μ-law
    ws.send(JSON.stringify({ type: 'response.output_audio.delta', item_id: 'item_1', delta: audio }));
    expect(await waitFor(() => sent.some((x) => x.audio === audio))).toBe(true);
    ws.send(JSON.stringify({ type: 'input_audio_buffer.speech_started' }));
    expect(await waitFor(() => sent.some((x) => x.clear))).toBe(true);
    ws.send(JSON.stringify({ type: 'conversation.item.input_audio_transcription.completed', transcript: 'Can I book tomorrow at 10?' }));
    ws.send(JSON.stringify({ type: 'response.output_audio_transcript.done', item_id: 'item_2', transcript: 'Sure, booking that now.' }));
    ws.send(JSON.stringify({ type: 'response.done', response: { output: [{ type: 'function_call', call_id: 'fc_1', name: 'book_appointment', arguments: '{"when":"tomorrow 10am"}' }] } }));
    ws.send(JSON.stringify({ type: 'response.function_call_arguments.done', call_id: 'fc_1', name: 'book_appointment', arguments: '{"when":"tomorrow 10am"}' }));
    expect(await waitFor(() => fake.received.some((m) => m.type === 'conversation.item.create'))).toBe(true);
    await sleep(100);
    await bridge.idle();
    expect(fake.received.some((m) => m.type === 'input_audio_buffer.append' && m.audio === 'AAAA')).toBe(true);
    const trunc = fake.received.find((m) => m.type === 'conversation.item.truncate');
    expect(trunc.item_id).toBe('item_1');
    expect(trunc.audio_end_ms).toBeLessThan(1000);
    expect(caller).toEqual(['Can I book tomorrow at 10?']);
    expect(agentLines).toEqual(['Sure, booking that now.']);
    expect(tools).toEqual(['book_appointment']); // deduped across the two event shapes
    const out = fake.received.find((m) => m.type === 'conversation.item.create');
    expect(out.item).toMatchObject({ type: 'function_call_output', call_id: 'fc_1' });
    bridge.close();
    await fake.close();
  });

  it('parses beta-era event names too', () => {
    expect(parseRealtimeEvent(JSON.stringify({ type: 'response.audio.delta', delta: 'AA', item_id: 'i' }))[0]).toMatchObject({ type: 'audio', delta: 'AA' });
    expect(parseRealtimeEvent('not json')[0]!.type).toBe('ignore');
  });

  it('streams a Twilio media socket through the bridge (token-authenticated)', async () => {
    const fake = await startFakeOpenAI();
    config.OPENAI_BASE_URL = fake.url;
    config.OPENAI_API_KEY = 'sk-fake';
    const server = http.createServer(app);
    attachRealtime(server);
    await new Promise<void>((r) => server.listen(0, '127.0.0.1', r));
    const port = (server.address() as AddressInfo).port;
    const agent = await insertAgent(A.tenantId, { engine: 'openai_realtime' });
    const call = await insertCall(A.tenantId, agent.id, 'twilio', { engine: 'openai_realtime', status: 'in_progress', answeredAt: new Date() });

    const denied = await new Promise<number>((resolve) => {
      const w = new WebSocket(`ws://127.0.0.1:${port}/media/twilio/bogus.token`);
      w.on('unexpected-response', (_req, res) => resolve(res.statusCode ?? 0));
      w.on('error', () => resolve(-1));
    });
    expect(denied).toBe(401);

    const client = new WebSocket(`ws://127.0.0.1:${port}/media/twilio/${signMediaToken(call.id, 'twilio')}`);
    const fromServer: any[] = [];
    client.on('message', (d) => fromServer.push(JSON.parse(d.toString())));
    await new Promise((r) => client.on('open', r));
    client.send(JSON.stringify({ event: 'connected' }));
    client.send(JSON.stringify({ event: 'start', start: { streamSid: 'MZ1', callSid: call.providerCallId, customParameters: { callId: call.id } } }));
    expect(await waitFor(() => fake.sockets.length === 1 && fake.received.some((m) => m.type === 'session.update'))).toBe(true);
    const upd = fake.received.find((m) => m.type === 'session.update');
    expect(upd.session.instructions).toContain('REALTIME VOICE SESSION');
    expect(upd.session.instructions).not.toContain('Respond ONLY with JSON');
    expect(fake.received.find((m) => m.type === 'response.create').response.instructions).toContain('Rita');
    client.send(JSON.stringify({ event: 'media', media: { track: 'inbound', payload: 'BBBB' } }));
    expect(await waitFor(() => fake.received.some((m) => m.type === 'input_audio_buffer.append' && m.audio === 'BBBB'))).toBe(true);
    const oai = fake.sockets[0]!;
    oai.send(JSON.stringify({ type: 'response.output_audio.delta', item_id: 'i1', delta: 'CCCC' }));
    expect(await waitFor(() => fromServer.some((m) => m.event === 'media' && m.streamSid === 'MZ1' && m.media.payload === 'CCCC'))).toBe(true);
    oai.send(JSON.stringify({ type: 'conversation.item.input_audio_transcription.completed', transcript: 'Hi Rita' }));
    oai.send(JSON.stringify({ type: 'response.output_audio_transcript.done', transcript: 'Hello! How can I help?' }));
    expect(
      await waitFor(async () => {
        const [row] = await db.select().from(s.calls).where(eq(s.calls.id, call.id));
        return (row!.conversation ?? []).length >= 2;
      }),
    ).toBe(true);
    const [row] = await db.select().from(s.calls).where(eq(s.calls.id, call.id));
    expect(row!.conversation.map((c) => c.speaker)).toEqual(['caller', 'agent']);
    client.send(JSON.stringify({ event: 'stop' }));
    await waitFor(() => client.readyState === WebSocket.CLOSED);
    client.close();
    await new Promise((r) => server.close(r));
    await fake.close();
    config.OPENAI_BASE_URL = saved.OPENAI_BASE_URL;
    config.OPENAI_API_KEY = '';
  });
});

describe('OpenAI SIP webhook', () => {
  const secret = 'whsec_' + Buffer.from('openai-sip-test-secret-0123456789').toString('base64');
  const send = (body: unknown, opts: { id?: string; ts?: number; sig?: string } = {}) => {
    const raw = JSON.stringify(body);
    const id = opts.id ?? `wh_${Math.random().toString(36).slice(2)}`;
    const ts = opts.ts ?? Math.floor(Date.now() / 1000);
    return request(app)
      .post('/api/v1/webhooks/openai/sip')
      .set('content-type', 'application/json')
      .set('webhook-id', id)
      .set('webhook-timestamp', String(ts))
      .set('webhook-signature', opts.sig ?? signStandardWebhook(secret, id, ts, raw))
      .send(raw);
  };

  it('verifies signatures, tolerance and replays', async () => {
    config.OPENAI_SIP_WEBHOOK_SECRET = secret;
    expect(verifyStandardWebhook(secret, { id: 'a', timestamp: '1', signature: 'v1,x' }, '{}', 1).ok).toBe(false);
    expect(numberFromSipHeader('"Caller" <sip:+14155550123@sip.example.com;user=phone>')).toBe('+14155550123');
    const ev = { object: 'event', id: 'evt_1', type: 'realtime.call.ended', data: { call_id: 'rtc_x' } };
    expect((await send(ev, { sig: 'v1,' + Buffer.alloc(32).toString('base64') })).status).toBe(401);
    expect((await send(ev, { ts: Math.floor(Date.now() / 1000) - 600 })).status).toBe(401);
    const ok = await send(ev, { id: 'wh_fixed' });
    expect(ok.status).toBe(200);
    expect(ok.body.ignored).toBe(true);
    const replay = await send(ev, { id: 'wh_fixed' });
    expect(replay.status).toBe(200);
    expect(replay.body.duplicate).toBe(true);
  });

  it('accepts an incoming SIP call for a routed number and runs the sideband', async () => {
    const fake = await startFakeOpenAI();
    config.OPENAI_BASE_URL = fake.url;
    config.OPENAI_API_KEY = 'sk-fake';
    config.OPENAI_SIP_WEBHOOK_SECRET = secret;
    const agent = await insertAgent(A.tenantId, { engine: 'openai_realtime', behavior: { escalationEnabled: false } }, 'inbound');
    await db.insert(s.phoneNumbers).values({ provider: 'twilio', numberE164: '+14155550188', country: 'US', status: 'assigned', tenantId: A.tenantId, inboundAgentId: agent.id });
    const ev = {
      object: 'event',
      id: 'evt_2',
      type: 'realtime.call.incoming',
      created_at: Math.floor(Date.now() / 1000),
      data: { call_id: 'rtc_123', sip_headers: [{ name: 'From', value: '"Pat" <sip:+14155550111@carrier.example.com>' }, { name: 'To', value: '<sip:+14155550188@sip.api.openai.com>' }] },
    };
    const r = await send(ev);
    expect(r.status).toBe(200);
    expect(r.body.accepted).toBe(true);
    const accept = fake.rest.find((x) => x.path === '/v1/realtime/calls/rtc_123/accept');
    expect(accept?.body.type).toBe('realtime');
    expect(accept?.body.instructions).toContain('Rita');
    expect(accept?.body.audio.input.format).toBeUndefined();
    const [call] = await db.select().from(s.calls).where(eq(s.calls.id, r.body.callId));
    expect(call).toMatchObject({ channel: 'sip', engine: 'openai_realtime', provider: 'openai', direction: 'inbound', fromNumber: '+14155550111', status: 'in_progress' });

    expect(await waitFor(() => fake.sockets.length === 1)).toBe(true);
    const side = fake.sockets[0]!;
    expect((side as any).reqUrl).toContain('call_id=rtc_123');
    side.send(JSON.stringify({ type: 'conversation.item.input_audio_transcription.completed', transcript: 'Thanks, bye' }));
    side.send(JSON.stringify({ type: 'response.done', response: { output: [{ type: 'function_call', call_id: 'fc_9', name: 'end_call', arguments: '{"reason":"completed"}' }] } }));
    expect(await waitFor(() => fake.rest.some((x) => x.path === '/v1/realtime/calls/rtc_123/hangup'), 8000)).toBe(true);
    expect(
      await waitFor(async () => {
        const [row] = await db.select().from(s.calls).where(eq(s.calls.id, call!.id));
        return row!.status === 'completed';
      }, 8000),
    ).toBe(true);
    const [done] = await db.select().from(s.calls).where(eq(s.calls.id, call!.id));
    expect((done!.conversation as any[]).some((c) => c.action === 'end')).toBe(true);

    // Unrouted number → rejected via the OpenAI API.
    const r2 = await send({ ...ev, id: 'evt_3', data: { call_id: 'rtc_404', sip_headers: [{ name: 'To', value: '<sip:+19995550000@sip.api.openai.com>' }] } });
    expect(r2.body.accepted).toBe(false);
    expect(fake.rest.some((x) => x.path === '/v1/realtime/calls/rtc_404/reject')).toBe(true);
    await fake.close();
    config.OPENAI_BASE_URL = saved.OPENAI_BASE_URL;
    config.OPENAI_API_KEY = '';
  });
});
