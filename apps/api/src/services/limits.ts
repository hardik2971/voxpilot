import { and, eq, isNull, ne, sql } from 'drizzle-orm';
import { db } from '../db/client';
import { agents, campaigns, contacts, phoneNumbers, plans, tenantMembers, tenants } from '../db/schema';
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

export async function usageSummary(tenantId: string) {
  const plan = await getPlanForTenant(tenantId);
  const keys: LimitKey[] = ['agents', 'campaigns', 'contacts', 'phoneNumbers', 'teamMembers'];
  const out: Record<string, { used: number; limit: number }> = {};
  for (const k of keys) out[k] = { used: await usageCount(tenantId, k), limit: plan?.limits?.[k] ?? -1 };
  return { plan, usage: out };
}
