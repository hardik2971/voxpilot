import { beforeAll, describe, expect, it } from 'vitest';
import request from 'supertest';
import { and, eq } from 'drizzle-orm';
import type { Express } from 'express';
import { ROLE_PERMISSIONS, TENANT_ROLES, effectivePermissions, permissionCatalog, permissionInfo } from '@voxpilot/shared';
import { runMigrations } from '../src/db/migrate';
import { ensureBaseData } from '../src/db/seed/base';
import { db } from '../src/db/client';
import * as s from '../src/db/schema';
import { createApp } from '../src/app';
import { seedRolesDemo } from '../src/db/seed/feature-roles';

let app: Express;
const PW = 'Str0ngPassw0rd!';
const R = '/api/v1/tenants/current/roles';

interface Ctx {
  token: string;
  tenantId: string;
  userId: string;
  memberId?: string;
}

const auth = (c: Ctx | string) => ({ authorization: `Bearer ${typeof c === 'string' ? c : c.token}` });

async function register(email: string, company: string): Promise<Ctx> {
  const res = await request(app).post('/api/v1/auth/register').send({ name: 'Test Owner', email, password: PW, companyName: company, acceptTerms: true, country: 'US', timezone: 'UTC' });
  expect(res.status).toBe(201);
  return { token: res.body.accessToken, tenantId: res.body.tenant.id, userId: res.body.user.id };
}

async function memberIdOf(owner: Ctx, email: string) {
  const r = await request(app).get('/api/v1/tenants/current/members').set(auth(owner));
  return (r.body.members as { id: string; email: string }[]).find((m) => m.email === email)!.id;
}

/** Invites `email` into a role (built-in key or custom role id) and accepts it. */
async function join(inviter: Ctx, email: string, roleBody: Record<string, unknown>): Promise<Ctx & { session: any }> {
  const inv = await request(app).post('/api/v1/tenants/current/invitations').set(auth(inviter)).send({ email, ...roleBody });
  expect(inv.status, JSON.stringify(inv.body)).toBe(201);
  const token = String(inv.body.inviteUrl).split('/invite/')[1];
  const accept = await request(app).post('/api/v1/auth/invitations/accept').send({ token, name: 'Team Mate', password: PW });
  expect(accept.status).toBe(200);
  return { token: accept.body.accessToken, tenantId: inviter.tenantId, userId: accept.body.user.id, memberId: await memberIdOf(inviter, email), session: accept.body };
}

let A: Ctx;
let B: Ctx;

beforeAll(async () => {
  await runMigrations();
  await ensureBaseData();
  app = createApp();
  A = await register('roles-owner-a@example.com', 'Roles Alpha');
  B = await register('roles-owner-b@example.com', 'Roles Beta');
  const [scale] = await db.select().from(s.plans).where(eq(s.plans.slug, 'scale'));
  await db.update(s.tenants).set({ planId: scale!.id }).where(eq(s.tenants.id, A.tenantId));
  await db.update(s.tenants).set({ planId: scale!.id }).where(eq(s.tenants.id, B.tenantId));
  A.memberId = await memberIdOf(A, 'roles-owner-a@example.com');
});

describe('permission catalog & built-in roles', () => {
  it('keeps built-in roles as read-only system roles with unchanged permissions', async () => {
    const r = await request(app).get(R).set(auth(A));
    expect(r.status).toBe(200);
    expect(r.body.system.map((x: any) => x.key)).toEqual([...TENANT_ROLES]);
    for (const sys of r.body.system) {
      expect(sys.editable).toBe(false);
      expect(sys.permissions).toEqual(ROLE_PERMISSIONS[sys.key as keyof typeof ROLE_PERMISSIONS]);
    }
    expect(r.body.system.find((x: any) => x.key === 'owner').memberCount).toBe(1);
    expect(r.body.canManage).toBe(true);
    // roles.manage is owner-only among the built-ins; admin is otherwise unchanged.
    expect(ROLE_PERMISSIONS.owner).toContain('roles.manage');
    expect(ROLE_PERMISSIONS.admin).not.toContain('roles.manage');
    expect(ROLE_PERMISSIONS.admin).not.toContain('billing.manage');
    expect(r.body.ownerOnly.map((p: any) => p.key)).toContain('workspace.delete');
  });

  it('labels every catalog permission (including unknown future keys)', () => {
    const all = permissionCatalog().flatMap((g) => g.permissions);
    expect(all.length).toBeGreaterThan(30);
    for (const p of all) expect(p.label.length).toBeGreaterThan(3);
    expect(permissionInfo('appointments.manage')).toMatchObject({ group: 'Contacts & leads', label: 'Manage appointments' });
    expect(permissionInfo('zebra.feed').group).toBe('Zebra');
    expect(effectivePermissions(['contacts.view', 'calls.view'], ['agents.view', 'workspace.delete', 'bogus'], ['calls.view'])).toEqual(['agents.view', 'contacts.view']);
  });
});

describe('custom role CRUD', () => {
  it('creates from a template, edits, duplicates and validates', async () => {
    const fromTemplate = await request(app).post(R).set(auth(A)).send({ name: 'Junior Analyst', basedOn: 'analyst' });
    expect(fromTemplate.status).toBe(201);
    expect(fromTemplate.body.permissions).toEqual(ROLE_PERMISSIONS.analyst);
    expect(fromTemplate.body.basedOn).toBe('analyst');

    const explicit = await request(app).post(R).set(auth(A)).send({ name: 'Lead Desk', description: 'Leads only', permissions: ['leads.view', 'leads.manage', 'dashboard.view', 'leads.view'] });
    expect(explicit.status).toBe(201);
    expect(explicit.body.permissions).toEqual(['dashboard.view', 'leads.view', 'leads.manage']);

    expect((await request(app).post(R).set(auth(A)).send({ name: 'lead desk', permissions: [] })).status).toBe(409);
    expect((await request(app).post(R).set(auth(A)).send({ name: 'Admin', permissions: [] })).status).toBe(409);
    expect((await request(app).post(R).set(auth(A)).send({ name: 'Weird', permissions: ['not.a.permission'] })).status).toBe(400);
    const ownerOnly = await request(app).post(R).set(auth(A)).send({ name: 'Closer', permissions: ['workspace.delete'] });
    expect(ownerOnly.status).toBe(403);
    expect(ownerOnly.body.error.code).toBe('owner_only');

    const patched = await request(app).patch(`${R}/${explicit.body.id}`).set(auth(A)).send({ name: 'Lead Desk Pro', permissions: ['leads.view', 'contacts.view'] });
    expect(patched.status).toBe(200);
    expect(patched.body).toMatchObject({ name: 'Lead Desk Pro', permissions: ['contacts.view', 'leads.view'] });

    const dup = await request(app).post(`${R}/${explicit.body.id}/duplicate`).set(auth(A)).send({});
    expect(dup.status).toBe(201);
    expect(dup.body).toMatchObject({ name: 'Lead Desk Pro (copy)', permissions: ['contacts.view', 'leads.view'] });
    const dup2 = await request(app).post(`${R}/${explicit.body.id}/duplicate`).set(auth(A)).send({});
    expect(dup2.body.name).toBe('Lead Desk Pro (copy 2)');

    expect((await request(app).get(`${R}/${dup.body.id}`).set(auth(A))).body.name).toBe('Lead Desk Pro (copy)');
    expect((await request(app).delete(`${R}/${dup2.body.id}`).set(auth(A))).status).toBe(200);
    expect((await request(app).get(`${R}/${dup2.body.id}`).set(auth(A))).status).toBe(404);

    const audit = await db.select({ action: s.auditLogs.action }).from(s.auditLogs).where(eq(s.auditLogs.tenantId, A.tenantId));
    const actions = audit.map((a) => a.action);
    for (const a of ['roles.created', 'roles.updated', 'roles.duplicated', 'roles.deleted']) expect(actions).toContain(a);
  });
});

describe('enforcement, overrides and immediate effect', () => {
  it('enforces custom role permissions on real routes and applies changes immediately', async () => {
    const role = await request(app).post(R).set(auth(A)).send({ name: 'Agent Tinkerer', permissions: ['dashboard.view', 'agents.view', 'agents.manage', 'contacts.view'] });
    expect(role.status).toBe(201);
    const m = await join(A, 'tinkerer@example.com', { customRoleId: role.body.id });
    expect(m.session.tenant.role).toBe('custom');
    expect(m.session.tenant.roleName).toBe('Agent Tinkerer');
    expect(m.session.tenant.permissions).toEqual(['dashboard.view', 'agents.view', 'agents.manage', 'contacts.view']);

    expect((await request(app).post('/api/v1/agents').set(auth(m)).send({ name: 'Tinker agent' })).status).toBe(201);
    expect((await request(app).get('/api/v1/contacts').set(auth(m))).status).toBe(200);
    expect((await request(app).get('/api/v1/calls').set(auth(m))).status).toBe(403);
    expect((await request(app).get('/api/v1/tenants/current/members').set(auth(m))).status).toBe(403);

    // Role edit takes effect for the already-issued access token.
    expect((await request(app).patch(`${R}/${role.body.id}`).set(auth(A)).send({ permissions: ['dashboard.view', 'agents.view', 'contacts.view'] })).status).toBe(200);
    expect((await request(app).post('/api/v1/agents').set(auth(m)).send({ name: 'Nope' })).status).toBe(403);
    const mine = await request(app).get('/api/v1/tenants/current/my-permissions').set(auth(m));
    expect(mine.body).toMatchObject({ role: 'custom', roleName: 'Agent Tinkerer', permissions: ['dashboard.view', 'agents.view', 'contacts.view'] });

    // Overrides: grant calls.view, revoke contacts.view.
    const ov = await request(app).put(`/api/v1/tenants/current/members/${m.memberId}/permissions`).set(auth(A)).send({ grants: ['calls.view', 'agents.view'], revokes: ['contacts.view'] });
    expect(ov.status).toBe(200);
    expect(ov.body.inherited).toEqual(['dashboard.view', 'agents.view', 'contacts.view']);
    expect(ov.body.grants).toEqual(['calls.view']); // agents.view is already inherited
    expect(ov.body.revokes).toEqual(['contacts.view']);
    expect(ov.body.effective).toEqual(['dashboard.view', 'agents.view', 'calls.view']);
    expect((await request(app).get('/api/v1/calls').set(auth(m))).status).toBe(200);
    expect((await request(app).get('/api/v1/contacts').set(auth(m))).status).toBe(403);
    const me = await request(app).get('/api/v1/auth/me').set(auth(m));
    expect(me.body.tenant.permissions).toEqual(['dashboard.view', 'agents.view', 'calls.view']);

    // Overrides persist through a built-in role change.
    expect((await request(app).patch(`/api/v1/tenants/current/members/${m.memberId}`).set(auth(A)).send({ role: 'analyst' })).status).toBe(200);
    const view = await request(app).get(`/api/v1/tenants/current/members/${m.memberId}/permissions`).set(auth(A));
    expect(view.body.role).toBe('analyst');
    expect(view.body.effective).not.toContain('contacts.view');
    expect((await request(app).get('/api/v1/contacts').set(auth(m))).status).toBe(403);

    // Overrides never apply to owners.
    expect((await request(app).put(`/api/v1/tenants/current/members/${A.memberId}/permissions`).set(auth(A)).send({ grants: [], revokes: ['calls.view'] })).status).toBe(400);
    // Owner-only powers cannot be granted.
    expect((await request(app).put(`/api/v1/tenants/current/members/${m.memberId}/permissions`).set(auth(A)).send({ grants: ['ownership.transfer'] })).status).toBe(403);
    // PATCH is an alias of PUT (full replace) used by the web client.
    const viaPatch = await request(app).patch(`/api/v1/tenants/current/members/${m.memberId}/permissions`).set(auth(A)).send({ grants: ['calls.view'], revokes: ['contacts.view'] });
    expect(viaPatch.status).toBe(200);
    expect(viaPatch.body.revokes).toEqual(['contacts.view']);

    const actions = (await db.select({ action: s.auditLogs.action }).from(s.auditLogs).where(eq(s.auditLogs.tenantId, A.tenantId))).map((a) => a.action);
    expect(actions).toContain('members.permissions_updated');
  });

  it('accepts custom roles on invitations and lists them for the team page', async () => {
    const role = await request(app).post(R).set(auth(A)).send({ name: 'Invitee Role', permissions: ['dashboard.view'] });
    const inv = await request(app).post('/api/v1/tenants/current/invitations').set(auth(A)).send({ email: 'pending@example.com', customRoleId: role.body.id });
    expect(inv.status).toBe(201);
    expect(inv.body).toMatchObject({ role: 'custom', customRoleId: role.body.id });
    const token = String(inv.body.inviteUrl).split('/invite/')[1];
    const lookup = await request(app).get(`/api/v1/auth/invitations/${token}`);
    expect(lookup.body).toMatchObject({ role: 'custom', roleName: 'Invitee Role' });
    const list = await request(app).get('/api/v1/tenants/current/members').set(auth(A));
    expect(list.body.invitations.find((i: any) => i.email === 'pending@example.com')).toMatchObject({ customRoleName: 'Invitee Role' });
    expect((await request(app).post('/api/v1/tenants/current/invitations').set(auth(A)).send({ email: 'both@example.com', role: 'analyst', customRoleId: role.body.id })).status).toBe(400);
    expect((await request(app).post('/api/v1/tenants/current/invitations').set(auth(A)).send({ email: 'none@example.com' })).status).toBe(400);
  });
});

describe('safety rules', () => {
  it('blocks privilege escalation and self-lockout for delegated role managers', async () => {
    const mgrRole = await request(app).post(R).set(auth(A)).send({ name: 'Role Manager', permissions: ['roles.manage', 'members.view', 'members.manage', 'contacts.view', 'dashboard.view'] });
    expect(mgrRole.status).toBe(201);
    const mgr = await join(A, 'role-manager@example.com', { customRoleId: mgrRole.body.id });
    const target = await join(A, 'target@example.com', { role: 'readonly' });

    // Can create a role within its own permissions, not beyond.
    const cv = await request(app).post(R).set(auth(mgr)).send({ name: 'Contact Viewer', permissions: ['contacts.view'] });
    expect(cv.status).toBe(201);
    const esc = await request(app).post(R).set(auth(mgr)).send({ name: 'Sneaky', permissions: ['contacts.view', 'agents.manage'] });
    expect(esc.status).toBe(403);
    expect(esc.body.error.code).toBe('privilege_escalation');
    expect((await request(app).post(R).set(auth(mgr)).send({ name: 'Sneaky 2', basedOn: 'admin' })).status).toBe(403);
    // Cannot add a permission it lacks to an existing role (but may keep ones already there).
    const lead = await request(app).post(R).set(auth(A)).send({ name: 'Billing Helper', permissions: ['billing.view', 'contacts.view'] });
    expect((await request(app).patch(`${R}/${lead.body.id}`).set(auth(mgr)).send({ permissions: ['billing.view', 'contacts.view', 'billing.manage'] })).status).toBe(403);
    expect((await request(app).patch(`${R}/${lead.body.id}`).set(auth(mgr)).send({ permissions: ['billing.view'] })).status).toBe(200);
    // Cannot grant overrides it lacks; can grant ones it holds.
    expect((await request(app).put(`/api/v1/tenants/current/members/${target.memberId}/permissions`).set(auth(mgr)).send({ grants: ['billing.manage'] })).status).toBe(403);
    expect((await request(app).put(`/api/v1/tenants/current/members/${target.memberId}/permissions`).set(auth(mgr)).send({ grants: ['contacts.view'] })).status).toBe(200);
    // Cannot assign a more powerful role or invite into one.
    expect((await request(app).patch(`/api/v1/tenants/current/members/${target.memberId}`).set(auth(mgr)).send({ role: 'admin' })).status).toBe(403);
    expect((await request(app).patch(`/api/v1/tenants/current/members/${target.memberId}`).set(auth(mgr)).send({ role: 'owner' })).status).toBe(403);
    expect((await request(app).post('/api/v1/tenants/current/invitations').set(auth(mgr)).send({ email: 'x@example.com', role: 'campaign_manager' })).status).toBe(403);
    // ...nor delegate role management to itself beyond what it has, nor touch the owner.
    expect((await request(app).put(`/api/v1/tenants/current/members/${A.memberId}/permissions`).set(auth(mgr)).send({ revokes: ['contacts.view'] })).status).toBe(400);

    // Self-lockout: revoking own roles.manage, editing own role, or switching own role away from it.
    const lock1 = await request(app).put(`/api/v1/tenants/current/members/${mgr.memberId}/permissions`).set(auth(mgr)).send({ revokes: ['roles.manage'] });
    expect(lock1.status).toBe(400);
    expect(lock1.body.error.code).toBe('self_lockout');
    expect((await request(app).patch(`${R}/${mgrRole.body.id}`).set(auth(mgr)).send({ permissions: ['members.view', 'members.manage', 'contacts.view'] })).status).toBe(400);
    expect((await request(app).patch(`/api/v1/tenants/current/members/${mgr.memberId}`).set(auth(mgr)).send({ customRoleId: cv.body.id })).status).toBe(400);
    // Deleting own role with reassignment that drops roles.manage is a lockout too.
    expect((await request(app).delete(`${R}/${mgrRole.body.id}?reassignTo=${cv.body.id}`).set(auth(mgr))).status).toBe(400);
    // Still able to manage roles after all rejected attempts.
    expect((await request(app).get(R).set(auth(mgr))).body.canManage).toBe(true);

    // Built-in admins do not hold roles.manage.
    const admin = await join(A, 'plain-admin@example.com', { role: 'admin' });
    expect((await request(app).post(R).set(auth(admin)).send({ name: 'By admin', permissions: [] })).status).toBe(403);
    expect((await request(app).get(R).set(auth(admin))).status).toBe(200);
    // Owner can delegate roles.manage via an override.
    expect((await request(app).put(`/api/v1/tenants/current/members/${admin.memberId}/permissions`).set(auth(A)).send({ grants: ['roles.manage'] })).status).toBe(200);
    expect((await request(app).post(R).set(auth(admin)).send({ name: 'By admin', permissions: ['agents.view'] })).status).toBe(201);
  });

  it('keeps at least one owner', async () => {
    const demote = await request(app).patch(`/api/v1/tenants/current/members/${A.memberId}`).set(auth(A)).send({ role: 'admin' });
    expect(demote.status).toBe(400);
    const r = await request(app).get(R).set(auth(A));
    const custom = r.body.custom[0];
    expect((await request(app).patch(`/api/v1/tenants/current/members/${A.memberId}`).set(auth(A)).send({ customRoleId: custom.id })).status).toBe(400);
    expect((await request(app).post('/api/v1/tenants/current/invitations').set(auth(A)).send({ email: 'own@example.com', role: 'owner' })).status).toBe(400);
  });

  it('requires reassignment before deleting a role in use', async () => {
    const role = await request(app).post(R).set(auth(A)).send({ name: 'Temp Role', permissions: ['dashboard.view', 'contacts.view'] });
    const m = await join(A, 'temp-holder@example.com', { customRoleId: role.body.id });
    expect((await request(app).get(R).set(auth(A))).body.custom.find((c: any) => c.id === role.body.id).memberCount).toBe(1);
    const blocked = await request(app).delete(`${R}/${role.body.id}`).set(auth(A));
    expect(blocked.status).toBe(409);
    expect(blocked.body.error.code).toBe('role_in_use');
    expect((await request(app).delete(`${R}/${role.body.id}?reassignTo=${role.body.id}`).set(auth(A))).status).toBe(400);
    const ok = await request(app).delete(`${R}/${role.body.id}?reassignTo=readonly`).set(auth(A));
    expect(ok.status).toBe(200);
    expect(ok.body.reassignedMembers).toBe(1);
    const [row] = await db.select().from(s.tenantMembers).where(eq(s.tenantMembers.id, m.memberId!));
    expect(row).toMatchObject({ role: 'readonly', customRoleId: null });
    // Immediate effect: readonly has no contacts.view.
    expect((await request(app).get('/api/v1/contacts').set(auth(m))).status).toBe(403);
  });
});

describe('tenant isolation & API keys', () => {
  it('never exposes or accepts another workspace’s roles', async () => {
    const roleA = await request(app).post(R).set(auth(A)).send({ name: 'Alpha Only', permissions: ['dashboard.view'] });
    expect(roleA.status).toBe(201);
    expect((await request(app).get(R).set(auth(B))).body.custom).toEqual([]);
    expect((await request(app).get(`${R}/${roleA.body.id}`).set(auth(B))).status).toBe(404);
    expect((await request(app).patch(`${R}/${roleA.body.id}`).set(auth(B)).send({ name: 'Hijack' })).status).toBe(404);
    expect((await request(app).delete(`${R}/${roleA.body.id}`).set(auth(B))).status).toBe(404);
    expect((await request(app).post('/api/v1/tenants/current/invitations').set(auth(B)).send({ email: 'cross@example.com', customRoleId: roleA.body.id })).status).toBe(404);
    const bMember = await join(B, 'beta-member@example.com', { role: 'analyst' });
    expect((await request(app).patch(`/api/v1/tenants/current/members/${bMember.memberId}`).set(auth(B)).send({ customRoleId: roleA.body.id })).status).toBe(404);
    // B cannot read A's members' overrides either.
    const aMember = await memberIdOf(A, 'tinkerer@example.com');
    expect((await request(app).get(`/api/v1/tenants/current/members/${aMember}/permissions`).set(auth(B))).status).toBe(404);
    // Same role name is fine in another workspace.
    expect((await request(app).post(R).set(auth(B)).send({ name: 'Alpha Only', permissions: [] })).status).toBe(201);
    const [stillA] = await db.select().from(s.tenantRoles).where(and(eq(s.tenantRoles.id, roleA.body.id), eq(s.tenantRoles.tenantId, A.tenantId)));
    expect(stillA?.name).toBe('Alpha Only');
  });

  it('leaves API key scopes untouched and keeps keys out of role management', async () => {
    const k = await request(app).post('/api/v1/api-keys').set(auth(A)).send({ name: 'roles-test', scopes: ['contacts:read'], expiresInDays: 30 });
    expect(k.status).toBe(201);
    expect((await request(app).get('/api/v1/contacts').set(auth(k.body.key))).status).toBe(200);
    expect((await request(app).get(R).set(auth(k.body.key))).status).toBe(403);
    expect((await request(app).post(R).set(auth(k.body.key)).send({ name: 'Key role', permissions: [] })).status).toBe(403);
  });
});

describe('demo seeder', () => {
  it('creates the Appointment Setter role, a custom-role invitation and a member override', async () => {
    const lena = await join(B, 'seed-lena@example.com', { role: 'analyst' });
    const [owner] = await db.select().from(s.users).where(eq(s.users.id, B.userId));
    const [lenaUser] = await db.select().from(s.users).where(eq(s.users.id, lena.userId));
    await seedRolesDemo({ tenantId: B.tenantId, owner: owner!, team: [owner!, owner!, lenaUser!], ago: (d: number) => new Date(Date.now() - d * 86_400_000) } as any);
    const roles = await request(app).get(R).set(auth(B));
    const setter = roles.body.custom.find((r: any) => r.name === 'Appointment Setter');
    expect(setter.permissions).toContain('leads.manage');
    const view = await request(app).get(`/api/v1/tenants/current/members/${lena.memberId}/permissions`).set(auth(B));
    expect(view.body).toMatchObject({ grants: ['calls.recordings'], revokes: ['messaging.view'] });
    expect(view.body.effective).toContain('calls.recordings');
    const team = await request(app).get('/api/v1/tenants/current/members').set(auth(B));
    expect(team.body.invitations.some((i: any) => i.customRoleName === 'Appointment Setter')).toBe(true);
  });
});
