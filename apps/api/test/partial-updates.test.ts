import { beforeAll, describe, expect, it } from 'vitest';
import request from 'supertest';
import { eq } from 'drizzle-orm';
import type { Express } from 'express';
import { runMigrations } from '../src/db/migrate';
import { ensureBaseData, SUPER_ADMIN } from '../src/db/seed/base';
import { db } from '../src/db/client';
import * as s from '../src/db/schema';
import { createApp } from '../src/app';
import '../src/engine';

// zod's .partial() fills in defaults for keys that were not sent. These tests make sure an edit of one
// field never resets the others (PATCH handlers use parsePatch).

let app: Express;
let token: string;
let admin: string;
let agentId: string;
const auth = (t = token) => ({ authorization: `Bearer ${t}` });
const voice = { provider: 'simulator', voiceId: 'demo-aria', voiceName: 'Aria', model: 'eleven_turbo_v2_5' };

beforeAll(async () => {
  await runMigrations();
  await ensureBaseData();
  app = createApp();
  const res = await request(app)
    .post('/api/v1/auth/register')
    .send({ name: 'Patch Owner', email: 'partial-owner@example.com', password: 'Str0ngPassw0rd!', companyName: 'Partial Co', acceptTerms: true, country: 'US', timezone: 'UTC' });
  expect(res.status).toBe(201);
  token = res.body.accessToken;
  const [scale] = await db.select().from(s.plans).where(eq(s.plans.slug, 'scale'));
  await db.update(s.tenants).set({ planId: scale!.id }).where(eq(s.tenants.id, res.body.tenant.id));
  const c = await request(app)
    .patch('/api/v1/tenants/current')
    .set(auth())
    .send({ compliance: { allowedCountries: ['US', 'CA'], acknowledgedTerms: true, dncListReviewed: true, aiDisclosureEnabled: true, callingHoursStart: '00:00', callingHoursEnd: '00:00' }, recordingPolicy: { enabled: false, retentionDays: 45 } });
  expect(c.status).toBe(200);
  const a = await request(app).post('/api/v1/agents').set(auth()).send({ name: 'Patch Agent', config: { greeting: 'Hi', systemPrompt: 'Be brief.', voice } });
  agentId = a.body.id;
  expect((await request(app).post(`/api/v1/agents/${agentId}/publish`).set(auth()).send({ notes: 'v1' })).status).toBe(200);
  const login = await request(app).post('/api/v1/auth/login').send({ email: SUPER_ADMIN.email, password: SUPER_ADMIN.password });
  admin = login.body.accessToken;
});

describe('partial updates keep the fields that were not sent', () => {
  it('contact: changing tags, stage or notes keeps the name', async () => {
    const c = await request(app).post('/api/v1/contacts').set(auth()).send({ firstName: 'Emily', lastName: 'Carter', phone: '+14155550101', company: 'Carter Family' });
    expect(c.status).toBe(201);
    for (const body of [{ tags: ['homeowner'] }, { leadStage: 'contacted' }, { notes: 'Call after 5pm' }, { archived: false }]) {
      const r = await request(app).patch(`/api/v1/contacts/${c.body.id}`).set(auth()).send(body);
      expect(r.status).toBe(200);
      expect(r.body).toMatchObject({ firstName: 'Emily', lastName: 'Carter', company: 'Carter Family' });
    }
  });

  it('workspace: one compliance or recording field keeps the rest', async () => {
    const r = await request(app).patch('/api/v1/tenants/current').set(auth()).send({ compliance: { dncListReviewed: true } });
    expect(r.status).toBe(200);
    expect(r.body.compliance).toMatchObject({ allowedCountries: ['US', 'CA'], callingHoursStart: '00:00', callingHoursEnd: '00:00', acknowledgedTerms: true });
    const p = await request(app).patch('/api/v1/tenants/current').set(auth()).send({ recordingPolicy: { transcriptRetentionDays: 200 } });
    expect(p.body.recordingPolicy).toMatchObject({ enabled: false, retentionDays: 45, transcriptRetentionDays: 200 });
  });

  it('campaign: a description edit keeps the schedule and limits; a partial schedule merges', async () => {
    const c = await request(app)
      .post('/api/v1/campaigns')
      .set(auth())
      .send({ name: 'Keep settings', agentId, goal: 'appointment_setting', timezone: 'Asia/Kolkata', maxConcurrent: 7, maxCallDurationSec: 120, recordingEnabled: false, schedule: { weekdays: [6], windowStart: '10:00', windowEnd: '12:00' } });
    expect(c.status).toBe(201);
    const r = await request(app).patch(`/api/v1/campaigns/${c.body.id}`).set(auth()).send({ description: 'Only this changed' });
    expect(r.status).toBe(200);
    expect(r.body).toMatchObject({ description: 'Only this changed', goal: 'appointment_setting', timezone: 'Asia/Kolkata', maxConcurrent: 7, maxCallDurationSec: 120, recordingEnabled: false });
    expect(r.body.schedule).toMatchObject({ weekdays: [6], windowStart: '10:00', windowEnd: '12:00' });
    const s2 = await request(app).patch(`/api/v1/campaigns/${c.body.id}`).set(auth()).send({ schedule: { windowEnd: '14:00' } });
    expect(s2.body.schedule).toMatchObject({ weekdays: [6], windowStart: '10:00', windowEnd: '14:00' });
  });

  it('campaign: settings of a running campaign can be saved (web limits form)', async () => {
    const contact = await request(app).post('/api/v1/contacts').set(auth()).send({ firstName: 'Run', phone: '+14155550177', consentStatus: 'granted', consentSource: 'web form' });
    const c = await request(app)
      .post('/api/v1/campaigns')
      .set(auth())
      .send({ name: 'Running edit', agentId, contactIds: [contact.body.id], schedule: { weekdays: [0, 1, 2, 3, 4, 5, 6], windowStart: '00:00', windowEnd: '23:59' } });
    expect((await request(app).post(`/api/v1/campaigns/${c.body.id}/start`).set(auth()).send({})).status).toBe(200);
    const [row] = await db.select().from(s.campaigns).where(eq(s.campaigns.id, c.body.id));
    expect(row!.status).toBe('running');
    // Same payload shape as the web form: no type, no agent.
    const r = await request(app).patch(`/api/v1/campaigns/${c.body.id}`).set(auth()).send({ maxConcurrent: 2, recordingEnabled: true });
    expect(r.status).toBe(200);
    expect(r.body.maxConcurrent).toBe(2);
    // Sending the current agent is not a change; another agent still needs a pause.
    expect((await request(app).patch(`/api/v1/campaigns/${c.body.id}`).set(auth()).send({ agentId })).status).toBe(200);
    const other = await request(app).post('/api/v1/agents').set(auth()).send({ name: 'Other Agent', config: { voice } });
    expect((await request(app).patch(`/api/v1/campaigns/${c.body.id}`).set(auth()).send({ agentId: other.body.id })).status).toBe(400);
  });

  it('automation: pausing keeps the description, conditions and version', async () => {
    const wf = await request(app)
      .post('/api/v1/workflows')
      .set(auth())
      .send({ name: 'Tag hot leads', description: 'Adds a tag', trigger: 'call.completed', match: 'any', conditions: [{ field: 'leadScore', op: 'gte', value: 70 }], actions: [{ type: 'add_tag', config: { tag: 'hot' } }] });
    expect(wf.status).toBe(201);
    const r = await request(app).patch(`/api/v1/workflows/${wf.body.id}`).set(auth()).send({ isActive: false });
    expect(r.status).toBe(200);
    expect(r.body).toMatchObject({ isActive: false, description: 'Adds a tag', version: wf.body.version });
    expect(r.body.definition).toMatchObject({ match: 'any', conditions: [{ field: 'leadScore', op: 'gte', value: 70 }] });
  });

  it('admin: a plan price edit keeps visibility and features; a package toggle keeps its bonus', async () => {
    const p = await request(app)
      .post('/api/v1/admin/plans')
      .set(auth(admin))
      .send({ name: 'Hidden Pro', slug: 'hidden-pro', description: 'Invite only', priceMonthly: 4900, priceYearly: 49000, includedCredits: 100, trialDays: 14, limits: { agents: 5, campaigns: 5, contacts: 500, concurrentCalls: 2, phoneNumbers: 1, teamMembers: 3, knowledgeMb: 10 }, features: ['Priority support'], isPublic: false, isFeatured: true, sortOrder: 9 });
    expect(p.status).toBe(201);
    const r = await request(app).patch(`/api/v1/admin/plans/${p.body.id}`).set(auth(admin)).send({ priceMonthly: 5900 });
    expect(r.status).toBe(200);
    expect(r.body).toMatchObject({ priceMonthly: 5900, description: 'Invite only', trialDays: 14, features: ['Priority support'], isPublic: false, isFeatured: true, sortOrder: 9 });
    const pkg = await request(app).post('/api/v1/admin/credit-packages').set(auth(admin)).send({ name: 'Bonus pack', credits: 1000, bonusCredits: 150, price: 1900, currency: 'EUR' });
    const off = await request(app).patch(`/api/v1/admin/credit-packages/${pkg.body.id}`).set(auth(admin)).send({ isActive: false });
    expect(off.body).toMatchObject({ isActive: false, bonusCredits: 150, currency: 'EUR' });
  });
});
