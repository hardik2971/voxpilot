import { beforeAll, describe, expect, it } from 'vitest';
import request from 'supertest';
import { eq } from 'drizzle-orm';
import type { Express } from 'express';
import { runMigrations } from '../src/db/migrate';
import { ensureBaseData } from '../src/db/seed/base';
import { db } from '../src/db/client';
import * as s from '../src/db/schema';
import { createApp } from '../src/app';

let app: Express;
const PW = 'Str0ngPassw0rd!';
const INV = '/api/v1/tenants/current/invitations';

interface Ctx {
  token: string;
  tenantId: string;
}
const auth = (c: Ctx) => ({ authorization: `Bearer ${c.token}` });

async function register(email: string, company: string): Promise<Ctx> {
  const res = await request(app).post('/api/v1/auth/register').send({ name: 'Seat Owner', email, password: PW, companyName: company, acceptTerms: true, country: 'US', timezone: 'UTC' });
  expect(res.status).toBe(201);
  return { token: res.body.accessToken, tenantId: res.body.tenant.id };
}

async function setPlan(c: Ctx, slug: string) {
  const [plan] = await db.select().from(s.plans).where(eq(s.plans.slug, slug));
  await db.update(s.tenants).set({ planId: plan!.id }).where(eq(s.tenants.id, c.tenantId));
}

const tokenOf = (body: { inviteUrl: string }) => String(body.inviteUrl).split('/invite/')[1];
const accept = (token: string, name = 'New Mate') => request(app).post('/api/v1/auth/invitations/accept').send({ token, name, password: PW });

beforeAll(async () => {
  await runMigrations();
  await ensureBaseData();
  app = createApp();
});

describe('team seat limits (server-side)', () => {
  it('counts open invitations toward seats, so a 2-seat plan cannot hand out extra invites', async () => {
    const owner = await register('seats-owner-1@example.com', 'Seats One');
    await setPlan(owner, 'starter'); // teamMembers: 2 → owner + 1

    const first = await request(app).post(INV).set(auth(owner)).send({ email: 'seat-a@example.com', role: 'analyst' });
    expect(first.status).toBe(201);

    const second = await request(app).post(INV).set(auth(owner)).send({ email: 'seat-b@example.com', role: 'analyst' });
    expect(second.status).toBe(403);
    expect(second.body.error.code).toBe('plan_limit');

    // Re-sending to the same address is not a new seat.
    const resend = await request(app).post(INV).set(auth(owner)).send({ email: 'seat-a@example.com', role: 'analyst' });
    expect(resend.status).toBe(201);

    // Revoking frees the reserved seat.
    const list = await request(app).get('/api/v1/tenants/current/members').set(auth(owner));
    for (const i of list.body.invitations as { id: string }[]) await request(app).delete(`${INV}/${i.id}`).set(auth(owner));
    expect((await request(app).post(INV).set(auth(owner)).send({ email: 'seat-b@example.com', role: 'analyst' })).status).toBe(201);
  });

  it('re-checks the limit when an invitation is accepted and does not create an orphan account', async () => {
    const owner = await register('seats-owner-2@example.com', 'Seats Two');
    // Invite two people while on a larger plan, then downgrade to the 2-seat plan.
    await setPlan(owner, 'growth');
    const a = await request(app).post(INV).set(auth(owner)).send({ email: 'late-a@example.com', role: 'analyst' });
    const b = await request(app).post(INV).set(auth(owner)).send({ email: 'late-b@example.com', role: 'analyst' });
    expect([a.status, b.status]).toEqual([201, 201]);
    await setPlan(owner, 'starter');

    expect((await accept(tokenOf(a.body))).status).toBe(200);

    const over = await accept(tokenOf(b.body));
    expect(over.status).toBe(403);
    expect(over.body.error.code).toBe('plan_limit');
    expect(await db.select().from(s.users).where(eq(s.users.email, 'late-b@example.com'))).toHaveLength(0);

    const members = await request(app).get('/api/v1/tenants/current/members').set(auth(owner));
    expect((members.body.members as { status: string }[]).filter((m) => m.status === 'active')).toHaveLength(2);

    // After an upgrade the same invitation works.
    await setPlan(owner, 'growth');
    expect((await accept(tokenOf(b.body))).status).toBe(200);
  });

  it('never lets concurrent accepts exceed the plan', async () => {
    const owner = await register('seats-owner-3@example.com', 'Seats Three');
    await setPlan(owner, 'growth');
    const invs = await Promise.all(['race-a', 'race-b', 'race-c'].map((n) => request(app).post(INV).set(auth(owner)).send({ email: `${n}@example.com`, role: 'analyst' })));
    expect(invs.every((r) => r.status === 201)).toBe(true);
    await setPlan(owner, 'starter');

    const results = await Promise.all(invs.map((r) => accept(tokenOf(r.body))));
    expect(results.filter((r) => r.status === 200)).toHaveLength(1);
    expect(results.filter((r) => r.status === 403)).toHaveLength(2);

    const members = await request(app).get('/api/v1/tenants/current/members').set(auth(owner));
    expect((members.body.members as { status: string }[]).filter((m) => m.status === 'active')).toHaveLength(2);
  });

  it('reports seat usage on the members list and blocks reactivating past the limit', async () => {
    const owner = await register('seats-owner-5@example.com', 'Seats Five');
    await setPlan(owner, 'growth');
    const a = await request(app).post(INV).set(auth(owner)).send({ email: 'react-a@example.com', role: 'analyst' });
    expect((await accept(tokenOf(a.body))).status).toBe(200);
    const memberA = ((await request(app).get('/api/v1/tenants/current/members').set(auth(owner))).body.members as { id: string; email: string }[]).find((m) => m.email === 'react-a@example.com')!;
    expect((await request(app).patch(`/api/v1/tenants/current/members/${memberA.id}`).set(auth(owner)).send({ status: 'deactivated' })).status).toBe(200);

    await setPlan(owner, 'starter');
    // The freed seat goes to an invitation; reactivating A would need a third seat.
    expect((await request(app).post(INV).set(auth(owner)).send({ email: 'react-b@example.com', role: 'analyst' })).status).toBe(201);
    const list = await request(app).get('/api/v1/tenants/current/members').set(auth(owner));
    expect(list.body.seats).toMatchObject({ used: 1, pending: 1, limit: 2, available: 0, overLimit: false, planName: 'Starter' });

    const reactivate = await request(app).patch(`/api/v1/tenants/current/members/${memberA.id}`).set(auth(owner)).send({ status: 'active' });
    expect(reactivate.status).toBe(403);
    expect(reactivate.body.error.code).toBe('plan_limit');

    // Revoking the invitation frees the seat for A.
    for (const i of list.body.invitations as { id: string }[]) await request(app).delete(`${INV}/${i.id}`).set(auth(owner));
    expect((await request(app).patch(`/api/v1/tenants/current/members/${memberA.id}`).set(auth(owner)).send({ status: 'active' })).status).toBe(200);
  });

  it('refuses a self-service downgrade to a plan with fewer seats than active members', async () => {
    const owner = await register('seats-owner-6@example.com', 'Seats Six');
    await setPlan(owner, 'growth');
    for (const n of ['down-a', 'down-b']) {
      const inv = await request(app).post(INV).set(auth(owner)).send({ email: `${n}@example.com`, role: 'analyst' });
      expect((await accept(tokenOf(inv.body))).status).toBe(200);
    }
    const [starter] = await db.select().from(s.plans).where(eq(s.plans.slug, 'starter'));
    const co = await request(app).post('/api/v1/billing/checkout').set(auth(owner)).send({ planId: starter!.id, interval: 'month', provider: 'sandbox' });
    expect(co.status).toBe(400);
    expect(co.body.error.message).toMatch(/allows 2 team members.*has 3 active.*Remove or deactivate 1 member/);
    const [t] = await db.select().from(s.tenants).where(eq(s.tenants.id, owner.tenantId));
    const [growth] = await db.select().from(s.plans).where(eq(s.plans.slug, 'growth'));
    expect(t!.planId).toBe(growth!.id);
  });

  it('a forced downgrade keeps everyone, warns the workspace and blocks new members', async () => {
    const owner = await register('seats-owner-7@example.com', 'Seats Seven');
    await setPlan(owner, 'growth');
    for (const n of ['forced-a', 'forced-b']) {
      const inv = await request(app).post(INV).set(auth(owner)).send({ email: `${n}@example.com`, role: 'analyst' });
      expect((await accept(tokenOf(inv.body))).status).toBe(200);
    }
    const [growth] = await db.select().from(s.plans).where(eq(s.plans.slug, 'growth'));
    // A subscription set to end at period end, whose period is over: the renewal job moves it to the free plan.
    await db.insert(s.subscriptions).values({ tenantId: owner.tenantId, planId: growth!.id, provider: 'none', status: 'active', interval: 'month', cancelAtPeriodEnd: true, currentPeriodStart: new Date(Date.now() - 40 * 864e5), currentPeriodEnd: new Date(Date.now() - 864e5) });
    const { processLocalRenewals } = await import('../src/services/billing');
    await processLocalRenewals();

    const list = await request(app).get('/api/v1/tenants/current/members').set(auth(owner));
    expect(list.body.seats).toMatchObject({ used: 3, limit: 2, available: 0, overLimit: true, planName: 'Starter' });
    expect((list.body.members as { status: string }[]).filter((m) => m.status === 'active')).toHaveLength(3);

    const bell = await request(app).get('/api/v1/notifications').set(auth(owner));
    expect(bell.body.items.map((i: { title: string }) => i.title)).toContain('Your team is over its seat limit');

    expect((await request(app).post(INV).set(auth(owner)).send({ email: 'forced-c@example.com', role: 'analyst' })).status).toBe(403);
  });

  it('allows unlimited seats when the plan sets -1', async () => {
    const owner = await register('seats-owner-4@example.com', 'Seats Four');
    await setPlan(owner, 'enterprise');
    const [plan] = await db.select().from(s.plans).where(eq(s.plans.slug, 'enterprise'));
    expect(plan!.limits.teamMembers).toBe(-1);
    for (const n of ['u1', 'u2', 'u3']) expect((await request(app).post(INV).set(auth(owner)).send({ email: `${n}-unl@example.com`, role: 'analyst' })).status).toBe(201);
  });
});
