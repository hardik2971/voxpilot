import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import request from 'supertest';
import { and, eq } from 'drizzle-orm';
import type { Express } from 'express';
import { FLOW_SECRET_MASK, validateFlow, type Flow } from '@voxpilot/shared';
import { runMigrations } from '../src/db/migrate';
import { ensureBaseData } from '../src/db/seed/base';
import { db } from '../src/db/client';
import * as s from '../src/db/schema';
import { createApp } from '../src/app';
import '../src/engine';
import { drainQueue } from '../src/queue/queue';
import { agentTurn, openingLine } from '../src/engine/agent-runtime';
import { loadRuntimeAgent } from '../src/engine/agents';
import { parseSpokenNumber, validateAnswer } from '../src/engine/flow-runtime';

let app: Express;
const PW = 'Str0ngPassw0rd!';
interface Ctx {
  token: string;
  tenantId: string;
  userId: string;
}
async function register(email: string, company: string): Promise<Ctx> {
  const res = await request(app).post('/api/v1/auth/register').send({ name: 'Flow Owner', email, password: PW, companyName: company, acceptTerms: true, country: 'US', timezone: 'UTC' });
  expect(res.status).toBe(201);
  return { token: res.body.accessToken, tenantId: res.body.tenant.id, userId: res.body.user.id };
}
const auth = (c: Ctx) => ({ authorization: `Bearer ${c.token}` });
const VOICE = { provider: 'simulator', voiceId: 'demo-aria', voiceName: 'Aria', model: 'eleven_turbo_v2_5' };

let A: Ctx;
let B: Ctx;

beforeAll(async () => {
  await runMigrations();
  await ensureBaseData();
  app = createApp();
  A = await register('flow-a@example.com', 'Flow Alpha');
  B = await register('flow-b@example.com', 'Flow Beta');
  const [scale] = await db.select().from(s.plans).where(eq(s.plans.slug, 'scale'));
  await db.update(s.tenants).set({ planId: scale!.id }).where(eq(s.tenants.id, A.tenantId));
  await db.update(s.tenants).set({ planId: scale!.id }).where(eq(s.tenants.id, B.tenantId));
});
afterAll(async () => {
  await drainQueue(50).catch(() => undefined);
});

const node = (id: string, type: string, data: Record<string, unknown> = {}, y = 0) => ({ id, type, position: { x: 0, y }, data });
const edge = (source: string, target: string, sourceHandle: string | null = null) => ({ id: `${source}-${sourceHandle ?? 'n'}-${target}`, source, target, sourceHandle });

const homeownerFlow = (): Flow =>
  ({
    nodes: [
      node('start', 'start', { label: 'Greeting', text: 'Hi {{first_name}}, this is {{agent_name}}.' }),
      node('owner', 'question', { label: 'Homeowner?', text: 'Do you own your home?', variable: 'owner', validation: 'yes_no', retries: 1 }),
      node('cond', 'condition', { label: 'Owner branch', branches: [{ id: 'yes', label: 'Owner', match: 'all', rules: [{ variable: 'owner', op: 'is_yes', value: '' }] }] }),
      node('bill', 'question', { label: 'Monthly bill', text: 'What is your average monthly electric bill?', variable: 'bill', validation: 'number', retries: 1, retryText: 'Just a number please.' }),
      node('done', 'end', { label: 'Done', text: 'Thanks, a specialist will call you about your {{bill}} dollar bill.' }),
      node('renter', 'end', { label: 'Renter exit', text: 'No problem, solar needs the owner. Goodbye!' }),
    ],
    edges: [edge('start', 'owner'), edge('owner', 'cond'), edge('cond', 'bill', 'yes'), edge('cond', 'renter', 'else'), edge('bill', 'done')],
    variables: [],
  }) as Flow;

async function createFlowAgent(c: Ctx, flow: Flow, extra: Record<string, unknown> = {}) {
  const r = await request(app)
    .post('/api/v1/agents')
    .set(auth(c))
    .send({ name: 'Flow Test Agent', agentType: 'flow', direction: 'outbound', config: { flow, voice: VOICE, ...extra } });
  expect(r.status).toBe(201);
  expect(r.body.agentType).toBe('flow');
  return r.body.id as string;
}

async function testTurn(c: Ctx, agentId: string, messages: { role: 'user' | 'assistant'; content: string }[], flowState: unknown = null) {
  const r = await request(app).post(`/api/v1/agents/${agentId}/test`).set(auth(c)).send({ messages, flowState });
  expect(r.status).toBe(200);
  return r.body;
}

describe('answer parsing', () => {
  it('parses spoken numbers, emails and choices', () => {
    expect(parseSpokenNumber('about $1,200 a month')).toBe(1200);
    expect(parseSpokenNumber('two hundred fifty')).toBe(250);
    expect(parseSpokenNumber('2k')).toBe(2000);
    expect(validateAnswer('email', 'jane dot doe at example dot com')).toEqual({ ok: true, value: 'jane.doe@example.com' });
    expect(validateAnswer('choice', 'probably the second one', { choices: ['this month', 'this quarter', 'later'] })).toEqual({ ok: true, value: 'this quarter' });
    expect(validateAnswer('yes_no', 'nope, I rent')).toEqual({ ok: true, value: 'no' });
    expect(validateAnswer('date', 'banana').ok).toBe(false);
    expect(validateAnswer('date', 'tomorrow at 2pm').ok).toBe(true);
  });
});

describe('flow runtime', () => {
  it('branches on conditions and saves variables', async () => {
    const id = await createFlowAgent(A, homeownerFlow());
    const open = await testTurn(A, id, [{ role: 'user', content: '__start__' }]);
    expect(open.reply).toContain('Hi Alex');
    expect(open.reply).toContain('Do you own your home?');
    expect(open.currentNodeId).toBe('owner');
    const t1 = await testTurn(A, id, [{ role: 'assistant', content: open.reply }, { role: 'user', content: 'Yes I do' }], open.flowState);
    expect(t1.reply).toContain('monthly electric bill');
    expect(t1.flowState.variables.owner).toBe('yes');
    const t2 = await testTurn(A, id, [{ role: 'user', content: 'around 180 dollars' }], t1.flowState);
    expect(t2.reply).toContain('180 dollar bill');
    expect(t2.action).toBe('end');
    expect(t2.flowState.status).toBe('completed');
    expect(t2.flowState.path).toEqual(['start', 'owner', 'cond', 'bill', 'done']);

    const open2 = await testTurn(A, id, [{ role: 'user', content: '__start__' }]);
    const r = await testTurn(A, id, [{ role: 'user', content: 'No, I rent' }], open2.flowState);
    expect(r.reply).toContain('solar needs the owner');
    expect(r.steps.find((st: any) => st.nodeId === 'cond').branch).toBe('else');
  });

  it('validates answers, retries and then continues', async () => {
    const id = await createFlowAgent(A, homeownerFlow());
    const open = await testTurn(A, id, [{ role: 'user', content: '__start__' }]);
    const yes = await testTurn(A, id, [{ role: 'user', content: 'yeah' }], open.flowState);
    const bad = await testTurn(A, id, [{ role: 'user', content: 'banana' }], yes.flowState);
    expect(bad.reply).toBe('Just a number please.');
    expect(bad.flowState.awaiting).toMatchObject({ nodeId: 'bill', attempts: 1 });
    expect(bad.steps[0].error).toMatch(/Expected a number/);
    const good = await testTurn(A, id, [{ role: 'user', content: 'two hundred' }], bad.flowState);
    expect(good.flowState.variables.bill).toBe('200');
    // Exhausting retries continues with an empty value.
    const bad1 = await testTurn(A, id, [{ role: 'user', content: 'banana' }], yes.flowState);
    const bad2 = await testTurn(A, id, [{ role: 'user', content: 'still banana' }], bad1.flowState);
    expect(bad2.flowState.status).toBe('completed');
    expect(bad2.flowState.variables.bill).toBe('');
    expect(bad2.steps[0].error).toMatch(/No valid answer/);
  });

  it('stops runaway loops with the hop guard', async () => {
    const flow = {
      nodes: [node('start', 'start', { text: 'Hello' }), node('a', 'message', { text: 'Ping' }), node('b', 'message', { text: 'Pong' })],
      edges: [edge('start', 'a'), edge('a', 'b'), edge('b', 'a')],
      variables: [],
    } as Flow;
    const id = await createFlowAgent(A, flow);
    const r = await testTurn(A, id, [{ role: 'user', content: '__start__' }]);
    expect(r.flowState.status).toBe('failed');
    expect(r.steps.some((st: any) => /Loop guard/.test(st.error ?? ''))).toBe(true);
    expect(r.steps.length).toBeLessThan(40);
  });

  it('blocks API calls to private and metadata addresses', async () => {
    for (const url of ['http://127.0.0.1/admin', 'http://169.254.169.254/latest/meta-data', 'http://10.0.0.5/x?q={{first_name}}']) {
      const flow = {
        nodes: [
          node('start', 'start', { text: 'Checking.' }),
          node('api', 'api_call', { label: 'CRM lookup', url, method: 'GET', saveAs: [{ variable: 'plan', path: 'data.plan' }] }),
          node('ok', 'end', { text: 'Found it.' }),
          node('err', 'end', { text: 'Lookup failed, a person will call you.' }),
        ],
        edges: [edge('start', 'api'), edge('api', 'ok', 'success'), edge('api', 'err', 'error')],
        variables: [],
      } as Flow;
      const id = await createFlowAgent(A, flow);
      const r = await testTurn(A, id, [{ role: 'user', content: '__start__' }]);
      expect(r.reply).toContain('Lookup failed');
      const api = r.steps.find((st: any) => st.nodeId === 'api');
      expect(api.branch).toBe('error');
      expect(api.error).toMatch(/Blocked/);
    }
  });

  it('rejects publishing an invalid flow with labelled errors', async () => {
    const flow = {
      nodes: [
        node('start', 'start', { text: 'Hi' }),
        node('q', 'question', { label: 'Budget question', text: 'Budget?' }),
        node('t', 'transfer', { label: 'Sales desk' }),
        node('orphan', 'message', { label: 'Lonely message', text: 'Never said' }),
      ],
      edges: [edge('start', 'q'), edge('q', 't')],
      variables: [],
    } as Flow;
    const id = await createFlowAgent(A, flow);
    const got = await request(app).get(`/api/v1/agents/${id}`).set(auth(A));
    expect(got.body.flowValidation.ok).toBe(false);
    expect(got.body.flowValidation.warnings.some((w: any) => /Lonely message.*never be reached/.test(w.message))).toBe(true);
    const pub = await request(app).post(`/api/v1/agents/${id}/publish`).set(auth(A)).send({});
    expect(pub.status).toBe(400);
    const details: string[] = pub.body.error.details;
    expect(details.some((d) => d.includes('"Budget question" needs a variable'))).toBe(true);
    expect(details.some((d) => d.includes('"Sales desk" needs a phone number'))).toBe(true);
    expect(details.some((d) => d.includes('"Lonely message" needs an outgoing connection'))).toBe(true);
    // Dangling edges are rejected even on a draft save.
    const bad = await request(app)
      .patch(`/api/v1/agents/${id}`)
      .set(auth(A))
      .send({ config: { flow: { ...flow, edges: [...flow.edges, edge('q', 'ghost')] } } });
    expect(bad.status).toBe(400);
  });

  it('publishes a valid flow with agentType in the version snapshot', async () => {
    const id = await createFlowAgent(A, homeownerFlow());
    const pub = await request(app).post(`/api/v1/agents/${id}/publish`).set(auth(A)).send({ notes: 'v1' });
    expect(pub.status).toBe(200);
    const versions = await request(app).get(`/api/v1/agents/${id}/versions`).set(auth(A));
    expect(versions.body.items[0].snapshot.agentType).toBe('flow');
    const runtime = await loadRuntimeAgent(id, 1);
    expect(runtime?.agentType).toBe('flow');
    expect(validateFlow(runtime!.config.flow).ok).toBe(true);
  });

  it('round-trips test console state and records executions', async () => {
    const id = await createFlowAgent(A, homeownerFlow());
    const open = await testTurn(A, id, [{ role: 'user', content: '__start__' }]);
    expect(open.executionId).toBeTruthy();
    expect(open.flowState.executionId).toBe(open.executionId);
    const t1 = await testTurn(A, id, [{ role: 'user', content: 'yes' }], open.flowState);
    expect(t1.executionId).toBe(open.executionId);
    const list = await request(app).get(`/api/v1/agents/${id}/executions`).set(auth(A));
    expect(list.status).toBe(200);
    expect(list.body.total).toBe(1);
    expect(list.body.items[0].stepCount).toBeGreaterThanOrEqual(4);
    const one = await request(app).get(`/api/v1/flow-executions/${open.executionId}`).set(auth(A));
    expect(one.status).toBe(200);
    expect(one.body.steps.map((st: any) => st.nodeId)).toEqual(expect.arrayContaining(['start', 'owner', 'cond', 'bill']));
    expect(one.body.isTest).toBe(true);
    // Tampered state is rejected by validation.
    const bad = await request(app).post(`/api/v1/agents/${id}/test`).set(auth(A)).send({ messages: [{ role: 'user', content: 'x' }], flowState: { status: 'hacked' } });
    expect(bad.status).toBe(400);
  });

  it('isolates executions between tenants', async () => {
    const id = await createFlowAgent(A, homeownerFlow());
    const open = await testTurn(A, id, [{ role: 'user', content: '__start__' }]);
    expect((await request(app).get(`/api/v1/flow-executions/${open.executionId}`).set(auth(B))).status).toBe(404);
    expect((await request(app).get(`/api/v1/agents/${id}/executions`).set(auth(B))).status).toBe(404);
    // Replaying A's execution id against B's own agent never appends to A's log.
    const bId = await createFlowAgent(B, homeownerFlow());
    const bTurn = await testTurn(B, bId, [{ role: 'user', content: 'yes' }], open.flowState);
    expect(bTurn.executionId).not.toBe(open.executionId);
    const [aExec] = await db.select().from(s.flowExecutions).where(eq(s.flowExecutions.id, open.executionId));
    expect(aExec!.tenantId).toBe(A.tenantId);
    expect(aExec!.steps.every((st) => st.input !== 'yes')).toBe(true);
  });

  it('persists call state, skips the spoken opening and emits flow.completed', async () => {
    const id = await createFlowAgent(A, homeownerFlow());
    const agent = (await loadRuntimeAgent(id, null))!;
    const [call] = await db
      .insert(s.calls)
      .values({ tenantId: A.tenantId, agentId: id, direction: 'outbound', provider: 'simulator', status: 'in_progress', idempotencyKey: `flowtest-${Date.now()}` })
      .returning();
    const ctx = { companyName: 'Flow Alpha', contact: { firstName: 'Sam' } };
    const opening = openingLine(agent, ctx, { ai: 'This call uses AI.' });
    expect(opening).toBe('Hi Sam, this is Flow Test Agent. This call uses AI. Do you own your home?');
    const t1 = await agentTurn(agent, ctx, [{ role: 'assistant', content: opening }, { role: 'user', content: 'yes' }], { callId: call!.id });
    expect(t1.reply).toBe('What is your average monthly electric bill?');
    const [saved] = await db.select().from(s.calls).where(eq(s.calls.id, call!.id));
    expect(saved!.flowState?.awaiting?.nodeId).toBe('bill');
    const t2 = await agentTurn(agent, ctx, [{ role: 'user', content: '300' }], { callId: call!.id });
    expect(t2.action).toBe('end');
    const events = await db.select().from(s.domainEvents).where(and(eq(s.domainEvents.tenantId, A.tenantId), eq(s.domainEvents.type, 'flow.completed')));
    expect(events.length).toBe(1);
    const data = (events[0]!.payload as any).data;
    expect(data).toMatchObject({ agentId: id, nodeId: 'done', status: 'completed', callId: call!.id, executionId: t2.executionId });
    expect(data.variables.bill).toBe('300');
  });

  it('asks every form field and continues via the submitted handle', async () => {
    const [form] = await db
      .insert(s.forms)
      .values({ tenantId: A.tenantId, name: 'Roof survey', fields: [{ key: 'roof_type', label: 'Roof type', type: 'select', required: true, options: ['Shingle', 'Tile', 'Metal'] }, { key: 'email', label: 'Email', type: 'email', required: true }] })
      .returning();
    const flow = {
      nodes: [node('start', 'start', { text: 'Hi.' }), node('f', 'form', { label: 'Survey', formId: form!.id }), node('end', 'end', { text: 'Thanks, {{roof_type}} noted.' })],
      edges: [edge('start', 'f'), edge('f', 'end', 'submitted')],
      variables: [],
    } as Flow;
    const id = await createFlowAgent(A, flow);
    const open = await testTurn(A, id, [{ role: 'user', content: '__start__' }]);
    expect(open.reply).toContain('roof type');
    const t1 = await testTurn(A, id, [{ role: 'user', content: 'it is tile' }], open.flowState);
    expect(t1.reply.toLowerCase()).toContain('email');
    const t2 = await testTurn(A, id, [{ role: 'user', content: 'sam at example dot com' }], t1.flowState);
    expect(t2.reply).toBe('Thanks, Tile noted.');
    expect(t2.flowState.variables.email).toBe('sam@example.com');
    // Another tenant's form id is stripped on save.
    const bFlowAgent = await createFlowAgent(B, flow);
    const got = await request(app).get(`/api/v1/agents/${bFlowAgent}`).set(auth(B));
    expect(got.body.config.flow.nodes[1].data.formId).toBeUndefined();
  });

  it('queues bookings for post-call processing and transfers to node numbers', async () => {
    const flow = {
      nodes: [
        node('start', 'start', { text: 'Hi.' }),
        node('when', 'question', { text: 'When works?', variable: 'when', validation: 'date' }),
        node('c', 'condition', { branches: [{ id: 'human', label: 'Wants human', match: 'any', rules: [{ variable: 'when', op: 'is_empty', value: '' }] }] }),
        node('book', 'tool', { tool: 'book_appointment', config: { whenVariable: 'when' } }),
        node('end', 'end', { text: 'Booked for {{when}}.' }),
        node('xfer', 'transfer', { text: 'Transferring.', number: '+1 415 555 0142' }),
      ],
      edges: [edge('start', 'when'), edge('when', 'c'), edge('c', 'xfer', 'human'), edge('c', 'book', 'else'), edge('book', 'end')],
      variables: [],
    } as Flow;
    const id = await createFlowAgent(A, flow, { booking: { minNoticeMin: 0 } });
    const open = await testTurn(A, id, [{ role: 'user', content: '__start__' }]);
    const booked = await testTurn(A, id, [{ role: 'user', content: 'Thursday at 3pm' }], open.flowState);
    expect(booked.action).toBe('book_appointment');
    // The scheduling service confirms the slot (availability-checked) and normalizes the spoken time.
    expect(booked.appointmentHint).toMatch(/^Thursday, \w+ \d+ at 3:00 PM$/);
    expect(booked.reply).toBe(`Booked for ${booked.appointmentHint}.`);
    const open2 = await testTurn(A, id, [{ role: 'user', content: '__start__' }]);
    const x1 = await testTurn(A, id, [{ role: 'user', content: 'whatever' }], open2.flowState);
    const x2 = await testTurn(A, id, [{ role: 'user', content: 'dunno' }], x1.flowState);
    const x3 = await testTurn(A, id, [{ role: 'user', content: 'no idea' }], x2.flowState);
    expect(x3.action).toBe('escalate');
    expect(x3.transferNumber).toBe('+14155550142');
  });
});

describe('agent management', () => {
  it('masks secret API headers and keeps them on round trip', async () => {
    const flow = {
      nodes: [
        node('start', 'start', { text: 'Hi' }),
        node('api', 'api_call', { url: 'https://api.example.com/lookup', headers: [{ key: 'Authorization', value: 'Bearer s3cr3t', secret: true }, { key: 'X-Plain', value: 'visible' }] }),
        node('end', 'end', { text: 'Bye' }),
      ],
      edges: [edge('start', 'api'), edge('api', 'end', 'success'), edge('api', 'end', 'error')],
      variables: [],
    } as Flow;
    const id = await createFlowAgent(A, flow);
    const got = await request(app).get(`/api/v1/agents/${id}`).set(auth(A));
    const headers = got.body.config.flow.nodes[1].data.headers;
    expect(headers[0].value).toBe(FLOW_SECRET_MASK);
    expect(headers[1].value).toBe('visible');
    expect(JSON.stringify(got.body)).not.toContain('s3cr3t');
    const [row] = await db.select().from(s.agents).where(eq(s.agents.id, id));
    const stored = (row!.config as any).flow.nodes[1].data.headers[0].value as string;
    expect(stored.startsWith('enc:')).toBe(true);
    // Sending the mask back keeps the stored secret.
    const patch = await request(app).patch(`/api/v1/agents/${id}`).set(auth(A)).send({ config: { flow: got.body.config.flow } });
    expect(patch.status).toBe(200);
    const [row2] = await db.select().from(s.agents).where(eq(s.agents.id, id));
    expect((row2!.config as any).flow.nodes[1].data.headers[0].value).toBe(stored);
    // List endpoint is masked too.
    const list = await request(app).get('/api/v1/agents').set(auth(A)).query({ type: 'flow' });
    expect(JSON.stringify(list.body)).not.toContain(stored);
    expect(list.body.items.every((a: any) => a.agentType === 'flow')).toBe(true);
  });

  it('exports and re-imports an agent without tenant-specific ids', async () => {
    const id = await createFlowAgent(A, homeownerFlow(), { knowledgeSourceIds: [], formIds: [] });
    const exp = await request(app).get(`/api/v1/agents/${id}/export`).set(auth(A));
    expect(exp.status).toBe(200);
    expect(exp.headers['content-disposition']).toMatch(/attachment/);
    expect(exp.body).toMatchObject({ format: 'voxpilot.agent', version: 2, agent: { agentType: 'flow' } });
    expect(exp.body.agent.config.knowledgeSourceIds).toEqual([]);
    expect(exp.body.agent.config.telephony.sipTrunkId).toBeNull();
    const imp = await request(app).post('/api/v1/agents/import').set(auth(B)).send({ ...exp.body, agent: { ...exp.body.agent, name: 'Imported flow' } });
    expect(imp.status).toBe(201);
    expect(imp.body.agentType).toBe('flow');
    expect(imp.body.status).toBe('draft');
    expect(imp.body.config.flow.nodes.map((n: any) => n.id)).toEqual(homeownerFlow().nodes.map((n) => n.id));
    // Malformed documents are rejected.
    expect((await request(app).post('/api/v1/agents/import').set(auth(B)).send({ format: 'other', version: 1, agent: {} })).status).toBe(400);
    // Imported flow works.
    const open = await testTurn(B, imp.body.id, [{ role: 'user', content: '__start__' }]);
    expect(open.reply).toContain('Do you own your home?');
  });

  it('duplicates keep the agent type and the type filter works', async () => {
    const id = await createFlowAgent(A, homeownerFlow());
    const dup = await request(app).post(`/api/v1/agents/${id}/duplicate`).set(auth(A));
    expect(dup.status).toBe(201);
    expect(dup.body.agentType).toBe('flow');
    const prompts = await request(app).get('/api/v1/agents').set(auth(A)).query({ type: 'prompt' });
    expect(prompts.body.items.some((a: any) => a.id === id)).toBe(false);
  });

  it('routes incoming callers by keyword', async () => {
    const r = await request(app)
      .post('/api/v1/agents')
      .set(auth(A))
      .send({
        name: 'Front Desk',
        agentType: 'incoming',
        direction: 'inbound',
        config: {
          greeting: 'Thanks for calling {{company}}.',
          voice: VOICE,
          incoming: {
            menuPrompt: 'Sales, support or billing?',
            routes: [
              { id: 'sales', label: 'Sales', keywords: ['buy', 'pricing'], action: 'transfer', number: '+14155550131' },
              { id: 'billing', label: 'Billing', keywords: ['invoice', 'bill'], action: 'voicemail' },
            ],
          },
        },
      });
    expect(r.status).toBe(201);
    const open = await testTurn(A, r.body.id, [{ role: 'user', content: '__start__' }]);
    expect(open.reply).toContain('Sales, support or billing?');
    const sales = await testTurn(A, r.body.id, [{ role: 'user', content: 'I want to buy panels' }]);
    expect(sales.action).toBe('escalate');
    expect(sales.transferNumber).toBe('+14155550131');
    const bill = await testTurn(A, r.body.id, [{ role: 'user', content: 'question about my invoice' }]);
    expect(bill.flowState.awaiting.kind).toBe('message_taking');
    const msg = await testTurn(A, r.body.id, [{ role: 'user', content: 'Please call me back on 415 555 0199' }], bill.flowState);
    expect(msg.action).toBe('callback');
    expect(msg.flowState.variables.message).toContain('415 555 0199');
    const pub = await request(app).post(`/api/v1/agents/${r.body.id}/publish`).set(auth(A)).send({});
    expect(pub.status).toBe(200);
  });

  it('leaves legacy prompt agents unaffected', async () => {
    const create = await request(app)
      .post('/api/v1/agents')
      .set(auth(A))
      .send({ name: 'Prompt Agent', direction: 'outbound', config: { greeting: 'Hi {{first_name}}', systemPrompt: 'Be helpful.', voice: VOICE, tools: ['book_appointment'] } });
    expect(create.status).toBe(201);
    expect(create.body.agentType).toBe('prompt');
    expect(create.body.config.flow).toBeNull();
    const open = await testTurn(A, create.body.id, [{ role: 'user', content: '__start__' }]);
    expect(open.reply.startsWith('Hi Alex')).toBe(true);
    expect(open.flowState).toBeUndefined();
    const turn = await testTurn(A, create.body.id, [{ role: 'assistant', content: open.reply }, { role: 'user', content: 'Please stop calling me.' }]);
    expect(turn.action).toBe('dnc');
    expect(turn.flowState).toBeUndefined();
    const pub = await request(app).post(`/api/v1/agents/${create.body.id}/publish`).set(auth(A)).send({});
    expect(pub.status).toBe(200);
    const execs = await db.select().from(s.flowExecutions).where(eq(s.flowExecutions.agentId, create.body.id));
    expect(execs.length).toBe(0);
  });

  it('seeds the Nova flow and Iris front-desk demo', async () => {
    const C = await register('flow-seed@example.com', 'Seed Solar');
    const [owner] = await db.select().from(s.users).where(eq(s.users.id, C.userId));
    const contacts = [];
    for (let i = 0; i < 12; i++) {
      const [c] = await db.insert(s.contacts).values({ tenantId: C.tenantId, firstName: `Demo${i}`, lastName: 'Lead', phoneE164: `+1415555${String(100 + i).padStart(4, '0')}` }).returning();
      contacts.push(c!);
    }
    const [ava] = await db.insert(s.agents).values({ tenantId: C.tenantId, name: 'Ava', config: {} }).returning();
    const [leo] = await db.insert(s.agents).values({ tenantId: C.tenantId, name: 'Leo', config: {} }).returning();
    const [line] = await db.insert(s.phoneNumbers).values({ tenantId: C.tenantId, numberE164: '+14155550100', provider: 'simulator', country: 'US' } as any).returning();
    const { seedFlowDemo } = await import('../src/db/seed/feature-flow');
    const ago = (d: number, h = 10, m = 0) => new Date(Date.UTC(2026, 10, 24 - d, h, m));
    const [survey] = await db
      .insert(s.forms)
      .values({ tenantId: C.tenantId, name: 'Solar site survey', fields: [{ key: 'roof_type', label: 'Roof type', type: 'select', required: true, options: ['Asphalt shingle', 'Tile', 'Metal'] }, { key: 'roof_age', label: 'Roof age (years)', type: 'number', required: true }, { key: 'shading', label: 'Shading', type: 'text', required: false }] })
      .returning();
    await seedFlowDemo({ tenantId: C.tenantId, timezone: 'UTC', owner: owner!, team: [owner!], ava: ava!, leo: leo!, contacts, mainLine: line!, ago }, { formIds: { solar_survey: survey!.id } });
    const seeded = await db.select().from(s.agents).where(eq(s.agents.tenantId, C.tenantId));
    const nova = seeded.find((a) => a.name.startsWith('Nova'))!;
    const iris = seeded.find((a) => a.name.startsWith('Iris'))!;
    expect(nova.agentType).toBe('flow');
    expect(nova.status).toBe('published');
    expect(iris.agentType).toBe('incoming');
    expect(validateFlow((nova.config as any).flow).ok).toBe(true);
    const execs = await db.select().from(s.flowExecutions).where(eq(s.flowExecutions.agentId, nova.id));
    expect(execs.length).toBe(12);
    const statuses = new Set(execs.map((e) => e.status));
    expect([...statuses].sort()).toEqual(['abandoned', 'completed', 'transferred']);
    expect(execs.every((e) => e.steps.length > 0 && e.steps.every((st) => !(st.output && typeof st.output === 'object' && 'simulated' in (st.output as object))))).toBe(true);
    expect(execs.filter((e) => e.steps.some((st) => st.nodeId === 'book')).length).toBeGreaterThanOrEqual(5);
    expect(execs.filter((e) => e.steps.some((st) => st.nodeId === 'survey' && !st.error)).length).toBeGreaterThanOrEqual(5);
    expect(execs.flatMap((e) => e.steps).filter((st) => st.nodeId === 'survey' && st.error).length).toBe(0);
  });

  it('stores voice engine, auto-language and turn timeout settings', async () => {
    const id = await createFlowAgent(A, homeownerFlow());
    const p = await request(app)
      .patch(`/api/v1/agents/${id}`)
      .set(auth(A))
      .send({ config: { autoLanguage: true, additionalLanguages: ['es-MX', 'fr-FR'], behavior: { turnTimeoutSec: 2.4 }, engine: 'openai_realtime', voice: { ...VOICE, model: 'eleven_v3' } } });
    expect(p.status).toBe(200);
    expect(p.body.config.autoLanguage).toBe(true);
    expect(p.body.config.behavior.turnTimeoutSec).toBe(2.4);
    expect(p.body.config.voice.model).toBe('eleven_v3');
    const tooFast = await request(app).patch(`/api/v1/agents/${id}`).set(auth(A)).send({ config: { behavior: { turnTimeoutSec: 0.2 } } });
    expect(tooFast.status).toBe(400);
    const pub = await request(app).post(`/api/v1/agents/${id}/publish`).set(auth(A)).send({});
    expect(pub.status).toBe(200);
  });
});
