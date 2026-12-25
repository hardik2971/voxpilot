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
import { renderTemplate } from '../src/engine/agent-runtime';
import { sanitizeCallVariables } from '../src/engine/call-variables';
import { deepMergeConfig, pickSent } from '../src/modules/agents';

let app: Express;
let token: string;
let tenantId: string;
const auth = () => ({ authorization: `Bearer ${token}` });
const voice = { provider: 'simulator', voiceId: 'demo-aria', voiceName: 'Aria', model: 'eleven_turbo_v2_5' };

beforeAll(async () => {
  await runMigrations();
  await ensureBaseData();
  app = createApp();
  const res = await request(app)
    .post('/api/v1/auth/register')
    .send({ name: 'Fix Owner', email: 'fixes-owner@example.com', password: 'Str0ngPassw0rd!', companyName: 'Fixes Co', acceptTerms: true, country: 'US', timezone: 'UTC' });
  expect(res.status).toBe(201);
  token = res.body.accessToken;
  tenantId = res.body.tenant.id;
  const [scale] = await db.select().from(s.plans).where(eq(s.plans.slug, 'scale'));
  await db.update(s.tenants).set({ planId: scale!.id }).where(eq(s.tenants.id, tenantId));
  const c = await request(app)
    .patch('/api/v1/tenants/current')
    .set(auth())
    .send({ compliance: { allowedCountries: ['US'], acknowledgedTerms: true, dncListReviewed: true, aiDisclosureEnabled: true, callingHoursStart: '00:00', callingHoursEnd: '00:00' } });
  expect(c.status).toBe(200);
});

describe('partial agent config updates', () => {
  it('pickSent keeps only the paths that were sent', () => {
    expect(pickSent({ a: 1, b: { x: 1, y: 2 }, c: [1] }, { b: { y: 5 } })).toEqual({ b: { y: 2 } });
    expect(deepMergeConfig({ a: 1, b: { x: 1, y: 2 } }, { b: { y: 3 } })).toEqual({ a: 1, b: { x: 1, y: 3 } });
    expect(deepMergeConfig({ list: [1, 2] }, { list: [3] })).toEqual({ list: [3] });
  });

  it('PATCH with part of the config leaves every other setting untouched', async () => {
    const create = await request(app)
      .post('/api/v1/agents')
      .set(auth())
      .send({ name: 'Partial', direction: 'outbound', config: { greeting: 'Hello there', systemPrompt: 'Sell solar.', voice, behavior: { turnTimeoutSec: 2.5, maxDurationSec: 420 } } });
    expect(create.status).toBe(201);
    const id = create.body.id as string;

    const upd = await request(app).patch(`/api/v1/agents/${id}`).set(auth()).send({ config: { closing: 'Bye now!' } });
    expect(upd.status).toBe(200);
    expect(upd.body.config).toMatchObject({ greeting: 'Hello there', systemPrompt: 'Sell solar.', closing: 'Bye now!', behavior: { turnTimeoutSec: 2.5, maxDurationSec: 420 } });
    expect(upd.body.config.voice.voiceId).toBe('demo-aria');

    // A nested partial changes one field and keeps its siblings.
    const nested = await request(app).patch(`/api/v1/agents/${id}`).set(auth()).send({ config: { behavior: { turnTimeoutSec: 4 } } });
    expect(nested.status).toBe(200);
    expect(nested.body.config.behavior).toMatchObject({ turnTimeoutSec: 4, maxDurationSec: 420 });
    expect(nested.body.config.greeting).toBe('Hello there');

    // Validation still applies to what was sent.
    expect((await request(app).patch(`/api/v1/agents/${id}`).set(auth()).send({ config: { behavior: { turnTimeoutSec: 99 } } })).status).toBe(400);
  });
});

describe('POST /calls variables', () => {
  it('sanitizes variables and never overrides built-in placeholders', () => {
    const v = sanitizeCallVariables({ plan: 'pro', first_name: 'Mallory', 'bad key': 'x', note: 'line1\nline2 {{x}} <b>', nested: { a: 1 }, n: 42 });
    expect(v).toEqual({ plan: 'pro', note: 'line1 line2 x b', n: '42' });
    const ctx = { companyName: 'Acme', contact: { firstName: 'Grace' }, variables: { plan: 'pro', first_name: 'ignored' } };
    expect(renderTemplate('Hi {{first_name}}, your {{plan}} plan at {{company}} {{unknown}}', ctx, 'Ava')).toBe('Hi Grace, your pro plan at Acme {{unknown}}');
  });

  it('renders API variables in the greeting of the placed call', { timeout: 120_000 }, async () => {
    const create = await request(app)
      .post('/api/v1/agents')
      .set(auth())
      .send({ name: 'Renewals', direction: 'outbound', config: { greeting: 'Hi {{first_name}}, calling about your {{plan}} plan renewal on {{renewal_date}}.', systemPrompt: 'Help with renewals.', voice } });
    expect(create.status).toBe(201);
    expect((await request(app).post(`/api/v1/agents/${create.body.id}/publish`).set(auth()).send({ notes: 'v1' })).status).toBe(200);

    const r = await request(app)
      .post('/api/v1/calls')
      .set(auth())
      .send({ agentId: create.body.id, phone: '+14155550188', variables: { first_name: 'Grace', plan: 'Pro', renewal_date: 'December 1' }, consent: { status: 'granted', source: 'test' } });
    expect(r.status).toBe(201);
    // The call simulator imitates real outcomes from the call ID (about 28% no answer, busy, voicemail or failed),
    // so a random call may never reach the greeting. Test calls are always answered: mark it before the simulator runs.
    await db.update(s.calls).set({ isTest: true }).where(eq(s.calls.id, r.body.id));
    let conversation: Array<{ speaker: string; text: string }> = [];
    const start = Date.now();
    while (Date.now() - start < 90_000) {
      await drainQueue(20);
      const [row] = await db.select({ status: s.calls.status, conversation: s.calls.conversation }).from(s.calls).where(eq(s.calls.id, r.body.id));
      conversation = (row?.conversation ?? []) as typeof conversation;
      if (row?.status === 'completed' || row?.status === 'failed') break;
      await new Promise((x) => setTimeout(x, 60));
    }
    const opening = conversation.find((c) => c.speaker === 'agent')?.text ?? '';
    expect(opening).toContain('Hi Grace, calling about your Pro plan renewal on December 1.');
  });
});
