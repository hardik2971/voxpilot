import { and, asc, eq, inArray, isNotNull, lte, ne, sql } from 'drizzle-orm';
import { CLOSED_WORKSPACE_RETENTION_DAYS } from '@voxpilot/shared';
import { db } from '../db/client';
import { auditLogs, jobs, phoneNumbers, storedObjects, subscriptions, tenantMembers, tenants, users } from '../db/schema';
import { AppError, forbidden, notFound } from '../lib/errors';
import { logger } from '../lib/logger';
import { audit, type AuditActor } from './audit';
import { cancelSubscription } from './billing';
import { sendEmail } from './email';
import { notify } from './notifications';
import { deleteTenantObjects, invalidateTenantStorage } from './storage';

/**
 * Self-service account deletion (Google Play "delete account" requirement).
 *  - The person's own account is removed at once: sign-ins, sessions and memberships go with it, and the
 *    records they created keep no link to them (foreign keys are SET NULL).
 *  - A workspace where they are the only active member is closed at once and erased by the maintenance
 *    job after CLOSED_WORKSPACE_RETENTION_DAYS (the Super Admin can reopen it before then).
 *  - A workspace with other members stays as it is; the person just leaves it. If they are its only
 *    owner, deletion is refused until another member is made an owner.
 */

export interface WorkspaceRef {
  tenantId: string;
  name: string;
}
export interface DeletionPlan {
  /** Workspaces that block deletion: the person is the only owner and other members remain. */
  blocked: (WorkspaceRef & { otherMembers: number })[];
  /** Workspaces where the person is the only member: closed now, erased after the retention period. */
  close: WorkspaceRef[];
  /** Workspaces with other members that the person simply leaves. */
  leave: (WorkspaceRef & { role: string })[];
  retentionDays: number;
}

export async function planAccountDeletion(userId: string): Promise<DeletionPlan> {
  const mine = await db
    .select({ tenantId: tenants.id, name: tenants.name, role: tenantMembers.role })
    .from(tenantMembers)
    .innerJoin(tenants, eq(tenants.id, tenantMembers.tenantId))
    .where(and(eq(tenantMembers.userId, userId), eq(tenantMembers.status, 'active')))
    .orderBy(asc(tenantMembers.createdAt));
  const plan: DeletionPlan = { blocked: [], close: [], leave: [], retentionDays: CLOSED_WORKSPACE_RETENTION_DAYS };
  if (!mine.length) return plan;
  const others = await db
    .select({ tenantId: tenantMembers.tenantId, members: sql<number>`count(*)::int`, owners: sql<number>`count(*) filter (where ${tenantMembers.role} = 'owner')::int` })
    .from(tenantMembers)
    .where(and(inArray(tenantMembers.tenantId, mine.map((m) => m.tenantId)), ne(tenantMembers.userId, userId), eq(tenantMembers.status, 'active')))
    .groupBy(tenantMembers.tenantId);
  for (const m of mine) {
    const o = others.find((x) => x.tenantId === m.tenantId);
    const ref = { tenantId: m.tenantId, name: m.name };
    if (!o || o.members === 0) plan.close.push(ref);
    else if (m.role === 'owner' && o.owners === 0) plan.blocked.push({ ...ref, otherMembers: o.members });
    else plan.leave.push({ ...ref, role: m.role });
  }
  return plan;
}

/** Deletes the user's account after the caller has checked their password. Returns the plan that was carried out. */
export async function deleteAccount(userId: string, actor: Pick<AuditActor, 'ip'> = {}): Promise<DeletionPlan & { purgeAfter: Date }> {
  const [user] = await db.select().from(users).where(eq(users.id, userId));
  if (!user) throw notFound('Account');
  if (user.platformRole) throw forbidden('Platform administrator accounts cannot be deleted here. Remove the role on the server first.');
  const plan = await planAccountDeletion(userId);
  if (plan.blocked.length) {
    throw new AppError(
      409,
      'ownership_required',
      `Make another member an owner of ${plan.blocked.map((b) => `"${b.name}"`).join(', ')} first (Team → change role), or remove the other members.`,
      { workspaces: plan.blocked },
    );
  }
  const now = new Date();
  const purgeAfter = new Date(now.getTime() + CLOSED_WORKSPACE_RETENTION_DAYS * 86_400_000);

  // Cancel paid plans first (outside the transaction: it may call the payment provider).
  for (const w of plan.close) {
    const [sub] = await db.select({ id: subscriptions.id }).from(subscriptions).where(and(eq(subscriptions.tenantId, w.tenantId), inArray(subscriptions.status, ['active', 'trialing', 'past_due']))).limit(1);
    if (sub) await cancelSubscription(w.tenantId).catch((err) => logger.warn({ err: (err as Error).message, tenantId: w.tenantId }, 'account deletion: subscription cancel failed'));
  }

  await db.transaction(async (tx) => {
    for (const w of plan.close) {
      await tx.update(tenants).set({ status: 'closed', closedAt: now, purgeAfter, updatedAt: now }).where(eq(tenants.id, w.tenantId));
      await audit({ userId, ip: actor.ip }, 'tenant.closed_by_account_deletion', { type: 'tenant', id: w.tenantId, tenantId: w.tenantId }, { purgeAfter: purgeAfter.toISOString() }, tx);
    }
    for (const w of plan.leave) {
      await audit({ userId, ip: actor.ip }, 'tenant.member_deleted_account', { type: 'user', id: userId, tenantId: w.tenantId }, {}, tx);
      await notify({ tenantId: w.tenantId, type: 'team.member_left', title: `${user.name} deleted their account`, body: 'They no longer have access to this workspace. Records they created are kept.', link: '/app/team', level: 'info' }, tx);
    }
    // Cascades: sessions, email tokens, memberships, personal notifications, support grants.
    await tx.delete(users).where(eq(users.id, userId));
    await audit({ userId, ip: actor.ip }, 'auth.account_deleted', { type: 'user', id: userId, tenantId: null }, { closedWorkspaces: plan.close.length, leftWorkspaces: plan.leave.length }, tx);
  });
  for (const w of plan.close) invalidateTenantStorage(w.tenantId);

  const closed = plan.close.length
    ? `<p>Your workspace${plan.close.length > 1 ? 's' : ''} ${plan.close.map((w) => `<b>${escapeHtml(w.name)}</b>`).join(', ')} ${plan.close.length > 1 ? 'were' : 'was'} closed and will be erased with all ${plan.close.length > 1 ? 'their' : 'its'} data on ${purgeAfter.toUTCString().slice(0, 16)}. Contact support before then if this was a mistake.</p>`
    : '';
  await sendEmail(user.email, 'Your VoxPilot account was deleted', 'Your account was deleted', `<p>Hi ${escapeHtml(user.name)}, your VoxPilot account and sign-in details were deleted as you asked.</p>${closed}`).catch((err) =>
    logger.warn({ err: (err as Error).message }, 'account deletion: confirmation email failed'),
  );
  return { ...plan, purgeAfter };
}

/**
 * Erases one workspace and everything in it: files on every storage backend, then the database rows.
 * Phone numbers go back to the platform pool (the Super Admin can release or reassign them).
 */
export async function purgeWorkspace(tenantId: string): Promise<{ files: number; numbers: number }> {
  const [t] = await db.select().from(tenants).where(eq(tenants.id, tenantId));
  if (!t) return { files: 0, numbers: 0 };
  if (t.status !== 'closed') throw new Error('Only closed workspaces can be erased');
  const files = await deleteTenantObjects(tenantId);
  const numbers = await db.transaction(async (tx) => {
    const freed = await tx
      .update(phoneNumbers)
      .set({ status: 'available', tenantId: null, inboundAgentId: null, sipTrunkId: null, businessHours: null, afterHoursMessage: null, assignedAt: null, regulatoryBundleSid: null, updatedAt: new Date() })
      .where(eq(phoneNumbers.tenantId, tenantId))
      .returning({ id: phoneNumbers.id, numberE164: phoneNumbers.numberE164 });
    // Tables without a foreign key to tenants, then members (custom roles RESTRICT them), then the workspace:
    // every other table cascades from tenants.
    await tx.delete(jobs).where(eq(jobs.tenantId, tenantId));
    await tx.delete(storedObjects).where(eq(storedObjects.tenantId, tenantId));
    await tx.delete(auditLogs).where(eq(auditLogs.tenantId, tenantId));
    await tx.delete(tenantMembers).where(eq(tenantMembers.tenantId, tenantId));
    await tx.delete(tenants).where(eq(tenants.id, tenantId));
    await audit({ userId: null }, 'tenant.purged', { type: 'tenant', id: tenantId, tenantId: null }, { name: t.name, closedAt: t.closedAt?.toISOString() ?? null, files, numbersReturnedToPool: freed.map((n) => n.numberE164) }, tx);
    return freed.length;
  });
  return { files, numbers };
}

/** Maintenance task: erase closed workspaces whose retention period has ended. */
export async function purgeClosedWorkspaces(now = new Date()) {
  const due = await db
    .select({ id: tenants.id, name: tenants.name })
    .from(tenants)
    .where(and(eq(tenants.status, 'closed'), isNotNull(tenants.purgeAfter), lte(tenants.purgeAfter, now)));
  for (const t of due) {
    try {
      const r = await purgeWorkspace(t.id);
      logger.info({ tenantId: t.id, ...r }, 'closed workspace erased');
    } catch (err) {
      logger.error({ err, tenantId: t.id }, 'closed workspace erase failed; will retry');
    }
  }
  return due.length;
}

function escapeHtml(s: string) {
  return s.replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[c]!);
}
