import crypto from 'node:crypto';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import request from 'supertest';
import { and, eq, like } from 'drizzle-orm';
import type { Express } from 'express';
import { FLOW_SECRET_MASK, FLOW_TEMPLATES, validateFlow, type Flow } from '@voxpilot/shared';
import { runMigrations } from '../src/db/migrate';
import { ensureBaseData } from '../src/db/seed/base';
import { db } from '../src/db/client';
import * as s from '../src/db/schema';
import { createApp } from '../src/app';
import '../src/engine';
import { drainQueue } from '../src/queue/queue';
import { config } from '../src/config';
import { allowHostsForTests } from '../src/lib/ssrf';
import { loadRuntimeAgent } from '../src/engine/agents';
import { runFlowTurn, type FlowEnv } from '../src/engine/flow-runtime';
import { agentConfigSchema } from '@voxpilot/shared';
import { computeTwilioSignature } from '../src/providers/telephony/twilio';
import { computePlivoV3Signature } from '../src/providers/telephony/plivo';

let app: Express;
const PW = 'Str0ngPassw0rd!';
interface Ctx {
  token: string;
  tenantId: string;
}
async function register(email: string, company: string): Promise<Ctx> {
  const res = await request(app).post('/api/v1/auth/register').send({ name: 'Builder Owner', email, password: PW, companyName: company, acceptTerms: true, country: 'US', timezone: 'UTC' });
  expect(res.status).toBe(201);
  return { token: res.body.accessToken, tenantId: res.body.tenant.id };
}
const auth = (c: Ctx) => ({ authorization: `Bearer ${c.token}` });
const VOICE = { provider: 'simulator', voiceId: 'demo-aria', voiceName: 'Aria', model: 'eleven_turbo_v2_5' };
const node = (id: string, type: string, data: Record<string, unknown> = {}, y = 0) => ({ id, type, position: { x: 0, y }, data });
const edge = (source: string, target: string, sourceHandle: string | null = null) => ({ id: `${source}-${sourceHandle ?? 'n'}-${target}`, source, target, sourceHandle });

let A: Ctx;
let B: Ctx;
const saved = { ...config };

beforeAll(async () => {
  await runMigrations();
  await ensureBaseData();
  app = createApp();
  A = await register('builder-a@example.com', 'Builder Alpha');
  B = await register('builder-b@example.com', 'Builder Beta');
  const [scale] = await db.select().from(s.plans).where(eq(s.plans.slug, 'scale'));
  for (const t of [A, B]) await db.update(s.tenants).set({ planId: scale!.id }).where(eq(s.tenants.id, t.tenantId));
});
afterAll(async () => {
  Object.assign(config, saved);
  vi.restoreAllMocks();
  await drainQueue(50).catch(() => undefined);
});

async function createFlowAgent(c: Ctx, flow: unknown, extra: Record<string, unknown> = {}) {
  const r = await request(app).post('/api/v1/agents').set(auth(c)).send({ name: 'Builder Flow', agentType: 'flow', direction: 'both', config: { flow, voice: VOICE, ...extra } });
  expect(r.status).toBe(201);
  return r.body.id as string;
}
async function testTurn(c: Ctx, agentId: string, messages: { role: 'user' | 'assistant'; content: string }[], flowState: unknown = null) {
  const r = await request(app).post(`/api/v1/agents/${agentId}/test`).set(auth(c)).send({ messages, flowState });
  expect(r.status).toBe(200);
  return r.body;
}
/** Run a whole test-console conversation; returns every turn. */
async function converse(c: Ctx, agentId: string, answers: string[]) {
  const turns = [await testTurn(c, agentId, [{ role: 'user', content: '__start__' }])];
  const history: { role: 'user' | 'assistant'; content: string }[] = [{ role: 'assistant', content: turns[0].reply }];
  for (const a of answers) {
    history.push({ role: 'user', content: a });
    const t = await testTurn(c, agentId, history, turns[turns.length - 1].flowState);
    history.push({ role: 'assistant', content: t.reply });
    turns.push(t);
  }
  return turns;
}

// ---------------------------------------------------------------- validation

describe('new node validation', () => {
  it('reports missing configuration on the new node types', () => {
    const flow = {
      nodes: [
        node('start', 'start', { text: 'Hi' }),
        node('wh', 'webhook', { url: 'http://insecure.example.com' }),
        node('dl', 'delay', {}),
        node('pa', 'play_audio', { audioUrl: 'ftp://x/y.mp3' }),
        node('em', 'send_email', { to: 'not-an-email, {{email}}', subject: '', body: '' }),
        node('wa', 'send_whatsapp', { config: {} }),
        node('ap', 'appointment', {}),
        node('end', 'end', {}),
      ],
      edges: [edge('start', 'wh'), edge('wh', 'dl'), edge('dl', 'pa'), edge('pa', 'em'), edge('em', 'wa'), edge('wa', 'ap')],
      variables: [],
    } as unknown as Flow;
    const v = validateFlow(flow);
    const msgs = v.errors.map((e) => e.message).join('\n');
    expect(msgs).toMatch(/webhook URL must start with https/);
    expect(msgs).toMatch(/needs a wait between 1 and 60 seconds/);
    expect(msgs).toMatch(/audio URL must start with https/);
    expect(msgs).toMatch(/"not-an-email" is not a valid email address/);
    expect(msgs).not.toMatch(/"\{\{email\}\}" is not a valid/);
    expect(msgs).toMatch(/needs a subject/);
    expect(msgs).toMatch(/needs a WhatsApp template or message body/);
    expect(msgs).toMatch(/needs a connection from its "booked" output/);
  });

  it('every built-in template validates (incl. the real-estate template: 8 nodes, 7 connections)', () => {
    for (const t of FLOW_TEMPLATES) {
      const v = validateFlow(t.flow);
      expect(v.errors, t.id).toEqual([]);
    }
    const re = FLOW_TEMPLATES.find((t) => t.id === 'flow-real-estate-site-visit')!;
    expect(re.flow.nodes).toHaveLength(8);
    expect(re.flow.edges).toHaveLength(7);
    expect(validateFlow(re.flow).warnings).toEqual([]);
  });

  it('a waiting webhook exposes an error output', () => {
    const v = validateFlow({
      nodes: [node('start', 'start', { text: 'Hi' }), node('wh', 'webhook', { url: 'https://hooks.example.com/x', wait: true }), node('end', 'end')],
      edges: [edge('start', 'wh'), edge('wh', 'end', 'next')],
      variables: [],
    } as unknown as Flow);
    expect(v.errors).toEqual([]);
    expect(v.warnings.map((w) => w.message).join()).toMatch(/no "error" connection/);
  });
});

// ---------------------------------------------------------------- Flow Builder API + template run

describe('Flow Builder API', () => {
  let flowId: string;

  it('creates a flow from the real-estate template and lists it as a card', async () => {
    const r = await request(app).post('/api/v1/flows').set(auth(A)).send({ name: 'Site visits', description: 'Books site visits', templateId: 'flow-real-estate-site-visit' });
    expect(r.status).toBe(201);
    flowId = r.body.id;
    expect(r.body).toMatchObject({ nodeCount: 8, connectionCount: 7, active: false, status: 'draft' });
    const list = await request(app).get('/api/v1/flows?pageSize=9').set(auth(A));
    expect(list.status).toBe(200);
    expect(list.body.items.map((x: any) => x.id)).toContain(flowId);
    expect((await request(app).get('/api/v1/flows').set(auth(B))).body.items.map((x: any) => x.id)).not.toContain(flowId);
    expect((await request(app).post('/api/v1/flows').set(auth(A)).send({ name: 'Bad', templateId: 'nope' })).status).toBe(400);
    const templates = await request(app).get('/api/v1/flows/templates').set(auth(A));
    expect(templates.body.items.find((t: any) => t.id === 'flow-real-estate-site-visit')).toMatchObject({ nodeCount: 8, connectionCount: 7 });
  });

  it('runs the real-estate template end to end in the test console', async () => {
    const turns = await converse(A, flowId, ['Priya Sharma', '98765 43210', 'A 3 BHK please', 'the first one']);
    expect(turns[0].reply).toMatch(/Sample Heights/);
    expect(turns[0].reply).toMatch(/full name/);
    expect(turns[2].reply).toMatch(/2 BHK or a 3 BHK/);
    expect(turns[3].reply).toMatch(/When would you like to visit the site\? I have .+ available/);
    expect(turns[3].flowState.awaiting.kind).toBe('slot_choice');
    const last = turns[4];
    expect(last.reply).toMatch(/site visit is confirmed for/);
    expect(last.reply).toMatch(/look forward to showing you around/);
    expect(last.flowState.status).toBe('completed');
    expect(last.flowState.variables).toMatchObject({ full_name: 'Priya Sharma', home_type: '3 BHK', booking_status: 'booked', email_status: 'simulated' });
    const email = last.steps.find((x: any) => x.nodeId === 'notify');
    expect(email.output).toMatchObject({ simulated: true, to: ['sales@example.com'], subject: 'New site visit: Priya Sharma (3 BHK)' });
    // Nothing was booked or emailed from the console.
    expect(await db.select().from(s.appointments).where(eq(s.appointments.tenantId, A.tenantId))).toHaveLength(0);
  });

  it('the active toggle publishes with validation and pauses the flow', async () => {
    const broken = await createFlowAgent(A, { nodes: [node('start', 'start', { text: 'Hi' }), node('em', 'send_email', { to: 'x' })], edges: [edge('start', 'em')], variables: [] });
    const bad = await request(app).post(`/api/v1/flows/${broken}/active`).set(auth(A)).send({ active: true });
    expect(bad.status).toBe(400);
    expect(bad.body.error.details.join(' ')).toMatch(/needs a subject/);

    const on = await request(app).post(`/api/v1/flows/${flowId}/active`).set(auth(A)).send({ active: true });
    expect(on.status).toBe(200);
    expect(on.body).toMatchObject({ active: true, status: 'published', publishedVersion: 1 });
    const off = await request(app).post(`/api/v1/flows/${flowId}/active`).set(auth(A)).send({ active: false });
    expect(off.body).toMatchObject({ active: false, status: 'paused', publishedVersion: 1 });
    // Inactive flows take no API-triggered calls.
    const call = await request(app).post('/api/v1/calls').set(auth(A)).send({ agentId: flowId, phone: '+14155550123' });
    expect([403, 422]).toContain(call.status);
    expect(JSON.stringify(call.body)).toMatch(/inactive|compliance|blocked/i);
    // Re-activating without changes does not create a new version.
    const again = await request(app).post(`/api/v1/flows/${flowId}/active`).set(auth(A)).send({ active: true });
    expect(again.body).toMatchObject({ active: true, publishedVersion: 1 });
    expect((await request(app).post(`/api/v1/flows/${flowId}/active`).set(auth(B)).send({ active: false })).status).toBe(404);
  });

  it('blocks deleting a flow that a running campaign or phone number uses', async () => {
    const [camp] = await db.insert(s.campaigns).values({ tenantId: A.tenantId, name: 'Spring launch', agentId: flowId, status: 'running' } as any).returning();
    const del = await request(app).delete(`/api/v1/flows/${flowId}`).set(auth(A));
    expect(del.status).toBe(409);
    expect(del.body.error.message).toMatch(/Spring launch/);
    const off = await request(app).post(`/api/v1/flows/${flowId}/active`).set(auth(A)).send({ active: false });
    expect(off.status).toBe(409);
    await db.update(s.campaigns).set({ status: 'completed' }).where(eq(s.campaigns.id, camp!.id));
    const usage = await request(app).get(`/api/v1/flows/${flowId}/usage`).set(auth(A));
    expect(usage.body.campaigns).toHaveLength(0);
    const copy = await request(app).post('/api/v1/flows').set(auth(A)).send({ name: 'Throwaway' });
    expect((await request(app).delete(`/api/v1/flows/${copy.body.id}`).set(auth(B))).status).toBe(404);
    expect((await request(app).delete(`/api/v1/flows/${copy.body.id}`).set(auth(A))).status).toBe(200);
    expect((await request(app).get('/api/v1/flows').set(auth(A))).body.items.map((x: any) => x.id)).not.toContain(copy.body.id);
  });

  it('lists executions tenant-wide with filters and isolation', async () => {
    const all = await request(app).get('/api/v1/flow-executions').set(auth(A));
    expect(all.status).toBe(200);
    expect(all.body.items.length).toBeGreaterThan(0);
    const row = all.body.items.find((x: any) => x.agentId === flowId);
    expect(row).toMatchObject({ flowName: 'Site visits', channel: 'test' });
    const filtered = await request(app).get(`/api/v1/flow-executions?agentId=${flowId}&status=completed&channel=test`).set(auth(A));
    expect(filtered.body.items.every((x: any) => x.agentId === flowId && x.status === 'completed')).toBe(true);
    expect((await request(app).get('/api/v1/flow-executions?channel=call').set(auth(A))).body.items).toHaveLength(0);
    expect((await request(app).get('/api/v1/flow-executions?from=2999-01-01').set(auth(A))).body.total).toBe(0);
    const other = await request(app).get(`/api/v1/flow-executions?agentId=${flowId}`).set(auth(B));
    expect(other.body.total).toBe(0);
    expect((await request(app).get(`/api/v1/flow-executions/${row.id}`).set(auth(B))).status).toBe(404);
  });
});

// ---------------------------------------------------------------- appointment node

describe('appointment node', () => {
  it('offers alternatives when the requested time is taken / outside hours, then books the choice', async () => {
    const id = await createFlowAgent(A, {
      nodes: [node('start', 'start', { text: 'Hi there.' }), node('book', 'appointment', { whenVariable: 'preferred_time', durationMin: 45, title: 'Visit {{first_name}}' }), node('ok', 'end', { text: 'Booked for {{appointment_time}}.' }), node('no', 'end', { text: 'Our team will call you.' })],
      edges: [edge('start', 'book'), edge('book', 'ok', 'next'), edge('book', 'no', 'failed')],
      variables: [{ name: 'preferred_time', defaultValue: 'Sunday at 3am' }],
    });
    const turns = await converse(A, id, ['the second one']);
    expect(turns[0].reply).toMatch(/closest times I have are/);
    expect(turns[0].flowState.awaiting.kind).toBe('slot_choice');
    expect(turns[0].flowState.variables.booking_status).toBe('unavailable');
    expect(turns[1].reply).toMatch(/^Booked for .+\./);
    expect(turns[1].flowState.variables.booking_status).toBe('booked');
    expect(turns[1].flowState.variables.preferred_time).toBe(turns[1].flowState.variables.appointment_time);
  });

  it('follows the failed output after the retries', async () => {
    const id = await createFlowAgent(A, {
      nodes: [node('start', 'start', { text: 'Hi.' }), node('book', 'appointment', { text: 'When suits you?', retries: 0 }), node('ok', 'end', { text: 'Booked.' }), node('no', 'end', { text: 'Our team will call you.' })],
      edges: [edge('start', 'book'), edge('book', 'ok', 'next'), edge('book', 'no', 'failed')],
      variables: [],
    });
    const turns = await converse(A, id, ['banana']);
    expect(turns[0].reply).toMatch(/When suits you\? I have/);
    expect(turns[1].reply).toBe('Our team will call you.');
    expect(turns[1].flowState.variables.booking_status).toBe('failed');
  });

  it('keeps old tool: book_appointment / send_whatsapp flows working unchanged', async () => {
    const id = await createFlowAgent(A, {
      nodes: [
        node('start', 'start', { text: 'Hi.' }),
        node('when', 'question', { text: 'When?', variable: 'preferred_time', validation: 'date' }),
        node('book', 'tool', { tool: 'book_appointment', config: { whenVariable: 'preferred_time' } }),
        node('wa', 'tool', { tool: 'send_whatsapp', config: { body: 'See you {{preferred_time}}' } }),
        node('end', 'end', { text: 'Done for {{preferred_time}}.' }),
      ],
      edges: [edge('start', 'when'), edge('when', 'book'), edge('book', 'wa'), edge('wa', 'end')],
      variables: [],
    });
    let turns = await converse(A, id, ['next wednesday at 11am']);
    // Whether that slot is free depends on today's date/time; if the agent offers alternatives, accept the first.
    if (turns[turns.length - 1].flowState.awaiting?.kind === 'slot_choice') turns = await converse(A, id, ['next wednesday at 11am', 'the first one']);
    expect(turns[turns.length - 1].flowState.status).toBe('completed');
    const steps = turns.flatMap((x: any) => x.steps);
    expect(steps.find((x: any) => x.nodeId === 'wa')?.output).toMatchObject({ simulated: true, body: expect.stringMatching(/^See you/) });
  });
});

// ---------------------------------------------------------------- webhook node

describe('webhook node', () => {
  it('POSTs the variables as signed JSON with secret headers, and never returns the secrets', async () => {
    allowHostsForTests(['hooks.test']);
    const calls: { url: string; headers: Record<string, string>; body: string }[] = [];
    const realFetch = globalThis.fetch;
    const spy = vi.spyOn(globalThis, 'fetch').mockImplementation(async (input: any, init?: any) => {
      const url = String(input instanceof URL ? input.href : input);
      if (!url.startsWith('https://hooks.test/')) return realFetch(input, init);
      calls.push({ url, headers: init.headers, body: init.body });
      return new Response('{"ok":true}', { status: 200, headers: { 'content-type': 'application/json' } });
    });
    try {
      const id = await createFlowAgent(A, {
        nodes: [
          node('start', 'start', { text: 'Hi.' }),
          node('name', 'question', { text: 'Your name?', variable: 'full_name' }),
          node('wh', 'webhook', { label: 'Notify CRM', url: 'https://hooks.test/lead?src=flow', wait: true, secret: 'whsec_flow_test', headers: [{ key: 'x-api-key', value: 'k-123', secret: true }] }),
          node('ok', 'end', { text: 'Sent {{webhook_status}}.' }),
          node('err', 'end', { text: 'Failed.' }),
        ],
        edges: [edge('start', 'name'), edge('name', 'wh'), edge('wh', 'ok', 'next'), edge('wh', 'err', 'error')],
        variables: [],
      });
      const got = await request(app).get(`/api/v1/agents/${id}`).set(auth(A));
      const wh = got.body.config.flow.nodes.find((n: any) => n.id === 'wh');
      expect(wh.data.secret).toBe(FLOW_SECRET_MASK);
      expect(wh.data.headers[0].value).toBe(FLOW_SECRET_MASK);
      const [row] = await db.select().from(s.agents).where(eq(s.agents.id, id));
      expect(JSON.stringify(row!.config)).not.toContain('whsec_flow_test');
      // Saving the masked values back keeps the stored secrets.
      expect((await request(app).patch(`/api/v1/agents/${id}`).set(auth(A)).send({ config: { flow: got.body.config.flow } })).status).toBe(200);

      const turns = await converse(A, id, ['Dana Scully']);
      expect(turns[1].reply).toBe('Sent 200.');
      expect(calls).toHaveLength(1);
      const c = calls[0]!;
      expect(c.headers['x-api-key']).toBe('k-123');
      expect(c.headers['content-type']).toBe('application/json');
      const payload = JSON.parse(c.body);
      expect(payload).toMatchObject({ event: 'flow.webhook', test: true, flow: { id }, node: { id: 'wh', label: 'Notify CRM' }, variables: { full_name: 'Dana Scully' } });
      const m = /^t=(\d+),v1=([0-9a-f]{64})$/.exec(c.headers['voxpilot-signature']!)!;
      expect(m).toBeTruthy();
      expect(crypto.createHmac('sha256', 'whsec_flow_test').update(`${m[1]}.${c.body}`).digest('hex')).toBe(m[2]);
    } finally {
      spy.mockRestore();
      allowHostsForTests([]);
    }
  });

  it('blocks private / metadata targets and follows the error output', async () => {
    const id = await createFlowAgent(A, {
      nodes: [node('start', 'start', { text: 'Hi.' }), node('wh', 'webhook', { url: 'https://169.254.169.254/latest/meta-data', wait: true }), node('ok', 'end', { text: 'Sent.' }), node('err', 'end', { text: 'Could not notify.' })],
      edges: [edge('start', 'wh'), edge('wh', 'ok', 'next'), edge('wh', 'err', 'error')],
      variables: [],
    });
    const t = await testTurn(A, id, [{ role: 'user', content: '__start__' }]);
    expect(t.reply).toMatch(/Could not notify/);
    expect(t.steps.find((x: any) => x.nodeId === 'wh').error).toMatch(/Blocked/);
    expect(t.flowState.variables.webhook_status).toBe('0');
  });
});

// ---------------------------------------------------------------- delay + play audio

const FAKE_MP3 = Buffer.concat([Buffer.from('ID3'), Buffer.alloc(64, 1)]);

describe('delay and play audio', () => {
  let id: string;
  let audioKey: string;

  it('uploads audio (MP3/WAV only, size-limited, tenant-scoped)', async () => {
    id = await createFlowAgent(A, { nodes: [node('start', 'start', { text: 'Hi.' })], edges: [], variables: [] });
    const bad = await request(app).post(`/api/v1/flows/${id}/audio`).set(auth(A)).attach('file', Buffer.from('<html>not audio</html>'), { filename: 'x.mp3', contentType: 'audio/mpeg' });
    expect(bad.status).toBe(400);
    const big = await request(app).post(`/api/v1/flows/${id}/audio`).set(auth(A)).attach('file', Buffer.alloc(5 * 1024 * 1024 + 10, 0xff), { filename: 'big.mp3', contentType: 'audio/mpeg' });
    expect(big.status).toBe(400);
    expect((await request(app).post(`/api/v1/flows/${id}/audio`).set(auth(B)).attach('file', FAKE_MP3, { filename: 'hold.mp3', contentType: 'audio/mpeg' })).status).toBe(404);
    const ok = await request(app).post(`/api/v1/flows/${id}/audio`).set(auth(A)).attach('file', FAKE_MP3, { filename: 'hold music.mp3', contentType: 'audio/mpeg' });
    expect(ok.status).toBe(201);
    audioKey = ok.body.key;
    expect(audioKey.startsWith(`tenants/${A.tenantId}/flow-audio/${id}/`)).toBe(true);
    const flow = {
      nodes: [
        node('start', 'start', { text: 'Hi {{first_name}}.' }),
        node('wait', 'delay', { text: 'One moment please.', seconds: 3 }),
        node('play', 'play_audio', { audioKey, audioName: 'hold music.mp3', audioMime: 'audio/mpeg' }),
        node('ask', 'question', { text: 'Ready to continue?', variable: 'ready', validation: 'yes_no' }),
        node('end', 'end', { text: 'Bye.' }),
      ],
      edges: [edge('start', 'wait'), edge('wait', 'play'), edge('play', 'ask'), edge('ask', 'end')],
      variables: [],
    };
    expect((await request(app).patch(`/api/v1/agents/${id}`).set(auth(A)).send({ config: { flow } })).status).toBe(200);
  });

  it('shows pauses and a playable audio file in the test console', async () => {
    const t = await testTurn(A, id, [{ role: 'user', content: '__start__' }]);
    expect(t.reply).toMatch(/^Hi Alex\. .*One moment please\. Ready to continue\?$/);
    const kinds = t.cues.map((c: any) => c.kind);
    expect(kinds.slice(-4)).toEqual(['say', 'pause', 'play', 'say']); // (the AI disclosure follows the greeting)
    const pause = t.cues.find((c: any) => c.kind === 'pause');
    const play = t.cues.find((c: any) => c.kind === 'play');
    expect(pause.seconds).toBe(3);
    expect(play.url).toMatch(/^\/api\/v1\/files\//);
    expect(play.key).toBeUndefined();
    const file = await request(app).get(play.url);
    expect(file.status).toBe(200);
    expect(file.headers['content-type']).toMatch(/audio\/mpeg/);
  });

  it('never plays another workspace’s audio key', async () => {
    const foreign = await createFlowAgent(A, {
      nodes: [node('start', 'start', { text: 'Hi.' }), node('play', 'play_audio', { audioKey: `tenants/${B.tenantId}/flow-audio/x/y.mp3` }), node('end', 'end', { text: 'Bye.' })],
      edges: [edge('start', 'play'), edge('play', 'end')],
      variables: [],
    });
    const t = await testTurn(A, foreign, [{ role: 'user', content: '__start__' }]);
    expect(t.cues.some((c: any) => c.kind === 'play')).toBe(false);
    expect(t.steps.find((x: any) => x.nodeId === 'play').error).toMatch(/does not belong/);
  });

  it('renders <Pause> / <Play> in Twilio TwiML and <Wait> outside <GetInput> for Plivo', async () => {
    config.TWILIO_ACCOUNT_SID = 'ACtest';
    config.TWILIO_AUTH_TOKEN = 'twilio-test-token';
    config.PLIVO_AUTH_ID = 'MAPLIVOTEST';
    config.PLIVO_AUTH_TOKEN = 'plivo-test-token';
    const mk = async (provider: string) => {
      const [c] = await db
        .insert(s.calls)
        .values({ tenantId: A.tenantId, agentId: id, direction: 'outbound', provider, providerCallId: `CA${Math.random().toString(36).slice(2, 12)}`, fromNumber: '+14155550100', toNumber: '+14155550199', status: 'ringing', idempotencyKey: `fb:${Math.random()}` })
        .returning();
      return c!;
    };
    const tw = await mk('twilio');
    const path = `/api/v1/webhooks/twilio/voice?callId=${tw.id}`;
    const body = { CallSid: tw.providerCallId!, CallStatus: 'in-progress' };
    const r = await request(app).post(path).set('x-twilio-signature', computeTwilioSignature(config.TWILIO_AUTH_TOKEN, `${config.webhookBaseUrl}${path}`, body)).type('form').send(body);
    expect(r.status).toBe(200);
    expect(r.text).toMatch(/<Gather [^>]+>.*<Say[^>]*>Hi there\.<\/Say>.*<Say[^>]*>One moment please\.<\/Say><Pause length="3"\/><Play>[^<]*\/api\/v1\/files\/[^<]+<\/Play><Say[^>]*>Ready to continue\?<\/Say><\/Gather>/);

    // Caller answers: the opening is not repeated, the flow continues.
    const gpath = `/api/v1/webhooks/twilio/gather?callId=${tw.id}`;
    const gbody = { SpeechResult: 'yes', CallSid: tw.providerCallId! };
    const g = await request(app).post(gpath).set('x-twilio-signature', computeTwilioSignature(config.TWILIO_AUTH_TOKEN, `${config.webhookBaseUrl}${gpath}`, gbody)).type('form').send(gbody);
    expect(g.status).toBe(200);
    expect(g.text).toContain('Bye.');
    expect(g.text).not.toContain('One moment please');
    expect(g.text).toContain('<Hangup/>');

    const pl = await mk('plivo');
    const ppath = `/api/v1/webhooks/plivo/answer?callId=${pl.id}`;
    const pbody = { CallUUID: 'live-uuid-fb', CallStatus: 'in-progress' };
    const nonce = 'fbfbfbfbfbfbfbfbfbfb';
    const p = await request(app).post(ppath).set('x-plivo-signature-v3', computePlivoV3Signature(config.PLIVO_AUTH_TOKEN, 'POST', `${config.webhookBaseUrl}${ppath}`, pbody, nonce)).set('x-plivo-signature-v3-nonce', nonce).type('form').send(pbody);
    expect(p.status).toBe(200);
    expect(p.text).toMatch(/<Wait length="3"\/><GetInput [^>]+><Play>[^<]+<\/Play><Speak[^>]*>Ready to continue\?<\/Speak><\/GetInput>/);
  });

  it('flows never run on a realtime engine (pipeline fallback is recorded)', async () => {
    config.OPENAI_API_KEY = 'sk-test-realtime';
    await db.update(s.agents).set({ config: { ...(await db.select().from(s.agents).where(eq(s.agents.id, id)))[0]!.config, engine: 'openai_realtime' } }).where(eq(s.agents.id, id));
    const [c] = await db
      .insert(s.calls)
      .values({ tenantId: A.tenantId, agentId: id, direction: 'outbound', provider: 'twilio', providerCallId: 'CAflowrt', fromNumber: '+14155550100', toNumber: '+14155550199', status: 'ringing', idempotencyKey: 'fb:rt' })
      .returning();
    const path = `/api/v1/webhooks/twilio/voice?callId=${c!.id}`;
    const body = { CallSid: 'CAflowrt', CallStatus: 'in-progress' };
    const r = await request(app).post(path).set('x-twilio-signature', computeTwilioSignature(config.TWILIO_AUTH_TOKEN, `${config.webhookBaseUrl}${path}`, body)).type('form').send(body);
    expect(r.text).not.toContain('<Stream');
    const ev = await db.select().from(s.callEvents).where(eq(s.callEvents.callId, c!.id));
    expect(JSON.stringify(ev.map((e) => e.payload))).toMatch(/Flow agents run node by node/);
    config.OPENAI_API_KEY = '';
  });
});

// ---------------------------------------------------------------- email + whatsapp

describe('send email / send WhatsApp nodes', () => {
  const env = (flowCfg: Flow, tenantId: string): FlowEnv => ({
    tenantId,
    agentId: crypto.randomUUID(),
    agentName: 'Nova',
    language: 'en-US',
    timezone: 'UTC',
    config: agentConfigSchema.parse({ flow: flowCfg }),
    ctx: { companyName: 'Builder Alpha', contact: { firstName: 'Sam' } },
    isTest: false,
    callId: null,
    contactId: null,
    contactPhone: null,
  });

  it('sends a templated email to a fixed address and a variable, HTML-escaped, rate limited', async () => {
    const flow = {
      nodes: [
        node('start', 'start', { text: 'Hi.' }),
        node('em', 'send_email', { to: 'Sales@Example.com, {{email}}', subject: 'Lead {{full_name}}\r\nBcc: evil@evil.example', body: 'Name: {{full_name}}\nNote: <b>{{note}}</b>' }),
        node('end', 'end', { text: 'Bye.' }),
      ],
      edges: [edge('start', 'em'), edge('em', 'end')],
      variables: [
        { name: 'email', defaultValue: 'caller@example.org' },
        { name: 'full_name', defaultValue: 'Ana Lima' },
        { name: 'note', defaultValue: '<script>x</script>' },
      ],
    } as unknown as Flow;
    const out = await runFlowTurn(flow, null, null, env(flow, A.tenantId));
    expect(out.state.variables.email_status).toBe('sent');
    expect(out.state.counters.emails).toBe(2);
    const rows = await db.select().from(s.emailOutbox).where(like(s.emailOutbox.subject, 'Lead Ana Lima%'));
    expect(rows.map((r) => r.to).sort()).toEqual(['caller@example.org', 'sales@example.com']);
    expect(rows[0]!.subject).toBe('Lead Ana Lima Bcc: evil@evil.example');
    expect(rows[0]!.body).toContain('Name: Ana Lima<br>');
    expect(rows[0]!.body).toContain('&lt;script&gt;x&lt;/script&gt;');
    expect(rows[0]!.body).not.toContain('<script>x</script>');
  });

  it('skips invalid recipients and enforces the per-run cap', async () => {
    const flow = {
      nodes: [
        node('start', 'start', { text: 'Hi.' }),
        node('a', 'send_email', { to: '{{email}}', subject: 'S', body: 'B' }),
        node('b', 'send_email', { to: 'a1@example.com, a2@example.com, a3@example.com', subject: 'Cap', body: 'B' }),
        node('c', 'send_email', { to: 'b1@example.com, b2@example.com, b3@example.com', subject: 'Cap', body: 'B' }),
        node('end', 'end', { text: 'Bye.' }),
      ],
      edges: [edge('start', 'a'), edge('a', 'b'), edge('b', 'c'), edge('c', 'end')],
      variables: [{ name: 'email', defaultValue: 'not an email' }],
    } as unknown as Flow;
    const out = await runFlowTurn(flow, null, null, env(flow, A.tenantId));
    expect(out.steps.find((x) => x.nodeId === 'a')?.error).toMatch(/No valid recipient/);
    expect(out.steps.find((x) => x.nodeId === 'b')?.output).toMatchObject({ sent: 3 });
    expect(out.steps.find((x) => x.nodeId === 'c')?.error).toMatch(/Rate limit/);
    expect(out.state.status).toBe('completed');
  });

  it('the test console only previews emails; the Send WhatsApp node behaves like the old tool', async () => {
    const id = await createFlowAgent(A, {
      nodes: [
        node('start', 'start', { text: 'Hi.' }),
        node('em', 'send_email', { to: 'team@example.com', subject: 'Preview', body: 'x' }),
        node('wa', 'send_whatsapp', { config: { templateName: 'appointment_confirmation', templateVars: ['{{first_name}}'] } }),
        node('end', 'end', { text: 'Bye.' }),
      ],
      edges: [edge('start', 'em'), edge('em', 'wa'), edge('wa', 'end')],
      variables: [],
    });
    const before = (await db.select().from(s.emailOutbox).where(eq(s.emailOutbox.subject, 'Preview'))).length;
    const t = await testTurn(A, id, [{ role: 'user', content: '__start__' }]);
    expect(t.steps.find((x: any) => x.nodeId === 'em').output).toMatchObject({ simulated: true, to: ['team@example.com'] });
    expect(t.steps.find((x: any) => x.nodeId === 'wa').output).toMatchObject({ simulated: true, templateName: 'appointment_confirmation' });
    expect((await db.select().from(s.emailOutbox).where(eq(s.emailOutbox.subject, 'Preview'))).length).toBe(before);
  });
});

// ---------------------------------------------------------------- Voice Agent

describe('Voice Agent (optional) reference', () => {
  it('borrows the voice profile of a same-tenant agent and falls back safely', async () => {
    const mkPrompt = async (c: Ctx, voiceId: string, language: string) => {
      const r = await request(app)
        .post('/api/v1/agents')
        .set(auth(c))
        .send({ name: `Voice ${voiceId}`, agentType: 'prompt', language, config: { systemPrompt: 'Be nice', greeting: 'Hi', voice: { ...VOICE, voiceId, voiceName: voiceId }, ambience: { sound: 'office', volume: 20 }, booking: { durationMin: 90 } } });
      expect(r.status).toBe(201);
      return r.body.id as string;
    };
    const mine = await mkPrompt(A, 'demo-roger', 'es-ES');
    const theirs = await mkPrompt(B, 'demo-zara', 'fr-FR');
    const flowId = await createFlowAgent(A, { nodes: [node('start', 'start', { text: 'Hola.' }), node('end', 'end', { text: 'Adiós.' })], edges: [edge('start', 'end')], variables: [] });

    const voiceAgents = await request(app).get('/api/v1/flows/voice-agents').set(auth(A));
    expect(voiceAgents.body.items.map((x: any) => x.id)).toContain(mine);
    expect(voiceAgents.body.items.map((x: any) => x.id)).not.toContain(theirs);
    expect(voiceAgents.body.items.map((x: any) => x.id)).not.toContain(flowId);

    // Another tenant's agent is dropped on save.
    const cfg0 = (await request(app).get(`/api/v1/agents/${flowId}`).set(auth(A))).body.config;
    await request(app).patch(`/api/v1/agents/${flowId}`).set(auth(A)).send({ config: { ...cfg0, voiceAgentId: theirs } });
    expect((await request(app).get(`/api/v1/agents/${flowId}`).set(auth(A))).body.config.voiceAgentId).toBeNull();

    await request(app).patch(`/api/v1/agents/${flowId}`).set(auth(A)).send({ config: { ...cfg0, voiceAgentId: mine } });
    const rt = (await loadRuntimeAgent(flowId))!;
    expect(rt.config.voiceAgentId).toBe(mine);
    expect(rt.config.voice.voiceId).toBe('demo-roger');
    expect(rt.language).toBe('es-ES');
    expect(rt.config.ambience.sound).toBe('office');
    expect(rt.config.booking.durationMin).toBe(90);
    expect(rt.config.flow?.nodes).toHaveLength(2); // the flow itself is untouched

    // A reference forced to another tenant's agent (e.g. legacy data) is ignored at runtime.
    const [row] = await db.select().from(s.agents).where(eq(s.agents.id, flowId));
    await db.update(s.agents).set({ config: { ...row!.config, voiceAgentId: theirs } }).where(eq(s.agents.id, flowId));
    expect((await loadRuntimeAgent(flowId))!.config.voice.voiceId).toBe('demo-aria');

    // Deleted (archived) voice agent → the flow's own settings.
    await db.update(s.agents).set({ config: { ...row!.config, voiceAgentId: mine } }).where(eq(s.agents.id, flowId));
    expect((await request(app).delete(`/api/v1/agents/${mine}`).set(auth(A))).status).toBe(200);
    const after = (await loadRuntimeAgent(flowId))!;
    expect(after.config.voice.voiceId).toBe('demo-aria');
    expect(after.language).toBe('en-US');
    // The test console keeps working.
    const t = await testTurn(A, flowId, [{ role: 'user', content: '__start__' }]);
    expect(t.reply).toContain('Hola.');
    expect(await db.select().from(s.agents).where(and(eq(s.agents.id, flowId), eq(s.agents.tenantId, A.tenantId)))).toHaveLength(1);
  });
});
