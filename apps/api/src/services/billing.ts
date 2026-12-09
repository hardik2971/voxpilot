import crypto from 'node:crypto';
import { and, desc, eq, inArray, or, sql } from 'drizzle-orm';
import { config } from '../config';
import { db, type DbOrTx, type Tx } from '../db/client';
import { creditPackages, paymentEvents, payments, plans, subscriptions, tenants, users } from '../db/schema';
import { badRequest, notFound } from '../lib/errors';
import { logger } from '../lib/logger';
import { addDays } from '../lib/time';
import { gatewaySupportsCurrency, getPaymentProvider } from '../providers/payments';
import { signSandboxEvent } from '../providers/payments/adapters';
import { grantCredits } from './credits';
import { seatSummary } from './limits';
import { emitEvent } from './events';
import { notify } from './notifications';

function invoiceNumber() {
  const d = new Date();
  return `VP-${d.getUTCFullYear()}${String(d.getUTCMonth() + 1).padStart(2, '0')}-${crypto.randomBytes(3).toString('hex').toUpperCase()}`;
}

/**
 * Self-service plan changes must fit the workspace's active members: an owner cannot pick a plan
 * with fewer seats than people already using the workspace (they remove or deactivate members first).
 */
async function assertPlanFitsSeats(tenantId: string, plan: { name: string; limits: Record<string, number> | null }) {
  const limit = plan.limits?.teamMembers;
  if (limit === undefined || limit < 0) return;
  const { used } = await seatSummary(tenantId);
  if (used > limit) {
    const extra = used - limit;
    throw badRequest(`The ${plan.name} plan allows ${limit} team member${limit === 1 ? '' : 's'} and this workspace has ${used} active. Remove or deactivate ${extra} member${extra === 1 ? '' : 's'} on the Team page first.`);
  }
}

/**
 * Plan changes the workspace did not choose (cancellation, non-renewal, a platform admin) never lock
 * anyone out. Existing members keep access; new members are blocked by the seat check until the
 * workspace is back within its plan, and the workspace is told why.
 */
export async function warnIfOverSeats(tenantId: string, tx: DbOrTx = db) {
  const s = await seatSummary(tenantId, tx);
  if (!s.overLimit) return;
  await notify(
    {
      tenantId,
      type: 'subscription',
      level: 'warning',
      title: 'Your team is over its seat limit',
      body: `The ${s.planName ?? 'current'} plan allows ${s.limit} team member${s.limit === 1 ? '' : 's'} and your workspace has ${s.used}. Everyone keeps access, but you can't add or reactivate members until you remove ${s.used - s.limit} or upgrade.`,
      link: '/app/team',
    },
    tx,
  );
}

export async function startCheckout(
  tenantId: string,
  userId: string,
  input: { kind: 'subscription'; planId: string; interval: 'month' | 'year'; provider: string } | { kind: 'credits'; packageId: string; provider: string },
) {
  const provider = await getPaymentProvider(input.provider);
  if (!provider) throw badRequest(`Payment provider "${input.provider}" is not configured`);
  const [user] = await db.select().from(users).where(eq(users.id, userId));
  let amount = 0;
  let currency = 'USD';
  let description = '';
  let planId: string | null = null;
  let packageId: string | null = null;
  let interval: 'month' | 'year' | undefined;
  if (input.kind === 'subscription') {
    const [plan] = await db.select().from(plans).where(and(eq(plans.id, input.planId), eq(plans.isActive, true)));
    if (!plan) throw notFound('Plan');
    await assertPlanFitsSeats(tenantId, plan);
    if (!provider.supportsSubscriptions) throw badRequest(`${provider.label} does not support subscriptions here; choose another gateway`);
    amount = input.interval === 'year' ? plan.priceYearly : plan.priceMonthly;
    currency = plan.currency;
    description = `VoxPilot ${plan.name} plan (${input.interval === 'year' ? 'annual' : 'monthly'})`;
    planId = plan.id;
    interval = input.interval;
    if (amount === 0) {
      // Free plan: switch immediately, no checkout.
      await activateSubscription(null, tenantId, plan.id, 'none', null, input.interval);
      return { checkoutUrl: `${config.APP_URL}/app/billing?status=success`, paymentId: null };
    }
  } else {
    const [pkg] = await db.select().from(creditPackages).where(and(eq(creditPackages.id, input.packageId), eq(creditPackages.isActive, true)));
    if (!pkg) throw notFound('Credit package');
    amount = pkg.price;
    currency = pkg.currency;
    description = `${pkg.name} — ${pkg.credits.toLocaleString()} credits${pkg.bonusCredits ? ` + ${pkg.bonusCredits} bonus` : ''}`;
    packageId = pkg.id;
  }
  if (!gatewaySupportsCurrency(provider.name, currency)) throw badRequest(`${provider.label} cannot charge ${currency}; choose another payment method`);
  const [payment] = await db
    .insert(payments)
    .values({ tenantId, kind: input.kind, provider: provider.name, amount, currency, status: 'pending', description, planId, packageId, interval: interval ?? null, idempotencyKey: `checkout:${tenantId}:${crypto.randomUUID()}`, createdBy: userId })
    .returning();
  const { checkoutUrl, checkoutRef } = await provider.createCheckout({
    paymentId: payment!.id,
    kind: input.kind,
    amountMinor: amount,
    currency,
    description,
    interval,
    customerEmail: user?.email ?? '',
    successUrl: `${config.APP_URL}/app/billing?payment=${payment!.id}`,
    cancelUrl: `${config.APP_URL}/app/billing?canceled=1`,
  });
  await db.update(payments).set({ checkoutRef, updatedAt: new Date() }).where(eq(payments.id, payment!.id));
  return { checkoutUrl, paymentId: payment!.id };
}

async function activateSubscription(tx: Tx | null, tenantId: string, planId: string, provider: string, providerRef: string | null, interval: 'month' | 'year', paymentId?: string) {
  const run = async (t: Tx) => {
    const [plan] = await t.select().from(plans).where(eq(plans.id, planId));
    await t
      .update(subscriptions)
      .set({ status: 'canceled', canceledAt: new Date(), updatedAt: new Date() })
      .where(and(eq(subscriptions.tenantId, tenantId), inArray(subscriptions.status, ['active', 'trialing', 'past_due'])));
    const now = new Date();
    await t.insert(subscriptions).values({ tenantId, planId, provider, providerRef, status: 'active', interval, currentPeriodStart: now, currentPeriodEnd: addDays(now, interval === 'year' ? 365 : 30) });
    await t.update(tenants).set({ planId, status: 'active', updatedAt: now }).where(eq(tenants.id, tenantId));
    if (plan && plan.includedCredits > 0) {
      await grantCredits(tenantId, plan.includedCredits, { type: 'grant', description: `${plan.name} plan included credits`, idempotencyKey: `plan-credits:${paymentId ?? `${tenantId}:${planId}:${now.toISOString().slice(0, 10)}`}`, referenceType: 'plan', referenceId: planId }, t);
    }
    await emitEvent(tenantId, 'subscription.updated', { planId, planName: plan?.name, status: 'active', interval }, { tx: t });
    await notify({ tenantId, type: 'subscription', level: 'success', title: `You're on the ${plan?.name ?? 'new'} plan`, body: 'Your subscription is active and plan credits were added.', link: '/app/billing' }, t);
    // Members may have joined between checkout and payment.
    await warnIfOverSeats(tenantId, t);
  };
  if (tx) return run(tx);
  return db.transaction(run);
}

/**
 * Verified provider webhook → reconcile payment state. Payment success is ONLY established here,
 * never from a browser redirect. Event IDs are stored once so retries are no-ops.
 */
export async function handlePaymentWebhook(providerName: string, rawBody: Buffer, headers: Record<string, string | undefined>): Promise<{ ok: boolean; duplicate?: boolean; status: number }> {
  const provider = await getPaymentProvider(providerName);
  if (!provider) return { ok: false, status: 404 };
  const evt = await provider.parseWebhook(rawBody, headers).catch((err) => {
    logger.warn({ err: (err as Error).message, providerName }, 'payment webhook parse failed');
    return null;
  });
  if (!evt) return { ok: false, status: 400 };
  const inserted = await db
    .insert(paymentEvents)
    .values({ provider: providerName, providerEventId: evt.eventId, type: evt.type, payload: evt.raw as object })
    .onConflictDoNothing()
    .returning({ id: paymentEvents.id });
  if (!inserted.length) return { ok: true, duplicate: true, status: 200 };
  try {
    await db.transaction(async (tx) => {
      const findPayment = async () => {
        const conds = [evt.paymentId ? eq(payments.id, evt.paymentId) : undefined, evt.checkoutRef ? eq(payments.checkoutRef, evt.checkoutRef) : undefined, evt.providerRef ? eq(payments.providerRef, evt.providerRef) : undefined].filter(Boolean);
        if (!conds.length) return null;
        const isUuid = !evt.paymentId || /^[0-9a-f-]{36}$/i.test(evt.paymentId);
        if (!isUuid) return null;
        const [p] = await tx.select().from(payments).where(or(...(conds as any))).for('update');
        return p ?? null;
      };
      switch (evt.type) {
        case 'payment.succeeded': {
          const p = await findPayment();
          if (!p || p.status === 'paid') return;
          if (evt.amountMinor !== undefined && evt.amountMinor !== p.amount) logger.warn({ paymentId: p.id, expected: p.amount, got: evt.amountMinor }, 'payment amount mismatch');
          let creditsGranted = 0;
          if (p.kind === 'credits' && p.packageId) {
            const [pkg] = await tx.select().from(creditPackages).where(eq(creditPackages.id, p.packageId));
            if (pkg) {
              await grantCredits(p.tenantId, pkg.credits, { type: 'purchase', description: `Purchased ${pkg.name}`, idempotencyKey: `payment:${p.id}`, referenceType: 'payment', referenceId: p.id }, tx);
              if (pkg.bonusCredits > 0) await grantCredits(p.tenantId, pkg.bonusCredits, { type: 'grant', description: `Bonus credits (${pkg.name})`, idempotencyKey: `payment-bonus:${p.id}`, expiresAt: addDays(new Date(), 90), referenceType: 'payment', referenceId: p.id }, tx);
              creditsGranted = pkg.credits + pkg.bonusCredits;
            }
          }
          await tx.update(payments).set({ status: 'paid', paidAt: new Date(), providerRef: evt.providerRef ?? p.providerRef, invoiceNumber: invoiceNumber(), creditsGranted, updatedAt: new Date() }).where(eq(payments.id, p.id));
          if (p.kind === 'subscription' && p.planId) await activateSubscription(tx, p.tenantId, p.planId, providerName, evt.subscriptionRef ?? evt.providerRef ?? null, (p.interval as 'month' | 'year') ?? 'month', p.id);
          else await notify({ tenantId: p.tenantId, type: 'payment', level: 'success', title: 'Payment received', body: `${creditsGranted.toLocaleString()} credits were added to your balance.`, link: '/app/billing' }, tx);
          return;
        }
        case 'payment.failed': {
          const p = await findPayment();
          if (p && p.status === 'pending') {
            await tx.update(payments).set({ status: 'failed', updatedAt: new Date() }).where(eq(payments.id, p.id));
            await notify({ tenantId: p.tenantId, type: 'payment', level: 'error', title: 'Payment failed', body: 'Your payment could not be completed. No charge was made.', link: '/app/billing' }, tx);
          }
          return;
        }
        case 'payment.refunded':
        case 'payment.chargeback': {
          const p = await findPayment();
          if (!p) return;
          const status = evt.type === 'payment.refunded' ? 'refunded' : 'chargeback';
          await tx.update(payments).set({ status, updatedAt: new Date() }).where(eq(payments.id, p.id));
          if (p.creditsGranted > 0) {
            await grantCredits(p.tenantId, -p.creditsGranted, { type: 'refund', description: `Credits reversed (${status})`, idempotencyKey: `reverse:${p.id}`, referenceType: 'payment', referenceId: p.id, allowNegative: true }, tx);
          }
          if (status === 'chargeback') await tx.update(tenants).set({ status: 'past_due', updatedAt: new Date() }).where(eq(tenants.id, p.tenantId));
          return;
        }
        case 'subscription.renewed': {
          const [sub] = await tx.select().from(subscriptions).where(and(eq(subscriptions.providerRef, evt.subscriptionRef ?? ''), eq(subscriptions.provider, providerName)));
          if (!sub) return;
          const [plan] = await tx.select().from(plans).where(eq(plans.id, sub.planId));
          const start = sub.currentPeriodEnd ?? new Date();
          await tx.update(subscriptions).set({ status: 'active', currentPeriodStart: start, currentPeriodEnd: addDays(start, sub.interval === 'year' ? 365 : 30), updatedAt: new Date() }).where(eq(subscriptions.id, sub.id));
          const [pay] = await tx
            .insert(payments)
            .values({ tenantId: sub.tenantId, kind: 'subscription', provider: providerName, providerRef: evt.providerRef, amount: evt.amountMinor ?? (sub.interval === 'year' ? plan?.priceYearly : plan?.priceMonthly) ?? 0, currency: plan?.currency ?? 'USD', status: 'paid', description: `VoxPilot ${plan?.name} renewal`, planId: sub.planId, interval: sub.interval, idempotencyKey: `renewal:${evt.eventId}`, paidAt: new Date(), invoiceNumber: invoiceNumber() })
            .onConflictDoNothing()
            .returning();
          if (plan?.includedCredits && pay) await grantCredits(sub.tenantId, plan.includedCredits, { type: 'grant', description: `${plan.name} renewal credits`, idempotencyKey: `renewal-credits:${evt.eventId}`, referenceType: 'payment', referenceId: pay.id }, tx);
          await tx.update(tenants).set({ status: 'active' }).where(eq(tenants.id, sub.tenantId));
          await emitEvent(sub.tenantId, 'subscription.updated', { status: 'active', renewed: true, planId: sub.planId }, { tx });
          return;
        }
        case 'subscription.past_due':
        case 'subscription.canceled': {
          const [sub] = await tx.select().from(subscriptions).where(and(eq(subscriptions.providerRef, evt.subscriptionRef ?? ''), eq(subscriptions.provider, providerName)));
          if (!sub) return;
          const status = evt.type === 'subscription.canceled' ? 'canceled' : 'past_due';
          await tx.update(subscriptions).set({ status, canceledAt: status === 'canceled' ? new Date() : null, updatedAt: new Date() }).where(eq(subscriptions.id, sub.id));
          if (status === 'past_due') await tx.update(tenants).set({ status: 'past_due' }).where(eq(tenants.id, sub.tenantId));
          else await downgradeToFree(tx, sub.tenantId);
          await emitEvent(sub.tenantId, 'subscription.updated', { status, planId: sub.planId }, { tx });
          await notify({ tenantId: sub.tenantId, type: 'subscription', level: 'warning', title: status === 'past_due' ? 'Payment past due' : 'Subscription canceled', body: status === 'past_due' ? 'Update your payment method to keep calling.' : 'Your workspace moved to the free plan.', link: '/app/billing' }, tx);
          return;
        }
        default:
          return;
      }
    });
    await db.update(paymentEvents).set({ processedAt: new Date() }).where(and(eq(paymentEvents.provider, providerName), eq(paymentEvents.providerEventId, evt.eventId)));
    return { ok: true, status: 200 };
  } catch (err) {
    await db.update(paymentEvents).set({ error: (err as Error).message }).where(and(eq(paymentEvents.provider, providerName), eq(paymentEvents.providerEventId, evt.eventId)));
    // Allow the provider to retry by deleting the event marker.
    await db.delete(paymentEvents).where(and(eq(paymentEvents.provider, providerName), eq(paymentEvents.providerEventId, evt.eventId)));
    throw err;
  }
}

async function downgradeToFree(tx: Tx, tenantId: string) {
  const [free] = await tx.select().from(plans).where(eq(plans.priceMonthly, 0)).orderBy(plans.sortOrder).limit(1);
  await tx.update(tenants).set({ planId: free?.id ?? null, status: 'active', updatedAt: new Date() }).where(eq(tenants.id, tenantId));
  await warnIfOverSeats(tenantId, tx);
}

/** Sandbox gateway: post a server-signed event through the normal webhook path. */
export async function completeSandboxPayment(tenantId: string, paymentId: string, outcome: 'success' | 'fail') {
  const [p] = await db.select().from(payments).where(and(eq(payments.id, paymentId), eq(payments.tenantId, tenantId)));
  if (!p || p.provider !== 'sandbox') throw notFound('Payment');
  if (p.status !== 'pending') return p;
  const body = JSON.stringify({
    id: `sbx_evt_${crypto.randomUUID()}`,
    type: outcome === 'success' ? 'payment.succeeded' : 'payment.failed',
    paymentId: p.id,
    checkoutRef: p.checkoutRef,
    providerRef: `sbx_pay_${crypto.randomBytes(6).toString('hex')}`,
    subscriptionRef: p.kind === 'subscription' ? `sbx_sub_${crypto.randomBytes(6).toString('hex')}` : undefined,
  });
  await handlePaymentWebhook('sandbox', Buffer.from(body), { 'x-sandbox-signature': signSandboxEvent(body) });
  const [after] = await db.select().from(payments).where(eq(payments.id, paymentId));
  return after;
}

export async function cancelSubscription(tenantId: string) {
  const [sub] = await db
    .select()
    .from(subscriptions)
    .where(and(eq(subscriptions.tenantId, tenantId), inArray(subscriptions.status, ['active', 'trialing', 'past_due'])))
    .orderBy(desc(subscriptions.createdAt))
    .limit(1);
  if (!sub) throw badRequest('There is no active subscription to cancel');
  const provider = await getPaymentProvider(sub.provider);
  if (provider?.cancelSubscription && sub.providerRef) await provider.cancelSubscription(sub.providerRef);
  await db.update(subscriptions).set({ cancelAtPeriodEnd: true, updatedAt: new Date() }).where(eq(subscriptions.id, sub.id));
  await emitEvent(tenantId, 'subscription.updated', { status: 'active', cancelAtPeriodEnd: true });
  return sub;
}

/** Sandbox/none subscriptions renew or end locally (real gateways drive this via webhooks). */
export async function processLocalRenewals() {
  const due = await db
    .select()
    .from(subscriptions)
    .where(and(inArray(subscriptions.provider, ['sandbox', 'none']), inArray(subscriptions.status, ['active', 'trialing']), sql`${subscriptions.currentPeriodEnd} < now()`));
  for (const sub of due) {
    if (sub.cancelAtPeriodEnd) {
      await db.transaction(async (tx) => {
        await tx.update(subscriptions).set({ status: 'canceled', canceledAt: new Date() }).where(eq(subscriptions.id, sub.id));
        await downgradeToFree(tx, sub.tenantId);
      });
      continue;
    }
    const body = JSON.stringify({ id: `sbx_renew_${sub.id}_${sub.currentPeriodEnd?.toISOString()}`, type: 'subscription.renewed', subscriptionRef: sub.providerRef });
    if (sub.provider === 'sandbox' && sub.providerRef) await handlePaymentWebhook('sandbox', Buffer.from(body), { 'x-sandbox-signature': signSandboxEvent(body) });
    else await db.update(subscriptions).set({ currentPeriodStart: sub.currentPeriodEnd, currentPeriodEnd: addDays(sub.currentPeriodEnd ?? new Date(), 30) }).where(eq(subscriptions.id, sub.id));
  }
}
