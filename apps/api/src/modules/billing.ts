import { Router } from 'express';
import { and, asc, desc, eq, inArray, sql } from 'drizzle-orm';
import { checkoutSchema, purchaseCreditsSchema } from '@voxpilot/shared';
import { db } from '../db/client';
import { creditLedger, creditPackages, payments, plans, providerUsage, subscriptions, tenants } from '../db/schema';
import { notFound } from '../lib/errors';
import { requirePermission, requireTenant, tid } from '../middleware/auth';
import { paged, pagination, parse } from '../middleware/http';
import { availablePaymentProviders, isPrepaidGateway } from '../providers/payments';
import { audit } from '../services/audit';
import { cancelSubscription, completeSandboxPayment, startCheckout } from '../services/billing';
import { getBalance } from '../services/credits';
import { usageSummary } from '../services/limits';
import { getSettings } from '../services/settings';

export const billingRouter = Router();
billingRouter.use(requireTenant);

billingRouter.get('/billing/summary', requirePermission('billing.view'), async (req, res) => {
  const tenantId = tid(req);
  const [t] = await db.select().from(tenants).where(eq(tenants.id, tenantId));
  const [sub] = await db.select().from(subscriptions).where(and(eq(subscriptions.tenantId, tenantId), inArray(subscriptions.status, ['active', 'trialing', 'past_due']))).orderBy(desc(subscriptions.createdAt)).limit(1);
  const { plan, usage } = await usageSummary(tenantId);
  const monthStart = new Date(new Date().toISOString().slice(0, 7) + '-01T00:00:00Z');
  const [consumed] = await db.select({ n: sql<number>`coalesce(-sum(${creditLedger.amount}), 0)::int` }).from(creditLedger).where(and(eq(creditLedger.tenantId, tenantId), eq(creditLedger.type, 'consume'), sql`${creditLedger.createdAt} >= ${monthStart}`));
  const providerCosts = await db
    .select({ provider: providerUsage.provider, usageType: providerUsage.usageType, quantity: sql<number>`sum(${providerUsage.quantity})::float`, costMinor: sql<number>`sum(${providerUsage.costMinor})::int` })
    .from(providerUsage)
    .where(and(eq(providerUsage.tenantId, tenantId), sql`${providerUsage.createdAt} >= ${monthStart}`))
    .groupBy(providerUsage.provider, providerUsage.usageType);
  const settings = await getSettings();
  res.json({
    tenantStatus: t?.status,
    trialEndsAt: t?.trialEndsAt,
    plan,
    // Prepaid = paid in advance through a gateway without recurring billing; it ends unless paid again.
    subscription: sub ? { ...sub, prepaid: isPrepaidGateway(sub.provider) } : null,
    credits: await getBalance(tenantId),
    consumedThisMonth: consumed?.n ?? 0,
    lowCreditThreshold: t?.lowCreditThreshold,
    usage,
    providerCosts,
    pricing: settings.pricing,
    // Every configured gateway with the currencies it can charge; the UI filters per plan/package currency.
    paymentProviders: await availablePaymentProviders(),
  });
});

billingRouter.get('/billing/ledger', requirePermission('billing.view'), async (req, res) => {
  const { page, pageSize, offset } = pagination(req.query);
  const where = and(eq(creditLedger.tenantId, tid(req)), req.query.type ? eq(creditLedger.type, String(req.query.type)) : undefined);
  const [total] = await db.select({ n: sql<number>`count(*)::int` }).from(creditLedger).where(where);
  const items = await db.select().from(creditLedger).where(where).orderBy(desc(creditLedger.createdAt)).limit(pageSize).offset(offset);
  res.json(paged(items, total?.n ?? 0, page, pageSize));
});

billingRouter.get('/billing/plans', requirePermission('billing.view'), async (_req, res) => {
  res.json({
    plans: await db.select().from(plans).where(and(eq(plans.isActive, true), eq(plans.isPublic, true))).orderBy(asc(plans.sortOrder)),
    packages: await db.select().from(creditPackages).where(eq(creditPackages.isActive, true)).orderBy(asc(creditPackages.price)),
  });
});

billingRouter.post('/billing/checkout', requirePermission('billing.manage'), async (req, res) => {
  const input = parse(checkoutSchema, req.body);
  const out = await startCheckout(tid(req), req.auth!.userId!, { kind: 'subscription', ...input });
  await audit(req, 'billing.checkout_started', { type: 'payment', id: out.paymentId }, { planId: input.planId, provider: input.provider });
  res.json(out);
});

billingRouter.post('/billing/credits/purchase', requirePermission('billing.manage'), async (req, res) => {
  const input = parse(purchaseCreditsSchema, req.body);
  const out = await startCheckout(tid(req), req.auth!.userId!, { kind: 'credits', ...input });
  await audit(req, 'billing.credit_checkout_started', { type: 'payment', id: out.paymentId }, { packageId: input.packageId, provider: input.provider });
  res.json(out);
});

billingRouter.get('/billing/invoices', requirePermission('billing.view'), async (req, res) => {
  const items = await db.select().from(payments).where(eq(payments.tenantId, tid(req))).orderBy(desc(payments.createdAt)).limit(100);
  res.json({ items });
});

billingRouter.get('/billing/payments/:paymentId', requirePermission('billing.view'), async (req, res) => {
  const [p] = await db.select().from(payments).where(and(eq(payments.id, String(req.params.paymentId)), eq(payments.tenantId, tid(req))));
  if (!p) throw notFound('Payment');
  res.json(p);
});

billingRouter.post('/billing/subscription/cancel', requirePermission('billing.manage'), async (req, res) => {
  const sub = await cancelSubscription(tid(req));
  await audit(req, 'billing.subscription_cancel_requested', { type: 'subscription', id: sub.id });
  res.json({ ok: true, endsAt: sub.currentPeriodEnd });
});

/** Sandbox gateway "pay" button → server-signed webhook → normal reconciliation path. */
billingRouter.post('/billing/sandbox/:paymentId/complete', requirePermission('billing.manage'), async (req, res) => {
  const outcome = (req.body as any)?.outcome === 'fail' ? 'fail' : 'success';
  const p = await completeSandboxPayment(tid(req), String(req.params.paymentId), outcome);
  res.json(p);
});
