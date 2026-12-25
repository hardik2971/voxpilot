import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import crypto from 'node:crypto';
import request from 'supertest';
import { and, eq } from 'drizzle-orm';
import type { Express } from 'express';
import { runMigrations } from '../src/db/migrate';
import { ensureBaseData, SUPER_ADMIN } from '../src/db/seed/base';
import { db } from '../src/db/client';
import * as s from '../src/db/schema';
import { createApp } from '../src/app';
import { processLocalRenewals, remindPrepaidRenewals } from '../src/services/billing';

// Razorpay has no recurring billing here: plans bought through it are prepaid for one period.
let app: Express;
let token: string;
let tenantId: string;
let growthId: string;
const WEBHOOK_SECRET = 'rzp-webhook-secret-for-tests';
const auth = () => ({ authorization: `Bearer ${token}` });
const realFetch = globalThis.fetch;
let linkSeq = 0;

/** Razorpay sends payment_link.paid for the link the checkout created. */
async function payRazorpay(paymentId: string) {
  const [p] = await db.select().from(s.payments).where(eq(s.payments.id, paymentId));
  const body = JSON.stringify({ event: 'payment_link.paid', created_at: Date.now(), payload: { payment_link: { entity: { id: p!.checkoutRef, reference_id: paymentId, notes: { payment_id: paymentId } } }, payment: { entity: { id: `pay_${crypto.randomUUID().slice(0, 8)}`, amount: p!.amount } } } });
  const sig = crypto.createHmac('sha256', WEBHOOK_SECRET).update(body).digest('hex');
  const r = await request(app).post('/api/v1/webhooks/payments/razorpay').set({ 'content-type': 'application/json', 'x-razorpay-signature': sig, 'x-razorpay-event-id': `evt_${crypto.randomUUID()}` }).send(body);
  expect(r.status).toBe(200);
}

async function checkoutGrowth(interval: 'month' | 'year' = 'month') {
  const r = await request(app).post('/api/v1/billing/checkout').set(auth()).send({ planId: growthId, interval, provider: 'razorpay' });
  expect(r.status).toBe(200);
  expect(r.body.checkoutUrl).toMatch(/^https:\/\/rzp\.io\//);
  return r.body.paymentId as string;
}

const activeSub = async () => (await db.select().from(s.subscriptions).where(and(eq(s.subscriptions.tenantId, tenantId), eq(s.subscriptions.status, 'active'))))[0];
const balance = async () => (await request(app).get('/api/v1/billing/summary').set(auth())).body.credits.available as number;
const days = (d: Date | null | undefined) => ((d?.getTime() ?? 0) - Date.now()) / 86_400_000;

beforeAll(async () => {
  await runMigrations();
  await ensureBaseData();
  app = createApp();
  globalThis.fetch = (async (input: any, init?: any) => {
    const url = String(input?.url ?? input);
    if (url === 'https://api.razorpay.com/v1/payment_links') {
      linkSeq++;
      return new Response(JSON.stringify({ id: `plink_${linkSeq}`, short_url: `https://rzp.io/rzp/test${linkSeq}` }), { status: 200, headers: { 'content-type': 'application/json' } });
    }
    return realFetch(input, init);
  }) as typeof fetch;
  const admin = (await request(app).post('/api/v1/auth/login').send({ email: SUPER_ADMIN.email, password: SUPER_ADMIN.password })).body.accessToken;
  const prov = await request(app).post('/api/v1/admin/providers').set({ authorization: `Bearer ${admin}` }).send({ provider: 'razorpay', label: 'Razorpay test', mode: 'test', secrets: { keyId: 'rzp_test_key', keySecret: 'rzp_test_secret', webhookSecret: WEBHOOK_SECRET } });
  expect(prov.status).toBe(201);
  const reg = await request(app).post('/api/v1/auth/register').send({ name: 'Prepaid Owner', email: 'prepaid-owner@example.com', password: 'Str0ngPassw0rd!', companyName: 'Prepaid Co', acceptTerms: true, country: 'IN', timezone: 'Asia/Kolkata' });
  token = reg.body.accessToken;
  tenantId = reg.body.tenant.id;
  const [growth] = await db.select().from(s.plans).where(eq(s.plans.slug, 'growth'));
  growthId = growth!.id;
});

afterAll(() => {
  globalThis.fetch = realFetch;
});

describe('prepaid plans through Razorpay', () => {
  it('the gateway is offered for plans, as prepaid', async () => {
    const sum = await request(app).get('/api/v1/billing/summary').set(auth());
    expect(sum.body.paymentProviders.find((g: any) => g.name === 'razorpay')).toMatchObject({ supportsSubscriptions: false });
  });

  it('paying activates the plan for one month, without automatic renewal', async () => {
    const before = await balance();
    const paymentId = await checkoutGrowth('month');
    const [pending] = await db.select().from(s.payments).where(eq(s.payments.id, paymentId));
    expect(pending!.description).toContain('1 month, prepaid');
    await payRazorpay(paymentId);
    const sub = await activeSub();
    expect(sub).toMatchObject({ provider: 'razorpay', planId: growthId, cancelAtPeriodEnd: true, providerRef: null, interval: 'month' });
    expect(days(sub!.currentPeriodEnd)).toBeGreaterThan(29.9);
    expect(days(sub!.currentPeriodEnd)).toBeLessThan(30.1);
    const [t] = await db.select().from(s.tenants).where(eq(s.tenants.id, tenantId));
    expect(t!.planId).toBe(growthId);
    expect(await balance()).toBeGreaterThan(before);
    const sum = await request(app).get('/api/v1/billing/summary').set(auth());
    expect(sum.body.subscription.prepaid).toBe(true);
  });

  it('renewing early extends from the current end, so no days are lost', async () => {
    const endBefore = (await activeSub())!.currentPeriodEnd!;
    const paymentId = await checkoutGrowth('month');
    await payRazorpay(paymentId);
    const subs = await db.select().from(s.subscriptions).where(and(eq(s.subscriptions.tenantId, tenantId), eq(s.subscriptions.status, 'active')));
    expect(subs).toHaveLength(1);
    const gained = (subs[0]!.currentPeriodEnd!.getTime() - endBefore.getTime()) / 86_400_000;
    expect(gained).toBeCloseTo(30, 3);
  });

  it('reminds the owners once before the end (in-app and e-mail)', async () => {
    const sub = (await activeSub())!;
    await db.update(s.subscriptions).set({ currentPeriodEnd: new Date(Date.now() + 3 * 86_400_000) }).where(eq(s.subscriptions.id, sub.id));
    await remindPrepaidRenewals();
    await remindPrepaidRenewals();
    const notes = (await db.select().from(s.notifications).where(eq(s.notifications.tenantId, tenantId))).filter((n) => n.dedupeKey?.startsWith('prepaid-renewal-7d'));
    expect(notes).toHaveLength(1);
    const mails = (await db.select().from(s.emailOutbox).where(eq(s.emailOutbox.to, 'prepaid-owner@example.com'))).filter((m) => m.subject.includes('plan ends'));
    expect(mails).toHaveLength(1);
    await db.update(s.subscriptions).set({ currentPeriodEnd: new Date(Date.now() + 12 * 3_600_000) }).where(eq(s.subscriptions.id, sub.id));
    await remindPrepaidRenewals();
    const last = (await db.select().from(s.notifications).where(eq(s.notifications.tenantId, tenantId))).filter((n) => n.dedupeKey?.startsWith('prepaid-renewal-1d'));
    expect(last).toHaveLength(1);
    expect(last[0]!.title).toContain('ends tomorrow');
  });

  it('when the paid period ends without renewal, the workspace moves to the free plan', async () => {
    const sub = (await activeSub())!;
    await db.update(s.subscriptions).set({ currentPeriodEnd: new Date(Date.now() - 60_000) }).where(eq(s.subscriptions.id, sub.id));
    await processLocalRenewals();
    const [after] = await db.select().from(s.subscriptions).where(eq(s.subscriptions.id, sub.id));
    expect(after!.status).toBe('canceled');
    const [t] = await db.select().from(s.tenants).where(eq(s.tenants.id, tenantId));
    const [free] = await db.select().from(s.plans).where(eq(s.plans.id, t!.planId!));
    expect(free!.priceMonthly).toBe(0);
    const ended = (await db.select().from(s.notifications).where(eq(s.notifications.tenantId, tenantId))).find((n) => n.dedupeKey === `plan-ended:${sub.id}`);
    expect(ended?.title).toContain('has ended');
  });

  it('a yearly prepaid plan lasts a year', async () => {
    const paymentId = await checkoutGrowth('year');
    await payRazorpay(paymentId);
    const sub = (await activeSub())!;
    expect(sub.interval).toBe('year');
    expect(days(sub.currentPeriodEnd)).toBeGreaterThan(364.9);
  });
});
