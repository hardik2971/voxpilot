import { and, eq, isNull, lt, ne, sql } from 'drizzle-orm';
import { db } from '../db/client';
import { phoneNumbers, recordings, tenants, transcripts } from '../db/schema';
import { logger } from '../lib/logger';
import { applyLedger, expireCredits } from '../services/credits';
import { purgeClosedWorkspaces } from '../services/account-deletion';
import { processLocalRenewals } from '../services/billing';
import { getSettings } from '../services/settings';
import { deleteObject } from '../services/storage';
import { reconcileStuckCalls } from './dialer';

/** Delete recordings/transcripts past their retention date (legal holds are respected). */
export async function applyRetention() {
  const expired = await db
    .select()
    .from(recordings)
    .where(and(isNull(recordings.deletedAt), eq(recordings.legalHold, false), lt(recordings.retentionUntil, new Date())));
  for (const r of expired) {
    try {
      await deleteObject(r.storageKey);
    } catch (err) {
      // Bucket unreachable: keep the row so the next maintenance run retries the delete.
      logger.warn({ err: (err as Error).message, recordingId: r.id }, 'retention: recording delete failed, will retry');
      continue;
    }
    await db.update(recordings).set({ deletedAt: new Date() }).where(eq(recordings.id, r.id));
  }
  const allTenants = await db.select({ id: tenants.id, policy: tenants.recordingPolicy }).from(tenants);
  for (const t of allTenants) {
    const days = Number((t.policy as any)?.transcriptRetentionDays ?? 365);
    await db.delete(transcripts).where(and(eq(transcripts.tenantId, t.id), lt(transcripts.createdAt, new Date(Date.now() - days * 86_400_000))));
  }
  if (expired.length) logger.info({ count: expired.length }, 'retention: recordings deleted');
}

/** Monthly phone number rental, charged in credits once per number per month (idempotent). */
export async function chargeNumberRentals() {
  const settings = await getSettings();
  const month = new Date().toISOString().slice(0, 7);
  // Closed workspaces are not charged while they wait to be erased.
  const assigned = await db
    .select({ n: phoneNumbers })
    .from(phoneNumbers)
    .innerJoin(tenants, eq(tenants.id, phoneNumbers.tenantId))
    .where(and(eq(phoneNumbers.status, 'assigned'), ne(tenants.status, 'closed')))
    .then((rows) => rows.map((r) => r.n));
  for (const n of assigned) {
    await applyLedger({
      tenantId: n.tenantId!,
      type: 'consume',
      amount: -settings.pricing.phoneNumberMonthlyCredits,
      description: `Phone number rental ${n.numberE164} (${month})`,
      idempotencyKey: `rental:${n.id}:${month}`,
      referenceType: 'phone_number',
      referenceId: n.id,
      allowNegative: true,
    }).catch((err) => logger.warn({ err: (err as Error).message }, 'rental charge failed'));
  }
}

export async function runMaintenance() {
  for (const [name, fn] of [
    ['retention', applyRetention],
    ['rentals', chargeNumberRentals],
    ['credit-expiry', expireCredits],
    ['renewals', processLocalRenewals],
    ['stuck-calls', reconcileStuckCalls],
    ['closed-workspaces', purgeClosedWorkspaces],
  ] as const) {
    try {
      await fn();
    } catch (err) {
      logger.error({ err, task: name }, 'maintenance task failed');
    }
  }
}
