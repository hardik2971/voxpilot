import { and, eq, isNotNull, lt, sql } from 'drizzle-orm';
import type { CreditLedgerType } from '@voxpilot/shared';
import { db, type DbOrTx, type Tx } from '../db/client';
import { creditAccounts, creditLedger, tenants } from '../db/schema';
import { paymentRequired } from '../lib/errors';
import { emitEvent } from './events';
import { notify } from './notifications';

/**
 * Append-only credit ledger.
 *  - `credit_accounts` caches the balance; it is only changed in the same transaction that
 *    appends a ledger row, under a row lock.
 *  - Every movement carries an idempotency key; replaying the same operation is a no-op.
 *  - amount = effect on spendable ("available") credits; reservedDelta = effect on reserved credits.
 */

export interface LedgerEntryInput {
  tenantId: string;
  type: CreditLedgerType;
  amount: number;
  reservedDelta?: number;
  description: string;
  idempotencyKey: string;
  referenceType?: string;
  referenceId?: string;
  expiresAt?: Date | null;
  createdBy?: string | null;
  /** Allow available to go negative (settling a call that ran longer than reserved). */
  allowNegative?: boolean;
}

async function ensureAccount(tx: DbOrTx, tenantId: string) {
  await tx.insert(creditAccounts).values({ tenantId }).onConflictDoNothing();
}

async function applyInTx(tx: Tx, e: LedgerEntryInput) {
  const existing = await tx.select().from(creditLedger).where(eq(creditLedger.idempotencyKey, e.idempotencyKey)).limit(1);
  if (existing[0]) return { entry: existing[0], duplicate: true };
  await ensureAccount(tx, e.tenantId);
  const locked = await tx.execute(sql`SELECT available, reserved FROM credit_accounts WHERE tenant_id = ${e.tenantId} FOR UPDATE`);
  const acct = ((locked as any).rows ?? locked)[0] as { available: number; reserved: number };
  const nextAvailable = Number(acct.available) + e.amount;
  const nextReserved = Number(acct.reserved) + (e.reservedDelta ?? 0);
  if (nextAvailable < 0 && !e.allowNegative) throw paymentRequired('Insufficient credits. Add credits or upgrade your plan to continue.');
  if (nextReserved < 0) throw new Error('Reserved credits cannot go negative');
  await tx
    .update(creditAccounts)
    .set({
      available: nextAvailable,
      reserved: nextReserved,
      lifetimeConsumed: e.type === 'consume' ? sql`${creditAccounts.lifetimeConsumed} + ${-e.amount}` : creditAccounts.lifetimeConsumed,
      updatedAt: new Date(),
    })
    .where(eq(creditAccounts.tenantId, e.tenantId));
  const [entry] = await tx
    .insert(creditLedger)
    .values({
      tenantId: e.tenantId,
      type: e.type,
      amount: e.amount,
      reservedDelta: e.reservedDelta ?? 0,
      availableAfter: nextAvailable,
      description: e.description,
      idempotencyKey: e.idempotencyKey,
      referenceType: e.referenceType ?? null,
      referenceId: e.referenceId ?? null,
      expiresAt: e.expiresAt ?? null,
      createdBy: e.createdBy ?? null,
    })
    .returning();
  if (e.amount < 0) await maybeLowBalance(tx, e.tenantId, nextAvailable);
  return { entry: entry!, duplicate: false };
}

async function maybeLowBalance(tx: Tx, tenantId: string, available: number) {
  const [t] = await tx.select({ threshold: tenants.lowCreditThreshold }).from(tenants).where(eq(tenants.id, tenantId));
  if (!t || available >= t.threshold) return;
  const [acct] = await tx.select().from(creditAccounts).where(eq(creditAccounts.tenantId, tenantId));
  if (acct?.lowBalanceNotifiedAt && Date.now() - acct.lowBalanceNotifiedAt.getTime() < 24 * 3600_000) return;
  await tx.update(creditAccounts).set({ lowBalanceNotifiedAt: new Date() }).where(eq(creditAccounts.tenantId, tenantId));
  await notify(
    { tenantId, type: 'low_credits', level: 'warning', title: 'Credits are running low', body: `Only ${available} credits remain. New calls pause when credits run out.`, link: '/app/billing' },
    tx,
  );
  await emitEvent(tenantId, 'usage.threshold_reached', { available, threshold: t.threshold }, { tx });
}

export async function applyLedger(e: LedgerEntryInput, tx?: Tx) {
  if (tx) return applyInTx(tx, e);
  return db.transaction((t) => applyInTx(t, e));
}

export async function getBalance(tenantId: string, tx: DbOrTx = db) {
  await ensureAccount(tx, tenantId);
  const [acct] = await tx.select().from(creditAccounts).where(eq(creditAccounts.tenantId, tenantId));
  return { available: acct?.available ?? 0, reserved: acct?.reserved ?? 0, lifetimeConsumed: acct?.lifetimeConsumed ?? 0 };
}

export function grantCredits(
  tenantId: string,
  amount: number,
  opts: { type?: 'grant' | 'purchase' | 'adjustment' | 'refund'; description: string; idempotencyKey: string; expiresAt?: Date | null; createdBy?: string | null; referenceType?: string; referenceId?: string; allowNegative?: boolean },
  tx?: Tx,
) {
  return applyLedger({ tenantId, type: opts.type ?? 'grant', amount, ...opts }, tx);
}

/** Reserve estimated credits before a call starts. Throws 402 when insufficient. */
export function reserveForCall(tenantId: string, callId: string, credits: number, tx?: Tx) {
  return applyLedger(
    { tenantId, type: 'reserve', amount: -credits, reservedDelta: credits, description: `Reserved ${credits} credits for call`, idempotencyKey: `reserve:${callId}`, referenceType: 'call', referenceId: callId },
    tx,
  );
}

/** Release the full reservation and consume actual usage. Idempotent per call. */
export async function settleCall(tenantId: string, callId: string, reserved: number, actual: number, label: string, tx?: Tx) {
  const run = async (t: Tx) => {
    if (reserved > 0) {
      await applyInTx(t, {
        tenantId,
        type: 'release',
        amount: reserved,
        reservedDelta: -reserved,
        description: `Released ${reserved} reserved credits`,
        idempotencyKey: `release:${callId}`,
        referenceType: 'call',
        referenceId: callId,
      });
    }
    if (actual > 0) {
      await applyInTx(t, {
        tenantId,
        type: 'consume',
        amount: -actual,
        description: label,
        idempotencyKey: `consume:${callId}`,
        referenceType: 'call',
        referenceId: callId,
        allowNegative: true,
      });
    }
  };
  if (tx) return run(tx);
  return db.transaction(run);
}

/** Expire time-limited grants (bonus credits). Expires up to the granted amount still available. */
export async function expireCredits() {
  const expired = await db
    .select()
    .from(creditLedger)
    .where(and(isNotNull(creditLedger.expiresAt), lt(creditLedger.expiresAt, new Date()), sql`${creditLedger.amount} > 0`));
  for (const grant of expired) {
    const { available } = await getBalance(grant.tenantId);
    const amount = Math.min(grant.amount, available);
    if (amount <= 0) continue;
    await applyLedger({
      tenantId: grant.tenantId,
      type: 'expire',
      amount: -amount,
      description: `Expired bonus credits (${grant.description})`,
      idempotencyKey: `expire:${grant.id}`,
      referenceType: 'ledger',
      referenceId: grant.id,
    }).catch(() => undefined);
  }
}
