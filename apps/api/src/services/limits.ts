import { and, eq, gt, isNull, ne, sql } from 'drizzle-orm';
import { db, type DbOrTx } from '../db/client';
import { agents, campaigns, contacts, invitations, phoneNumbers, plans, tenantMembers, tenants } from '../db/schema';
import { limitReached } from '../lib/errors';

export type LimitKey = 'agents' | 'campaigns' | 'contacts' | 'phoneNumbers' | 'teamMembers';

const LABEL: Record<LimitKey, string> = { agents: 'AI agents', campaigns: 'campaigns', contacts: 'contacts', phoneNumbers: 'phone numbers', teamMembers: 'team members' };

export async function getPlanForTenant(tenantId: string) {
  const [row] = await db.select({ plan: plans }).from(tenants).leftJoin(plans, eq(plans.id, tenants.planId)).where(eq(tenants.id, tenantId));
  return row?.plan ?? null;
}

export async function usageCount(tenantId: string, key: LimitKey): Promise<number> {
  const count = sql<number>`count(*)::int`;
  switch (key) {
    case 'agents':
      return (await db.select({ n: count }).from(agents).where(and(eq(agents.tenantId, tenantId), ne(agents.status, 'archived'))))[0]?.n ?? 0;
    case 'campaigns':
      return (await db.select({ n: count }).from(campaigns).where(and(eq(campaigns.tenantId, tenantId), ne(campaigns.status, 'cancelled'))))[0]?.n ?? 0;
    case 'contacts':
      return (await db.select({ n: count }).from(contacts).where(and(eq(contacts.tenantId, tenantId), isNull(contacts.archivedAt))))[0]?.n ?? 0;
    case 'phoneNumbers':
      return (await db.select({ n: count }).from(phoneNumbers).where(eq(phoneNumbers.tenantId, tenantId)))[0]?.n ?? 0;
    case 'teamMembers':
      return (await db.select({ n: count }).from(tenantMembers).where(and(eq(tenantMembers.tenantId, tenantId), eq(tenantMembers.status, 'active'))))[0]?.n ?? 0;
  }
}

/** Throws 403 plan_limit when adding `adding` items would exceed the plan (−1 = unlimited). */
export async function assertWithinLimit(tenantId: string, key: LimitKey, adding = 1) {
  const plan = await getPlanForTenant(tenantId);
  const limit = plan?.limits?.[key];
  if (limit === undefined || limit < 0) return;
  const used = await usageCount(tenantId, key);
  if (used + adding > limit) throw limitReached(`Your ${plan?.name ?? 'current'} plan allows ${limit} ${LABEL[key]}. Upgrade your plan to add more.`);
}

/** Active members and open (unaccepted, unrevoked, unexpired) invitations, optionally ignoring one invitee email. */
async function seatCounts(q: DbOrTx, tenantId: string, exceptEmail?: string) {
  const count = sql<number>`count(*)::int`;
  const active = (await q.select({ n: count }).from(tenantMembers).where(and(eq(tenantMembers.tenantId, tenantId), eq(tenantMembers.status, 'active'))))[0]?.n ?? 0;
  const pendingConds = [eq(invitations.tenantId, tenantId), isNull(invitations.acceptedAt), isNull(invitations.revokedAt), gt(invitations.expiresAt, new Date())];
  if (exceptEmail) pendingConds.push(ne(invitations.email, exceptEmail));
  const pending = (await q.select({ n: count }).from(invitations).where(and(...pendingConds)))[0]?.n ?? 0;
  return { active, pending };
}

export interface SeatSummary {
  /** Active members. */
  used: number;
  /** Seats reserved by open invitations. */
  pending: number;
  /** −1 = unlimited. */
  limit: number;
  /** Seats left for new invitations (null = unlimited); 0 when full or over. */
  available: number | null;
  /** More active members than the plan allows (e.g. after a downgrade). */
  overLimit: boolean;
  planName: string | null;
}

export async function seatSummary(tenantId: string, q: DbOrTx = db): Promise<SeatSummary> {
  const [row] = await q.select({ plan: plans }).from(tenants).leftJoin(plans, eq(plans.id, tenants.planId)).where(eq(tenants.id, tenantId));
  const plan = row?.plan ?? null;
  const limit = plan?.limits?.teamMembers ?? -1;
  const { active, pending } = await seatCounts(q, tenantId);
  const unlimited = limit < 0;
  return { used: active, pending, limit, available: unlimited ? null : Math.max(0, limit - active - pending), overLimit: !unlimited && active > limit, planName: plan?.name ?? null };
}

/**
 * Seat check for team members (−1 = unlimited). Seats taken = active members, plus open invitations when
 * `countPending` is set (inviting and reactivating), so a workspace cannot hand out more access than it has seats.
 * - `exceptEmail`: ignore open invitations to this email (re-inviting the same person is not a new seat).
 * - `joiningUserId`: the person joining; already being an active member needs no new seat.
 * Pass `tx` to check inside a transaction: the tenant row is locked so concurrent joins serialize.
 */
export async function assertSeatAvailable(tenantId: string, opts: { tx?: DbOrTx; countPending?: boolean; exceptEmail?: string; joiningUserId?: string } = {}) {
  const q = opts.tx ?? db;
  if (opts.tx) await q.select({ id: tenants.id }).from(tenants).where(eq(tenants.id, tenantId)).for('update');
  const [row] = await q.select({ plan: plans }).from(tenants).leftJoin(plans, eq(plans.id, tenants.planId)).where(eq(tenants.id, tenantId));
  const plan = row?.plan ?? null;
  const limit = plan?.limits?.teamMembers;
  if (limit === undefined || limit < 0) return;
  if (opts.joiningUserId) {
    const [already] = await q
      .select({ id: tenantMembers.id })
      .from(tenantMembers)
      .where(and(eq(tenantMembers.tenantId, tenantId), eq(tenantMembers.userId, opts.joiningUserId), eq(tenantMembers.status, 'active')));
    if (already) return;
  }
  const { active, pending } = await seatCounts(q, tenantId, opts.exceptEmail);
  const used = active + (opts.countPending ? pending : 0);
  if (used + 1 > limit) {
    const pendingNote = opts.countPending && pending > 0 ? ` (${pending} open invitation${pending === 1 ? '' : 's'} hold${pending === 1 ? 's' : ''} a seat; revoke unused ones to free seats)` : '';
    throw limitReached(`Your ${plan?.name ?? 'current'} plan allows ${limit} ${LABEL.teamMembers}${pendingNote}. Upgrade your plan to add more.`);
  }
}

export async function usageSummary(tenantId: string) {
  const plan = await getPlanForTenant(tenantId);
  const keys: LimitKey[] = ['agents', 'campaigns', 'contacts', 'phoneNumbers', 'teamMembers'];
  const out: Record<string, { used: number; limit: number }> = {};
  for (const k of keys) out[k] = { used: await usageCount(tenantId, k), limit: plan?.limits?.[k] ?? -1 };
  return { plan, usage: out };
}
