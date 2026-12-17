import { beforeAll, describe, expect, it } from 'vitest';
import request from 'supertest';
import { eq } from 'drizzle-orm';
import type { Express } from 'express';
import { runMigrations } from '../src/db/migrate';
import { ensureBaseData, SUPER_ADMIN } from '../src/db/seed/base';
import { db } from '../src/db/client';
import * as s from '../src/db/schema';
import { createApp } from '../src/app';
import { S3Client } from '../src/lib/s3';
import { purgeClosedWorkspaces } from '../src/services/account-deletion';
import { hasObject, putObject } from '../src/services/storage';

let app: Express;
const PW = 'Str0ngPassw0rd!';
const auth = (t: string) => ({ authorization: `Bearer ${t}` });

async function register(email: string, company: string) {
  const r = await request(app).post('/api/v1/auth/register').send({ name: 'Del Owner', email, password: PW, companyName: company, acceptTerms: true, country: 'US', timezone: 'UTC' });
  expect(r.status).toBe(201);
  return { token: r.body.accessToken as string, tenantId: r.body.tenant.id as string, userId: r.body.user.id as string };
}

/** Invites `email` into the owner's workspace and returns the new member's token. */
async function addMember(ownerToken: string, email: string, role = 'analyst') {
  const inv = await request(app).post('/api/v1/tenants/current/invitations').set(auth(ownerToken)).send({ email, role });
  expect(inv.status).toBe(201);
  const token = String(inv.body.inviteUrl).split('/invite/')[1];
  const acc = await request(app).post('/api/v1/auth/invitations/accept').send({ token, name: 'Team Mate', password: PW });
  expect(acc.status).toBeLessThan(300);
  const login = await request(app).post('/api/v1/auth/login').send({ email, password: PW });
  return login.body.accessToken as string;
}

const del = (token: string, body: Record<string, unknown>) => request(app).post('/api/v1/auth/account/delete').set(auth(token)).send(body);

beforeAll(async () => {
  await runMigrations();
  await ensureBaseData();
  app = createApp();
});

describe('delete my account', () => {
  it('sole member: workspace closes and is kept for 30 days, the account is gone', async () => {
    const a = await register('solo-del@example.com', 'Solo Del Co');
    const contact = await request(app).post('/api/v1/contacts').set(auth(a.token)).send({ firstName: 'Kept', phone: '+14155550111' });
    expect(contact.status).toBe(201);

    const preview = await request(app).get('/api/v1/auth/account/deletion').set(auth(a.token));
    expect(preview.body).toMatchObject({ allowed: true, blocked: [], leave: [], retentionDays: 30 });
    expect(preview.body.close).toEqual([{ tenantId: a.tenantId, name: 'Solo Del Co' }]);

    expect((await del(a.token, { password: 'Wrong-Pass1', confirm: 'DELETE' })).status).toBe(400);
    expect((await del(a.token, { password: PW, confirm: 'delete' })).status).toBe(400);

    const r = await del(a.token, { password: PW, confirm: 'DELETE' });
    expect(r.status).toBe(200);
    expect(r.body.closedWorkspaces).toHaveLength(1);
    const days = (new Date(r.body.purgeAfter).getTime() - Date.now()) / 86_400_000;
    expect(days).toBeGreaterThan(29.9);
    expect(days).toBeLessThan(30.1);

    expect(await db.select().from(s.users).where(eq(s.users.id, a.userId))).toHaveLength(0);
    expect((await request(app).post('/api/v1/auth/login').send({ email: 'solo-del@example.com', password: PW })).status).toBe(401);
    const [t] = await db.select().from(s.tenants).where(eq(s.tenants.id, a.tenantId));
    expect(t).toMatchObject({ status: 'closed' });
    expect(t!.purgeAfter).toBeTruthy();
    // Data is kept during the retention window.
    expect(await db.select().from(s.contacts).where(eq(s.contacts.tenantId, a.tenantId))).toHaveLength(1);
    const mails = await db.select().from(s.emailOutbox).where(eq(s.emailOutbox.to, 'solo-del@example.com'));
    expect(mails.map((m) => m.subject)).toContain('Your VoxPilot account was deleted');
  });

  it('only owner with teammates is blocked until another member is an owner', async () => {
    const o = await register('owner-del@example.com', 'Team Del Co');
    const mateToken = await addMember(o.token, 'mate-del@example.com');
    const agent = await request(app).post('/api/v1/agents').set(auth(o.token)).send({ name: 'Owner made agent' });

    const preview = await request(app).get('/api/v1/auth/account/deletion').set(auth(o.token));
    expect(preview.body.blocked).toEqual([{ tenantId: o.tenantId, name: 'Team Del Co', otherMembers: 1 }]);
    const blocked = await del(o.token, { password: PW, confirm: 'DELETE' });
    expect(blocked.status).toBe(409);
    expect(blocked.body.error.code).toBe('ownership_required');

    const members = await request(app).get('/api/v1/tenants/current/members').set(auth(o.token));
    const mate = members.body.members.find((m: any) => m.email === 'mate-del@example.com');
    expect((await request(app).patch(`/api/v1/tenants/current/members/${mate.id}`).set(auth(o.token)).send({ role: 'owner' })).status).toBe(200);

    expect((await del(o.token, { password: PW, confirm: 'DELETE' })).status).toBe(200);
    const [t] = await db.select().from(s.tenants).where(eq(s.tenants.id, o.tenantId));
    expect(t!.status).not.toBe('closed');
    // Records the owner created stay, without a link to the deleted person.
    const [a] = await db.select().from(s.agents).where(eq(s.agents.id, agent.body.id));
    expect(a).toBeTruthy();
    expect(a!.createdBy).toBeNull();
    const notes = await request(app).get('/api/v1/notifications').set(auth(mateToken));
    expect(JSON.stringify(notes.body)).toContain('deleted their account');
  });

  it('a member who is not the only owner just leaves', async () => {
    const o = await register('keeper-del@example.com', 'Keeper Co');
    const memberToken = await addMember(o.token, 'leaver-del@example.com');
    const preview = await request(app).get('/api/v1/auth/account/deletion').set(auth(memberToken));
    expect(preview.body.leave).toEqual([{ tenantId: o.tenantId, name: 'Keeper Co', role: 'analyst' }]);
    expect((await del(memberToken, { password: PW, confirm: 'DELETE' })).status).toBe(200);
    const members = await request(app).get('/api/v1/tenants/current/members').set(auth(o.token));
    expect(members.body.members.map((m: any) => m.email)).not.toContain('leaver-del@example.com');
    expect(members.body.seats.used).toBe(1);
  });

  it('a Super Admin cannot delete their account here', async () => {
    const login = await request(app).post('/api/v1/auth/login').send({ email: SUPER_ADMIN.email, password: SUPER_ADMIN.password });
    const preview = await request(app).get('/api/v1/auth/account/deletion').set(auth(login.body.accessToken));
    expect(preview.body.allowed).toBe(false);
    expect((await del(login.body.accessToken, { password: SUPER_ADMIN.password, confirm: 'DELETE' })).status).toBe(403);
  });
});

describe('erasing closed workspaces', () => {
  it('after 30 days: files, data and the workspace are erased; numbers go back to the pool', async () => {
    const a = await register('purge-del@example.com', 'Purge Co');
    await request(app).post('/api/v1/contacts').set(auth(a.token)).send({ firstName: 'Gone', phone: '+14155550112' });
    const key = `tenants/${a.tenantId}/kyc/test-doc.pdf`;
    await putObject(key, Buffer.from('%PDF-1.4 test'));
    const [num] = await db.insert(s.phoneNumbers).values({ provider: 'simulator', numberE164: '+14155550990', country: 'US', status: 'assigned', tenantId: a.tenantId }).returning();
    expect((await del(a.token, { password: PW, confirm: 'DELETE' })).status).toBe(200);

    // Not due yet: nothing happens.
    await purgeClosedWorkspaces();
    expect(await db.select().from(s.tenants).where(eq(s.tenants.id, a.tenantId))).toHaveLength(1);
    expect(await hasObject(key)).toBe(true);

    await db.update(s.tenants).set({ purgeAfter: new Date(Date.now() - 1000) }).where(eq(s.tenants.id, a.tenantId));
    await purgeClosedWorkspaces();
    expect(await db.select().from(s.tenants).where(eq(s.tenants.id, a.tenantId))).toHaveLength(0);
    expect(await db.select().from(s.contacts).where(eq(s.contacts.tenantId, a.tenantId))).toHaveLength(0);
    expect(await hasObject(key)).toBe(false);
    const [n] = await db.select().from(s.phoneNumbers).where(eq(s.phoneNumbers.id, num!.id));
    expect(n).toMatchObject({ status: 'available', tenantId: null });
  });

  it('the Super Admin can reopen a closed workspace, which cancels the erase', async () => {
    const a = await register('reopen-del@example.com', 'Reopen Co');
    expect((await del(a.token, { password: PW, confirm: 'DELETE' })).status).toBe(200);
    const login = await request(app).post('/api/v1/auth/login').send({ email: SUPER_ADMIN.email, password: SUPER_ADMIN.password });
    const r = await request(app).patch(`/api/v1/admin/tenants/${a.tenantId}`).set(auth(login.body.accessToken)).send({ status: 'active', reason: 'Closed by mistake' });
    expect(r.status).toBe(200);
    expect(r.body).toMatchObject({ status: 'active', closedAt: null, purgeAfter: null });
  });
});

describe('S3 listKeys', () => {
  it('pages through ListObjectsV2 and strips the client prefix', async () => {
    const calls: string[] = [];
    const page = (keys: string[], next?: string) =>
      `<ListBucketResult>${keys.map((k) => `<Contents><Key>${k}</Key></Contents>`).join('')}<IsTruncated>${next ? 'true' : 'false'}</IsTruncated>${next ? `<NextContinuationToken>${next}</NextContinuationToken>` : ''}</ListBucketResult>`;
    const fetchImpl = (async (url: string) => {
      calls.push(url);
      const body = url.includes('continuation-token') ? page(['app/tenants/t1/b&amp;c.pdf']) : page(['app/tenants/t1/a.pdf'], 'tok+1');
      return new Response(body, { status: 200 });
    }) as any;
    const c = new S3Client({ endpoint: 'https://s3.example.com', region: 'us-east-1', bucket: 'my-bucket', prefix: 'app', accessKeyId: 'AK', secretAccessKey: 'SK', forcePathStyle: true }, { fetchImpl });
    expect(await c.listKeys('tenants/t1/')).toEqual(['tenants/t1/a.pdf', 'tenants/t1/b&c.pdf']);
    expect(calls[0]).toContain('https://s3.example.com/my-bucket?');
    expect(calls[0]).toContain('list-type=2');
    expect(calls[0]).toContain('prefix=app%2Ftenants%2Ft1%2F');
    expect(calls[1]).toContain('continuation-token=tok%2B1');
  });
});
