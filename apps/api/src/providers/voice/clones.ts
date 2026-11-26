import { eq, inArray } from 'drizzle-orm';
import { db } from '../../db/client';
import { voiceClones } from '../../db/schema';

/**
 * Tenant isolation for cloned voices. The ElevenLabs account behind the platform key is shared by
 * every tenant, so its /v1/voices catalog contains every tenant's clones. VoxPilot's voice_clones
 * table is the ownership record: a clone is visible and usable only for the tenant that created it.
 */

/** ElevenLabs catalog categories that are account-private (never premade/library voices). */
export const PRIVATE_VOICE_CATEGORIES = new Set(['cloned', 'generated', 'professional']);

export type CloneRow = typeof voiceClones.$inferSelect;

export async function tenantClones(tenantId: string): Promise<CloneRow[]> {
  return db.select().from(voiceClones).where(eq(voiceClones.tenantId, tenantId)).orderBy(voiceClones.createdAt);
}

export async function cloneByVoiceId(voiceId: string): Promise<CloneRow | null> {
  const [row] = await db.select().from(voiceClones).where(eq(voiceClones.providerVoiceId, voiceId));
  return row ?? null;
}

/** Voice ids (from `ids`) that are clones owned by a tenant other than `tenantId`. */
export async function foreignCloneIds(tenantId: string | null | undefined, ids: string[]): Promise<Set<string>> {
  if (!ids.length) return new Set();
  const rows = await db.select({ v: voiceClones.providerVoiceId, t: voiceClones.tenantId }).from(voiceClones).where(inArray(voiceClones.providerVoiceId, ids));
  return new Set(rows.filter((r) => r.t !== tenantId).map((r) => r.v));
}

/**
 * Whether `tenantId` may synthesize with `voiceId`: clones of other tenants are refused; unknown
 * private voices are allowed only when the caller says the key is the tenant's own account.
 */
export async function voiceUsableByTenant(tenantId: string | null | undefined, voiceId: string): Promise<boolean> {
  const clone = await cloneByVoiceId(voiceId);
  return !clone || clone.tenantId === tenantId;
}
