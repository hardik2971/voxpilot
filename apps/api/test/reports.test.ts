import crypto from 'node:crypto';
import { beforeAll, describe, expect, it } from 'vitest';
import request from 'supertest';
import { eq } from 'drizzle-orm';
import type { Express } from 'express';
import { agentConfigSchema } from '@voxpilot/shared';
import { runMigrations } from '../src/db/migrate';
import { ensureBaseData } from '../src/db/seed/base';
import { db } from '../src/db/client';
import * as s from '../src/db/schema';
import { createApp } from '../src/app';
import '../src/engine';
import { extractKeywords, localInsights, normalizeKeywords, type ConversationEntry } from '../src/engine/insights';
import { pdfText } from '../src/modules/reports';

let app: Express;
const PW = 'Str0ngPassw0rd!';

interface Ctx {
  token: string;
  tenantId: string;
}
async function register(email: string, company: string): Promise<Ctx> {
  const res = await request(app).post('/api/v1/auth/register').send({ name: 'Report Owner', email, password: PW, companyName: company, acceptTerms: true, country: 'US', timezone: 'UTC' });
  expect(res.status).toBe(201);
  return { token: res.body.accessToken, tenantId: res.body.tenant.id };
}
const auth = (c: Ctx | string) => ({ authorization: `Bearer ${typeof c === 'string' ? c : c.token}` });

async function member(owner: Ctx, email: string, role: string) {
  const inv = await request(app).post('/api/v1/tenants/current/invitations').set(auth(owner)).send({ email, role });
  expect(inv.status).toBe(201);
  const token = String(inv.body.inviteUrl).split('/invite/')[1];
  const accept = await request(app).post('/api/v1/auth/invitations/accept').send({ token, name: 'Team Member', password: PW });
  expect(accept.status).toBe(200);
  return accept.body.accessToken as string;
}

const binary = (res: any, cb: (err: Error | null, body: Buffer) => void) => {
  const chunks: Buffer[] = [];
  res.on('data', (c: Buffer) => chunks.push(c));
  res.on('end', () => cb(null, Buffer.concat(chunks)));
};

const CONV: ConversationEntry[] = [
  { speaker: 'agent', text: 'Hi Maria, this is Ava, an AI assistant calling on behalf of Brightline Solar. Do you have a quick minute?', at: 0.8 },
  { speaker: 'caller', text: "Sure, I've been meaning to look into this. Do you offer any financing options?", at: 6 },
  { speaker: 'agent', text: 'Good question. We offer $0-down financing and the federal tax credit covers 30% of the system cost. What is your monthly electric bill?', at: 10 },
  { speaker: 'caller', text: 'We own the home and our electric bill is around $250 a month. How long does installation take — and is there a warranty?', at: 18 },
  { speaker: 'agent', text: 'Installation takes one to two days and panels carry a 25-year warranty. Would you like a free consultation?', at: 26 },
  { speaker: 'caller', text: 'Yes, that sounds good. Tomorrow at 2pm works for me.', at: 33 },
  { speaker: 'agent', text: "Great, you're all set for tomorrow at 2pm.", at: 36, action: 'book_appointment', meta: { when: 'tomorrow at 2pm' } },
];

let A: Ctx;
let B: Ctx;
let callId: string;
let campaignId: string;

beforeAll(async () => {
  await runMigrations();
  await ensureBaseData();
  app = createApp();
  A = await register('reports-a@example.com', 'Reports Alpha — Solar & Co');
  B = await register('reports-b@example.com', 'Reports Beta');
  const [scale] = await db.select().from(s.plans).where(eq(s.plans.slug, 'scale'));
  if (scale) await db.update(s.tenants).set({ planId: scale.id }).where(eq(s.tenants.id, A.tenantId));
  const agent = await request(app).post('/api/v1/agents').set(auth(A)).send({ name: 'Ava', direction: 'outbound', config: { greeting: 'Hi', systemPrompt: 'Be helpful.' } });
  expect(agent.status).toBe(201);
  await request(app).post(`/api/v1/agents/${agent.body.id}/publish`).set(auth(A)).send({ notes: 'v1' });
  const contact = await request(app).post('/api/v1/contacts').set(auth(A)).send({ firstName: 'Maria', lastName: 'López', phone: '+14155550188', consentStatus: 'granted' });
  expect(contact.status).toBe(201);
  const camp = await request(app).post('/api/v1/campaigns').set(auth(A)).send({ name: 'Q4 “Solar” push', agentId: agent.body.id, contactIds: [contact.body.id] });
  expect(camp.status).toBe(201);
  campaignId = camp.body.id;
  callId = crypto.randomUUID();
  const now = Date.now();
  await db.insert(s.calls).values({
    id: callId,
    tenantId: A.tenantId,
    agentId: agent.body.id,
    contactId: contact.body.id,
    campaignId,
    direction: 'outbound',
    provider: 'simulator',
    status: 'completed',
    disposition: 'appointment_booked',
    startedAt: new Date(now - 120_000),
    answeredAt: new Date(now - 110_000),
    endedAt: new Date(now - 60_000),
    durationSec: 50,
    billableSec: 50,
    conversation: CONV as any,
    idempotencyKey: `rep:${callId}`,
    settledAt: new Date(),
  });
  const ins = localInsights(CONV, agentConfigSchema.parse({}), 'Maria López');
  await db.insert(s.callInsights).values({ callId, tenantId: A.tenantId, summary: `${ins.summary} Emoji test 🚀 and “quotes”.`, sentiment: ins.sentiment, sentimentScore: ins.sentimentScore, leadScore: ins.leadScore, leadTemperature: ins.leadTemperature, qualified: ins.qualified, keywords: ins.keywords, extracted: ins.extracted, nextAction: ins.nextAction, model: ins.model });
});

describe('keyword extraction', () => {
  it('extracts domain phrases, filters stopwords and names, and dedupes', () => {
    const k = extractKeywords(CONV, { exclude: ['Maria López'] });
    expect(k.length).toBeGreaterThan(2);
    expect(k.length).toBeLessThanOrEqual(8);
    expect(k.some((x) => x.includes('financing')), JSON.stringify(k)).toBe(true);
    expect(k.some((x) => x === 'electric bill' || x === 'tax credit')).toBe(true);
    for (const stop of ['the', 'and', 'you', 'yes', 'sure', 'maria', 'ava', 'brightline', 'tomorrow']) expect(k).not.toContain(stop);
    // A chosen phrase hides its parts.
    if (k.includes('electric bill')) expect(k).not.toContain('bill');
    expect(new Set(k).size).toBe(k.length);
  });

  it('merges plurals and ranks repeated topics first', () => {
    const k = extractKeywords('Battery storage is great. I want battery storage for my solar panels. The solar panel quote and solar panels pricing.');
    expect(k[0]).toMatch(/solar panels|battery storage/);
    expect(k.filter((x) => /^solar panels?$/.test(x))).toHaveLength(1);
    expect(extractKeywords('')).toEqual([]);
    expect(extractKeywords('the and of yes ok um')).toEqual([]);
  });

  it('is deterministic and respects the limit', () => {
    const text = 'warranty installation inverter roof financing quote rebate insurance contract invoice appointment consultation';
    expect(extractKeywords(text, { limit: 3 })).toHaveLength(3);
    expect(extractKeywords(text)).toEqual(extractKeywords(text));
  });

  it('localInsights stores extracted keywords; LLM keywords are normalized', () => {
    const ins = localInsights(CONV, agentConfigSchema.parse({}), 'Maria López');
    expect(ins.keywords.length).toBeGreaterThan(0);
    expect(normalizeKeywords(['Tax Credit', 'tax credit', '  Financing! ', '', 42, 'a'.repeat(80)])).toEqual(['tax credit', 'financing', '42', 'a'.repeat(40)]);
    expect(normalizeKeywords('nope')).toEqual([]);
  });
});

describe('keyword analytics', () => {
  it('returns top keywords with counts and change', async () => {
    const r = await request(app).get('/api/v1/analytics/keywords').set(auth(A)).query({ days: 30 });
    expect(r.status).toBe(200);
    expect(r.body.analyzedCalls).toBe(1);
    expect(r.body.items.length).toBeGreaterThan(0);
    expect(r.body.items[0]).toMatchObject({ count: 1, previous: 0, change: null });
    const other = await request(app).get('/api/v1/analytics/keywords').set(auth(B));
    expect(other.body.items).toHaveLength(0);
    expect((await request(app).get('/api/v1/analytics/keywords').set(auth(A)).query({ from: 'not-a-date' })).status).toBe(400);
  });
});

describe('PDF reports', () => {
  it('pdfText keeps WinAnsi text only', () => {
    expect(pdfText('“Hi” — it’s 5…  🚀 López')).toBe('"Hi" - it\'s 5...   López');
  });

  it('exports the analytics report', async () => {
    const r = await request(app).get('/api/v1/reports/analytics.pdf').query({ days: 30 }).set(auth(A)).buffer(true).parse(binary);
    expect(r.status).toBe(200);
    expect(r.headers['content-type']).toBe('application/pdf');
    expect(r.headers['content-disposition']).toMatch(/attachment; filename="analytics-30d-.*\.pdf"/);
    expect((r.body as Buffer).subarray(0, 4).toString()).toBe('%PDF');
    expect((r.body as Buffer).length).toBeGreaterThan(2000);
  });

  it('exports a call report with transcript', async () => {
    const r = await request(app).get(`/api/v1/reports/calls/${callId}.pdf`).set(auth(A)).buffer(true).parse(binary);
    expect(r.status).toBe(200);
    expect(r.headers['content-type']).toBe('application/pdf');
    expect((r.body as Buffer).subarray(0, 4).toString()).toBe('%PDF');
    const logs = await db.select().from(s.auditLogs).where(eq(s.auditLogs.action, 'reports.call_pdf'));
    expect(logs.some((l) => l.targetId === callId)).toBe(true);
  });

  it('exports a campaign report', async () => {
    const r = await request(app).get(`/api/v1/reports/campaigns/${campaignId}.pdf`).set(auth(A)).buffer(true).parse(binary);
    expect(r.status).toBe(200);
    expect(r.headers['content-type']).toBe('application/pdf');
    expect(r.headers['content-disposition']).toContain('campaign-Q4-Solar-push');
    expect((r.body as Buffer).subarray(0, 4).toString()).toBe('%PDF');
  });

  it('enforces permissions and tenant isolation', async () => {
    expect((await request(app).get('/api/v1/reports/analytics.pdf')).status).toBe(401);
    expect((await request(app).get(`/api/v1/reports/calls/${callId}.pdf`).set(auth(B))).status).toBe(404);
    expect((await request(app).get(`/api/v1/reports/campaigns/${campaignId}.pdf`).set(auth(B))).status).toBe(404);
    const billing = await member(A, 'billing-rep@example.com', 'billing_manager');
    expect((await request(app).get('/api/v1/reports/analytics.pdf').set(auth(billing))).status).toBe(403);
    expect((await request(app).get(`/api/v1/reports/campaigns/${campaignId}.pdf`).set(auth(billing))).status).toBe(403);
    const readonly = await member(A, 'readonly-rep@example.com', 'readonly');
    // Read-only users see analytics but not call transcripts.
    expect((await request(app).get('/api/v1/reports/analytics.pdf').set(auth(readonly))).status).toBe(200);
    expect((await request(app).get(`/api/v1/reports/calls/${callId}.pdf`).set(auth(readonly))).status).toBe(403);
  });
});
