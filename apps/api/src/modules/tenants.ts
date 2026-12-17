import { Router } from 'express';
import { and, desc, eq, gt, inArray, isNull, lte, or, sql } from 'drizzle-orm';
import { complianceSettingsSchema, effectivePermissions, inviteMemberSchema, recordingPolicySchema, updateMemberSchema, updateTenantSchema } from '@voxpilot/shared';
import { config } from '../config';
import { db } from '../db/client';
import { agents, announcements, auditLogs, calls, campaigns, contacts, invitations, knowledgeSources, notifications, phoneNumbers, tenantMembers, tenantRoles, tenants, users } from '../db/schema';
import { badRequest, conflict, forbidden, notFound } from '../lib/errors';
import { randomToken, sha256 } from '../lib/crypto';
import { addDays } from '../lib/time';
import { requirePermission, requireTenant, tid } from '../middleware/auth';
import { paged, pagination, parse, parsePatch } from '../middleware/http';
import { audit } from '../services/audit';
import { getBalance } from '../services/credits';
import { sendEmail } from '../services/email';
import { assertSeatAvailable, seatSummary, usageSummary } from '../services/limits';
import { complianceGaps } from '../engine/dialer';
import { resolveCredential } from '../providers/credentials';
import { assertNoEscalation, assertNoSelfLockout, resolveRoleTarget, rolesRouter } from './roles';
import { loadMemberAccessById } from '../services/permissions';

export const tenantsRouter = Router();
tenantsRouter.use(requireTenant);
// Custom roles + per-member overrides (/tenants/current/roles*, /tenants/current/members/:id/permissions).
tenantsRouter.use(rolesRouter);

tenantsRouter.get('/tenants/current', async (req, res) => {
  const [t] = await db.select().from(tenants).where(eq(tenants.id, tid(req)));
  if (!t) throw notFound('Workspace');
  const { plan, usage } = await usageSummary(t.id);
  res.json({
    ...t,
    compliance: complianceSettingsSchema.parse(t.compliance ?? {}),
    recordingPolicy: recordingPolicySchema.parse(t.recordingPolicy ?? {}),
    complianceGaps: complianceGaps(t),
    plan,
    usage,
    credits: await getBalance(t.id),
    role: req.auth!.role,
    roleName: req.auth!.roleName ?? req.auth!.role,
    customRoleId: req.auth!.customRoleId ?? null,
    permissions: [...req.auth!.permissions],
    supportSession: !!req.auth!.supportGrantId,
  });
});

tenantsRouter.patch('/tenants/current', requirePermission('tenant.manage'), async (req, res) => {
  const input = parsePatch(updateTenantSchema, req.body);
  const [t] = await db.select().from(tenants).where(eq(tenants.id, tid(req)));
  if (!t) throw notFound('Workspace');
  if ((input.compliance || input.recordingPolicy) && !req.auth!.permissions.has('compliance.manage')) throw forbidden('Compliance settings require the compliance permission');
  const compliance = input.compliance ? complianceSettingsSchema.parse({ ...(t.compliance as object), ...input.compliance }) : undefined;
  if (compliance && input.compliance?.acknowledgedTerms && !(t.compliance as any)?.acknowledgedTerms) compliance.acknowledgedAt = new Date().toISOString();
  const recordingPolicy = input.recordingPolicy ? recordingPolicySchema.parse({ ...(t.recordingPolicy as object), ...input.recordingPolicy }) : undefined;
  const [updated] = await db
    .update(tenants)
    .set({
      ...(input.name ? { name: input.name } : {}),
      ...(input.timezone ? { timezone: input.timezone } : {}),
      ...(input.country ? { country: input.country } : {}),
      ...(input.locale ? { locale: input.locale } : {}),
      ...(input.industry !== undefined ? { industry: input.industry } : {}),
      ...(input.website !== undefined ? { website: input.website } : {}),
      ...(input.lowCreditThreshold !== undefined ? { lowCreditThreshold: input.lowCreditThreshold } : {}),
      ...(compliance ? { compliance } : {}),
      ...(recordingPolicy ? { recordingPolicy } : {}),
      updatedAt: new Date(),
    })
    .where(eq(tenants.id, t.id))
    .returning();
  await audit(req, compliance ? 'tenant.compliance_updated' : 'tenant.updated', { type: 'tenant', id: t.id }, { fields: Object.keys(input) });
  res.json(updated);
});

/** Onboarding checklist computed from real workspace state. */
tenantsRouter.get('/tenants/current/onboarding', async (req, res) => {
  const id = tid(req);
  const [t] = await db.select().from(tenants).where(eq(tenants.id, id));
  const count = async (q: Promise<{ n: number }[]>) => (await q)[0]?.n ?? 0;
  const n = sql<number>`count(*)::int`;
  const [agentsN, publishedN, kbN, contactsN, campaignsN, numbersN, callsN] = await Promise.all([
    count(db.select({ n }).from(agents).where(eq(agents.tenantId, id))),
    count(db.select({ n }).from(agents).where(and(eq(agents.tenantId, id), eq(agents.status, 'published')))),
    count(db.select({ n }).from(knowledgeSources).where(and(eq(knowledgeSources.tenantId, id), eq(knowledgeSources.status, 'ready')))),
    count(db.select({ n }).from(contacts).where(eq(contacts.tenantId, id))),
    count(db.select({ n }).from(campaigns).where(eq(campaigns.tenantId, id))),
    count(db.select({ n }).from(phoneNumbers).where(eq(phoneNumbers.tenantId, id))),
    count(db.select({ n }).from(calls).where(eq(calls.tenantId, id))),
  ]);
  const telephony = await resolveCredential('twilio', id);
  const steps = [
    { key: 'compliance', title: 'Complete compliance setup', description: 'Consent, calling hours, AI disclosure and countries.', done: complianceGaps(t!).filter((g) => !g.startsWith('Workspace')).length === 0, link: '/app/settings?tab=compliance' },
    { key: 'agent', title: 'Create your first AI agent', description: 'Prompt, voice, language and behavior.', done: agentsN > 0, link: '/app/agents/new' },
    { key: 'knowledge', title: 'Add knowledge', description: 'Upload documents or URLs your agent can answer from.', done: kbN > 0, link: '/app/knowledge' },
    { key: 'publish', title: 'Publish an agent', description: 'Freeze a version that campaigns can use.', done: publishedN > 0, link: '/app/agents' },
    { key: 'number', title: 'Get a phone number', description: telephony ? 'Buy or assign a caller ID.' : 'Simulator mode works without one.', done: numbersN > 0, link: '/app/numbers' },
    { key: 'contacts', title: 'Import contacts', description: 'CSV import with consent and DNC checks.', done: contactsN > 0, link: '/app/contacts/import' },
    { key: 'campaign', title: 'Launch a campaign', description: 'Schedule, concurrency and retry policy.', done: campaignsN > 0, link: '/app/campaigns/new' },
    { key: 'call', title: 'Review your first call', description: 'Transcript, summary and lead score.', done: callsN > 0, link: '/app/calls' },
  ];
  res.json({ steps, completed: steps.filter((s) => s.done).length, total: steps.length });
});

// ---- Members & invitations
tenantsRouter.get('/tenants/current/members', requirePermission('members.view'), async (req, res) => {
  const members = await db
    .select({
      id: tenantMembers.id,
      userId: users.id,
      name: users.name,
      email: users.email,
      role: tenantMembers.role,
      customRoleId: tenantMembers.customRoleId,
      customRoleName: tenantRoles.name,
      permissionGrants: tenantMembers.permissionGrants,
      permissionRevokes: tenantMembers.permissionRevokes,
      status: tenantMembers.status,
      joinedAt: tenantMembers.createdAt,
      lastLoginAt: users.lastLoginAt,
    })
    .from(tenantMembers)
    .innerJoin(users, eq(users.id, tenantMembers.userId))
    .leftJoin(tenantRoles, and(eq(tenantRoles.id, tenantMembers.customRoleId), eq(tenantRoles.tenantId, tenantMembers.tenantId)))
    .where(eq(tenantMembers.tenantId, tid(req)))
    .orderBy(tenantMembers.createdAt);
  const pending = await db
    .select({ id: invitations.id, email: invitations.email, role: invitations.role, customRoleId: invitations.customRoleId, customRoleName: tenantRoles.name, expiresAt: invitations.expiresAt, createdAt: invitations.createdAt })
    .from(invitations)
    .leftJoin(tenantRoles, and(eq(tenantRoles.id, invitations.customRoleId), eq(tenantRoles.tenantId, invitations.tenantId)))
    .where(and(eq(invitations.tenantId, tid(req)), isNull(invitations.acceptedAt), isNull(invitations.revokedAt), gt(invitations.expiresAt, new Date())));
  res.json({ members, invitations: pending, seats: await seatSummary(tid(req)) });
});

tenantsRouter.post('/tenants/current/invitations', requirePermission('members.manage'), async (req, res) => {
  const input = parse(inviteMemberSchema, req.body);
  await assertSeatAvailable(tid(req), { countPending: true, exceptEmail: input.email });
  const [existing] = await db
    .select({ id: tenantMembers.id })
    .from(tenantMembers)
    .innerJoin(users, eq(users.id, tenantMembers.userId))
    .where(and(eq(tenantMembers.tenantId, tid(req)), eq(users.email, input.email), eq(tenantMembers.status, 'active')));
  if (existing) throw conflict('That person is already a member of this workspace');
  // Built-in role or a custom role of this workspace; no inviting into permissions the inviter lacks.
  const target = await resolveRoleTarget(tid(req), input);
  if (target.role === 'owner') throw badRequest('Invite as owner is not allowed');
  assertNoEscalation(req, [], target.permissions);
  const token = randomToken(32);
  const [inv] = await db
    .insert(invitations)
    .values({ tenantId: tid(req), email: input.email, role: target.role, customRoleId: target.customRoleId, tokenHash: sha256(token), invitedBy: req.auth!.userId, expiresAt: addDays(new Date(), 7) })
    .returning();
  const [t] = await db.select({ name: tenants.name }).from(tenants).where(eq(tenants.id, tid(req)));
  const url = `${config.APP_URL}/invite/${token}`;
  const roleLabel = target.name.replace(/[<>&"]/g, '');
  await sendEmail(input.email, `You're invited to ${t?.name} on VoxPilot`, `Join ${t?.name} on VoxPilot`, `${req.auth!.name} invited you to join as <b>${roleLabel}</b>. This invitation expires in 7 days.`, { label: 'Accept invitation', url });
  await audit(req, 'members.invited', { type: 'invitation', id: inv!.id }, { email: input.email, role: target.role, customRoleId: target.customRoleId, roleName: target.name });
  // The link is returned so admins can share it directly when SMTP is not configured.
  res.status(201).json({ ...inv, tokenHash: undefined, inviteUrl: url });
});

tenantsRouter.delete('/tenants/current/invitations/:id', requirePermission('members.manage'), async (req, res) => {
  await db.update(invitations).set({ revokedAt: new Date() }).where(and(eq(invitations.id, String(req.params.id)), eq(invitations.tenantId, tid(req))));
  await audit(req, 'members.invitation_revoked', { type: 'invitation', id: String(req.params.id) });
  res.json({ ok: true });
});

async function ownersLeft(tenantId: string, excludingMemberId: string) {
  const [r] = await db
    .select({ n: sql<number>`count(*)::int` })
    .from(tenantMembers)
    .where(and(eq(tenantMembers.tenantId, tenantId), eq(tenantMembers.role, 'owner'), eq(tenantMembers.status, 'active'), sql`${tenantMembers.id} <> ${excludingMemberId}`));
  return r?.n ?? 0;
}

tenantsRouter.patch('/tenants/current/members/:memberId', requirePermission('members.manage'), async (req, res) => {
  const input = parse(updateMemberSchema, req.body);
  const [m] = await db.select().from(tenantMembers).where(and(eq(tenantMembers.id, String(req.params.memberId)), eq(tenantMembers.tenantId, tid(req))));
  if (!m) throw notFound('Member');
  // Role change target: built-in role or a custom role of this workspace (custom roles feature).
  const target = input.role || input.customRoleId ? await resolveRoleTarget(tid(req), input) : null;
  if ((target?.role === 'owner' || m.role === 'owner') && req.auth!.role !== 'owner') throw forbidden('Only owners can change owner roles');
  if (m.role === 'owner' && ((target && target.role !== 'owner') || input.status === 'deactivated') && (await ownersLeft(tid(req), m.id)) === 0) throw badRequest('A workspace must keep at least one active owner');
  if (m.userId === req.auth!.userId && input.status === 'deactivated') throw badRequest('You cannot deactivate yourself');
  if (target) {
    const before = await loadMemberAccessById(tid(req), m.id);
    const after = target.role === 'owner' ? target.permissions : effectivePermissions(target.permissions, before?.grants ?? [], before?.revokes ?? []);
    assertNoEscalation(req, before?.permissions ?? [], after);
    assertNoSelfLockout(req, m.id, after);
  }
  const reactivating = input.status === 'active' && m.status !== 'active';
  const updated = await db.transaction(async (tx) => {
    // Reactivating takes a seat back: same rule as inviting (open invitations hold seats), checked under the tenant lock.
    if (reactivating) await assertSeatAvailable(tid(req), { tx, countPending: true, joiningUserId: m.userId });
    const [row] = await tx
      .update(tenantMembers)
      .set({ ...(target ? { role: target.role, customRoleId: target.customRoleId } : {}), ...(input.status ? { status: input.status } : {}), updatedAt: new Date() })
      .where(eq(tenantMembers.id, m.id))
      .returning();
    return row;
  });
  await audit(req, 'members.updated', { type: 'member', id: m.id }, { from: { role: m.role, customRoleId: m.customRoleId, status: m.status }, to: { ...input, ...(target ? { role: target.role, roleName: target.name } : {}) } });
  res.json(updated);
});

tenantsRouter.delete('/tenants/current/members/:memberId', requirePermission('members.manage'), async (req, res) => {
  const [m] = await db.select().from(tenantMembers).where(and(eq(tenantMembers.id, String(req.params.memberId)), eq(tenantMembers.tenantId, tid(req))));
  if (!m) throw notFound('Member');
  if (m.role === 'owner' && (await ownersLeft(tid(req), m.id)) === 0) throw badRequest('A workspace must keep at least one active owner');
  if (m.userId === req.auth!.userId) throw badRequest('You cannot remove yourself');
  // Deactivate instead of delete so historical audit/billing records stay intact.
  await db.update(tenantMembers).set({ status: 'deactivated', updatedAt: new Date() }).where(eq(tenantMembers.id, m.id));
  await audit(req, 'members.removed', { type: 'member', id: m.id });
  res.json({ ok: true });
});

// ---- Notifications & announcements
tenantsRouter.get('/notifications', async (req, res) => {
  const now = new Date();
  const items = await db
    .select()
    .from(notifications)
    .where(and(eq(notifications.tenantId, tid(req)), or(isNull(notifications.userId), eq(notifications.userId, req.auth!.userId ?? '00000000-0000-0000-0000-000000000000'))))
    .orderBy(desc(notifications.createdAt))
    .limit(40);
  const anns = await db
    .select()
    .from(announcements)
    .where(and(or(isNull(announcements.startsAt), lte(announcements.startsAt, now)), or(isNull(announcements.endsAt), gt(announcements.endsAt, now))))
    .orderBy(desc(announcements.createdAt))
    .limit(5);
  const visible = anns.filter((a) => a.audience === 'all' || (a.audience === 'owners' && req.auth!.role === 'owner'));
  res.json({ items, announcements: visible, unread: items.filter((i) => !i.readAt).length });
});

tenantsRouter.post('/notifications/read', async (req, res) => {
  const ids = Array.isArray((req.body as any)?.ids) ? ((req.body as any).ids as string[]).slice(0, 100) : null;
  await db
    .update(notifications)
    .set({ readAt: new Date() })
    .where(and(eq(notifications.tenantId, tid(req)), isNull(notifications.readAt), ...(ids?.length ? [inArray(notifications.id, ids)] : [])));
  res.json({ ok: true });
});

// ---- Tenant audit trail
tenantsRouter.get('/audit-logs', requirePermission('audit.view'), async (req, res) => {
  const { page, pageSize, offset } = pagination(req.query);
  const where = eq(auditLogs.tenantId, tid(req));
  const [total] = await db.select({ n: sql<number>`count(*)::int` }).from(auditLogs).where(where);
  const items = await db.select().from(auditLogs).where(where).orderBy(desc(auditLogs.createdAt)).limit(pageSize).offset(offset);
  res.json(paged(items, total?.n ?? 0, page, pageSize));
});
