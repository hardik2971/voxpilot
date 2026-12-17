import { Router, type NextFunction, type Request, type Response } from 'express';
import multer from 'multer';
import { and, asc, desc, eq, gte, ilike, inArray, isNull, or, sql } from 'drizzle-orm';
import {
  adminAssignNumberSchema,
  adminCreditAdjustSchema,
  adminNumberSchema,
  adminTenantUpdateSchema,
  announcementSchema,
  announcementTargetingSchema,
  creditPackageSchema,
  encodeAudience,
  i18nSettingsSchema,
  BASE_MESSAGE_KEYS,
  LOCALE_CODE_RE,
  PLUGIN_KEYS,
  PROVIDER_SECRET_KEYS,
  pluginUpdateSchema,
  translationsImportSchema,
  translationsUpsertSchema,
  type PluginKey,
  maskPhone,
  planSchema,
  providerAccountSchema,
  supportSessionSchema,
  TERMINAL_CALL_STATUSES,
} from '@voxpilot/shared';
import { config } from '../config';
import { db } from '../db/client';
import {
  agents,
  announcements,
  auditLogs,
  calls,
  campaigns,
  creditAccounts,
  creditLedger,
  creditPackages,
  emailOutbox,
  jobs,
  notifications,
  payments,
  phoneNumbers,
  plans,
  providerAccounts,
  providerUsage,
  subscriptions,
  supportGrants,
  tenantMembers,
  tenants,
  users,
  webhookDeliveries,
  webhookEndpoints,
} from '../db/schema';
import { decryptJson, encryptJson, secretHint } from '../lib/crypto';
import { AppError, badRequest, conflict, notFound } from '../lib/errors';
import { requirePlatform } from '../middleware/auth';
import { paged, pagination, parse, parsePatch } from '../middleware/http';
import { openAiHealth } from '../providers/llm';
import { TwilioProvider } from '../providers/telephony/twilio';
import { PlivoProvider } from '../providers/telephony/plivo';
import { elevenLabsHealth } from '../providers/voice';
import { audit } from '../services/audit';
import { warnIfOverSeats } from '../services/billing';
import { applyLedger, getBalance } from '../services/credits';
import { seatSummary } from '../services/limits';
import { notify } from '../services/notifications';
import { getSettings, SETTING_SCHEMAS, SETTINGS_DEFAULTS, updateSetting, type SettingKey } from '../services/settings';
import { listPlugins, updatePlugin } from '../services/plugins';
import { compileBannedWords, maskWith, matchBannedWords } from '../services/moderation';
import { localeEntries, translationStats, writeTranslations } from '../services/i18n';
import { BRANDING_MAX_BYTES, storeBrandingAsset } from '../services/branding';
import { sendEmail } from '../services/email';
import { paymentGatewayHealth } from '../providers/payments/health';
import { invalidateSeoCache, renderRobots, renderSitemap } from './seo';
import { z } from 'zod';
import { addDays } from '../lib/time';
import { dbDriver } from '../db/client';

export const adminRouter = Router();
adminRouter.use(requirePlatform());
const superOnly = requirePlatform('super_admin');

const n = sql<number>`count(*)::int`;

adminRouter.get('/admin/overview', async (req, res) => {
  const since = new Date(Date.now() - 30 * 86_400_000);
  const [tenantStats] = await db
    .select({ total: n, active: sql<number>`count(*) filter (where ${tenants.status} = 'active')::int`, trial: sql<number>`count(*) filter (where ${tenants.status} = 'trial')::int`, suspended: sql<number>`count(*) filter (where ${tenants.status} in ('suspended','past_due'))::int`, new30: sql<number>`count(*) filter (where ${tenants.createdAt} >= ${since})::int` })
    .from(tenants);
  const [userStats] = await db.select({ total: n }).from(users);
  const [subStats] = await db.select({ active: n }).from(subscriptions).where(eq(subscriptions.status, 'active'));
  const [mrr] = await db
    .select({ v: sql<number>`coalesce(sum(case when ${subscriptions.interval} = 'year' then ${plans.priceYearly} / 12 else ${plans.priceMonthly} end), 0)::int` })
    .from(subscriptions)
    .innerJoin(plans, eq(plans.id, subscriptions.planId))
    .where(eq(subscriptions.status, 'active'));
  const [revenue] = await db.select({ total: sql<number>`coalesce(sum(${payments.amount}), 0)::int`, last30: sql<number>`coalesce(sum(${payments.amount}) filter (where ${payments.paidAt} >= ${since}), 0)::int` }).from(payments).where(eq(payments.status, 'paid'));
  const [callStats] = await db
    .select({
      total: n,
      connected: sql<number>`count(*) filter (where ${calls.answeredAt} is not null)::int`,
      failed: sql<number>`count(*) filter (where ${calls.status} in ('failed'))::int`,
      minutes: sql<number>`coalesce(sum(ceil(${calls.billableSec}::numeric / 60)), 0)::int`,
      active: sql<number>`count(*) filter (where ${calls.status} not in ('completed','busy','no_answer','failed','canceled'))::int`,
      providerCost: sql<number>`coalesce(sum(${calls.providerCostMinor}), 0)::int`,
    })
    .from(calls)
    .where(gte(calls.createdAt, since));
  const trend = await db
    .select({ date: sql<string>`to_char(date_trunc('day', ${calls.createdAt}), 'YYYY-MM-DD')`, calls: n, connected: sql<number>`count(*) filter (where ${calls.answeredAt} is not null)::int` })
    .from(calls)
    .where(gte(calls.createdAt, since))
    .groupBy(sql`1`)
    .orderBy(sql`1`);
  const revenueTrend = await db
    .select({ date: sql<string>`to_char(date_trunc('day', ${payments.paidAt}), 'YYYY-MM-DD')`, amount: sql<number>`sum(${payments.amount})::int` })
    .from(payments)
    .where(and(eq(payments.status, 'paid'), gte(payments.paidAt, since)))
    .groupBy(sql`1`)
    .orderBy(sql`1`);
  const planDist = await db.select({ name: plans.name, count: sql<number>`count(${tenants.id})::int` }).from(plans).leftJoin(tenants, eq(tenants.planId, plans.id)).groupBy(plans.id).orderBy(asc(plans.sortOrder));
  const queue = await db.select({ status: jobs.status, n }).from(jobs).groupBy(jobs.status);
  const providers = await db.select({ provider: providerAccounts.provider, label: providerAccounts.label, status: providerAccounts.status, lastHealthStatus: providerAccounts.lastHealthStatus, lastHealthCheckAt: providerAccounts.lastHealthCheckAt }).from(providerAccounts).where(isNull(providerAccounts.tenantId));
  const [failedWebhooks] = await db.select({ n }).from(webhookDeliveries).where(eq(webhookDeliveries.status, 'failed'));
  const topTenants = await db
    .select({ id: tenants.id, name: tenants.name, calls: sql<number>`count(${calls.id})::int`, minutes: sql<number>`coalesce(sum(ceil(${calls.billableSec}::numeric / 60)), 0)::int` })
    .from(tenants)
    .leftJoin(calls, and(eq(calls.tenantId, tenants.id), gte(calls.createdAt, since)))
    .groupBy(tenants.id)
    .orderBy(desc(sql`count(${calls.id})`))
    .limit(6);
  res.json({
    tenants: tenantStats,
    users: userStats,
    subscriptions: { active: subStats?.active ?? 0, mrr: mrr?.v ?? 0 },
    revenue,
    calls: callStats,
    trend,
    revenueTrend,
    planDistribution: planDist,
    queue,
    providers,
    envProviders: { twilio: !!config.TWILIO_ACCOUNT_SID, elevenlabs: !!config.ELEVENLABS_API_KEY, openai: !!config.OPENAI_API_KEY, stripe: !!config.STRIPE_SECRET_KEY },
    failedWebhooks: failedWebhooks?.n ?? 0,
    topTenants,
    system: { database: dbDriver, simulator: config.callSimulator, sandboxPayments: config.sandboxPayments, node: process.version, uptimeSec: Math.round(process.uptime()) },
  });
});

// ---------------------------------------------------------------- Tenants
adminRouter.get('/admin/tenants', async (req, res) => {
  const { page, pageSize, offset } = pagination(req.query);
  const q = String(req.query.q ?? '').trim();
  const where = and(q ? or(ilike(tenants.name, `%${q}%`), ilike(tenants.slug, `%${q}%`)) : undefined, req.query.status ? eq(tenants.status, String(req.query.status)) : undefined, req.query.planId ? eq(tenants.planId, String(req.query.planId)) : undefined);
  const [total] = await db.select({ n }).from(tenants).where(where);
  const rows = await db
    .select({ tenant: tenants, planName: plans.name, available: creditAccounts.available, reserved: creditAccounts.reserved })
    .from(tenants)
    .leftJoin(plans, eq(plans.id, tenants.planId))
    .leftJoin(creditAccounts, eq(creditAccounts.tenantId, tenants.id))
    .where(where)
    .orderBy(desc(tenants.createdAt))
    .limit(pageSize)
    .offset(offset);
  const ids = rows.map((r) => r.tenant.id);
  const members = ids.length ? await db.select({ tenantId: tenantMembers.tenantId, n }).from(tenantMembers).where(inArray(tenantMembers.tenantId, ids)).groupBy(tenantMembers.tenantId) : [];
  const owners = ids.length
    ? await db.select({ tenantId: tenantMembers.tenantId, email: users.email, name: users.name }).from(tenantMembers).innerJoin(users, eq(users.id, tenantMembers.userId)).where(and(inArray(tenantMembers.tenantId, ids), eq(tenantMembers.role, 'owner')))
    : [];
  const callCounts = ids.length ? await db.select({ tenantId: calls.tenantId, n }).from(calls).where(and(inArray(calls.tenantId, ids), gte(calls.createdAt, new Date(Date.now() - 30 * 86_400_000)))).groupBy(calls.tenantId) : [];
  res.json(
    paged(
      rows.map((r) => ({
        ...r.tenant,
        planName: r.planName,
        credits: { available: r.available ?? 0, reserved: r.reserved ?? 0 },
        members: members.find((m) => m.tenantId === r.tenant.id)?.n ?? 0,
        owner: owners.find((o) => o.tenantId === r.tenant.id) ?? null,
        calls30d: callCounts.find((c) => c.tenantId === r.tenant.id)?.n ?? 0,
      })),
      total?.n ?? 0,
      page,
      pageSize,
    ),
  );
});

adminRouter.get('/admin/tenants/:tenantId', async (req, res) => {
  const [t] = await db.select().from(tenants).where(eq(tenants.id, String(req.params.tenantId)));
  if (!t) throw notFound('Tenant');
  const [plan] = t.planId ? await db.select().from(plans).where(eq(plans.id, t.planId)) : [];
  const members = await db.select({ id: tenantMembers.id, name: users.name, email: users.email, role: tenantMembers.role, customRoleName: sql<string | null>`(select r.name from tenant_roles r where r.id = ${tenantMembers.customRoleId})`, status: tenantMembers.status, lastLoginAt: users.lastLoginAt }).from(tenantMembers).innerJoin(users, eq(users.id, tenantMembers.userId)).where(eq(tenantMembers.tenantId, t.id));
  const subs = await db.select().from(subscriptions).where(eq(subscriptions.tenantId, t.id)).orderBy(desc(subscriptions.createdAt)).limit(5);
  const ledger = await db.select().from(creditLedger).where(eq(creditLedger.tenantId, t.id)).orderBy(desc(creditLedger.createdAt)).limit(25);
  const pays = await db.select().from(payments).where(eq(payments.tenantId, t.id)).orderBy(desc(payments.createdAt)).limit(10);
  const [counts] = await db
    .select({
      agents: sql<number>`(select count(*) from agents a where a.tenant_id = ${t.id})::int`,
      campaigns: sql<number>`(select count(*) from campaigns c where c.tenant_id = ${t.id})::int`,
      contacts: sql<number>`(select count(*) from contacts c where c.tenant_id = ${t.id})::int`,
      calls: sql<number>`(select count(*) from calls c where c.tenant_id = ${t.id})::int`,
      minutes: sql<number>`(select coalesce(sum(ceil(billable_sec::numeric/60)),0) from calls c where c.tenant_id = ${t.id})::int`,
      numbers: sql<number>`(select count(*) from phone_numbers p where p.tenant_id = ${t.id})::int`,
      customRoles: sql<number>`(select count(*) from tenant_roles r where r.tenant_id = ${t.id})::int`,
    })
    .from(sql`(select 1) as one`);
  // Metadata only — call content requires a time-bound support session.
  res.json({ ...t, plan: plan ?? null, members, subscriptions: subs, ledger, payments: pays, counts, credits: await getBalance(t.id) });
});

adminRouter.patch('/admin/tenants/:tenantId', superOnly, async (req, res) => {
  const input = parse(adminTenantUpdateSchema, req.body);
  const [t] = await db.select().from(tenants).where(eq(tenants.id, String(req.params.tenantId)));
  if (!t) throw notFound('Tenant');
  if (input.planId) {
    const [p] = await db.select().from(plans).where(eq(plans.id, input.planId));
    if (!p) throw badRequest('Unknown plan');
  }
  // Reopening a workspace closed by account deletion cancels its scheduled erase.
  const reopened = !!input.status && input.status !== 'closed' && t.status === 'closed';
  const [updated] = await db.update(tenants).set({ ...(input.status ? { status: input.status } : {}), ...(input.planId ? { planId: input.planId } : {}), ...(reopened ? { closedAt: null, purgeAfter: null } : {}), updatedAt: new Date() }).where(eq(tenants.id, t.id)).returning();
  if (input.status === 'suspended') await db.update(campaigns).set({ status: 'paused', pauseReason: 'Workspace suspended by platform' }).where(and(eq(campaigns.tenantId, t.id), eq(campaigns.status, 'running')));
  await audit(req, 'admin.tenant_updated', { type: 'tenant', id: t.id, tenantId: t.id }, { from: { status: t.status, planId: t.planId }, to: { status: input.status, planId: input.planId }, reason: input.reason });
  if (input.status && input.status !== t.status) await notify({ tenantId: t.id, type: 'account', level: input.status === 'active' ? 'success' : 'warning', title: `Workspace status changed to ${input.status}`, body: input.reason });
  // Platform plan changes may leave the workspace over its seat limit: nobody loses access, the workspace is warned.
  if (input.planId && input.planId !== t.planId) await warnIfOverSeats(t.id);
  res.json({ ...updated, seats: await seatSummary(t.id) });
});

adminRouter.post('/admin/tenants/:tenantId/credits', superOnly, async (req, res) => {
  const input = parse(adminCreditAdjustSchema, req.body);
  const [t] = await db.select().from(tenants).where(eq(tenants.id, String(req.params.tenantId)));
  if (!t) throw notFound('Tenant');
  const { entry } = await applyLedger({
    tenantId: t.id,
    type: input.amount > 0 ? 'grant' : 'adjustment',
    amount: input.amount,
    description: `Admin adjustment: ${input.reason}`,
    idempotencyKey: `admin:${req.auth!.userId}:${t.id}:${req.get('idempotency-key') ?? Date.now()}`,
    expiresAt: input.expiresInDays ? addDays(new Date(), input.expiresInDays) : null,
    createdBy: req.auth!.userId,
    allowNegative: true,
  });
  await audit(req, 'admin.credits_adjusted', { type: 'tenant', id: t.id, tenantId: t.id }, { amount: input.amount, reason: input.reason });
  await notify({ tenantId: t.id, type: 'credits', level: 'info', title: input.amount > 0 ? `${input.amount} credits added` : `${-input.amount} credits removed`, body: input.reason, link: '/app/billing' });
  res.json(entry);
});

// ---------------------------------------------------------------- Users
adminRouter.get('/admin/users', async (req, res) => {
  const { page, pageSize, offset } = pagination(req.query);
  const q = String(req.query.q ?? '').trim();
  const where = q ? or(ilike(users.email, `%${q}%`), ilike(users.name, `%${q}%`)) : undefined;
  const [total] = await db.select({ n }).from(users).where(where);
  const rows = await db
    .select({ id: users.id, name: users.name, email: users.email, status: users.status, platformRole: users.platformRole, emailVerifiedAt: users.emailVerifiedAt, lastLoginAt: users.lastLoginAt, createdAt: users.createdAt })
    .from(users)
    .where(where)
    .orderBy(desc(users.createdAt))
    .limit(pageSize)
    .offset(offset);
  const ms = rows.length
    ? await db.select({ userId: tenantMembers.userId, tenantId: tenants.id, tenantName: tenants.name, role: tenantMembers.role, status: tenantMembers.status }).from(tenantMembers).innerJoin(tenants, eq(tenants.id, tenantMembers.tenantId)).where(inArray(tenantMembers.userId, rows.map((r) => r.id)))
    : [];
  res.json(paged(rows.map((u) => ({ ...u, memberships: ms.filter((m) => m.userId === u.id) })), total?.n ?? 0, page, pageSize));
});

adminRouter.patch('/admin/users/:userId', superOnly, async (req, res) => {
  const body = req.body as { status?: string; platformRole?: string | null; reason?: string };
  if (!body.reason || body.reason.length < 3) throw badRequest('A reason is required');
  if (req.params.userId === req.auth!.userId) throw badRequest('You cannot change your own account here');
  const patch: Partial<typeof users.$inferInsert> = { updatedAt: new Date() };
  if (body.status && ['active', 'disabled'].includes(body.status)) patch.status = body.status;
  if (body.platformRole !== undefined) patch.platformRole = body.platformRole && ['super_admin', 'support'].includes(body.platformRole) ? body.platformRole : null;
  const [u] = await db.update(users).set(patch).where(eq(users.id, String(req.params.userId))).returning({ id: users.id, status: users.status, platformRole: users.platformRole });
  if (!u) throw notFound('User');
  await audit(req, 'admin.user_updated', { type: 'user', id: u.id, tenantId: null }, { ...patch, reason: body.reason });
  res.json(u);
});

// ---------------------------------------------------------------- Plans & packages
adminRouter.get('/admin/plans', async (_req, res) => {
  const rows = await db.select({ plan: plans, tenants: sql<number>`(select count(*) from tenants t where t.plan_id = ${plans.id})::int` }).from(plans).orderBy(asc(plans.sortOrder));
  res.json({ items: rows.map((r) => ({ ...r.plan, tenantCount: r.tenants })) });
});
adminRouter.post('/admin/plans', superOnly, async (req, res) => {
  const input = parse(planSchema, req.body);
  const [dup] = await db.select({ id: plans.id }).from(plans).where(eq(plans.slug, input.slug));
  if (dup) throw conflict('A plan with that slug exists');
  const [p] = await db.insert(plans).values(input).returning();
  await audit(req, 'admin.plan_created', { type: 'plan', id: p!.id, tenantId: null }, { name: p!.name });
  res.status(201).json(p);
});
adminRouter.patch('/admin/plans/:id', superOnly, async (req, res) => {
  const input = parsePatch(planSchema.partial(), req.body);
  const [p] = await db.update(plans).set({ ...input, updatedAt: new Date() }).where(eq(plans.id, String(req.params.id))).returning();
  if (!p) throw notFound('Plan');
  await audit(req, 'admin.plan_updated', { type: 'plan', id: p.id, tenantId: null }, { fields: Object.keys(input) });
  res.json(p);
});
adminRouter.delete('/admin/plans/:id', superOnly, async (req, res) => {
  const [used] = await db.select({ n }).from(tenants).where(eq(tenants.planId, String(req.params.id)));
  if ((used?.n ?? 0) > 0) throw badRequest('Plan is assigned to tenants. Deactivate it instead.');
  await db.delete(plans).where(eq(plans.id, String(req.params.id)));
  await audit(req, 'admin.plan_deleted', { type: 'plan', id: String(req.params.id), tenantId: null });
  res.json({ ok: true });
});

adminRouter.get('/admin/credit-packages', async (_req, res) => {
  const rows = await db.select({ pkg: creditPackages, sold: sql<number>`(select count(*) from payments p where p.package_id = ${creditPackages.id} and p.status = 'paid')::int` }).from(creditPackages).orderBy(asc(creditPackages.price));
  res.json({ items: rows.map((r) => ({ ...r.pkg, sold: r.sold })) });
});
adminRouter.post('/admin/credit-packages', superOnly, async (req, res) => {
  const input = parse(creditPackageSchema, req.body);
  const [p] = await db.insert(creditPackages).values(input).returning();
  await audit(req, 'admin.package_created', { type: 'credit_package', id: p!.id, tenantId: null });
  res.status(201).json(p);
});
adminRouter.patch('/admin/credit-packages/:id', superOnly, async (req, res) => {
  const input = parsePatch(creditPackageSchema.partial(), req.body);
  const [p] = await db.update(creditPackages).set({ ...input, updatedAt: new Date() }).where(eq(creditPackages.id, String(req.params.id))).returning();
  if (!p) throw notFound('Package');
  await audit(req, 'admin.package_updated', { type: 'credit_package', id: p.id, tenantId: null });
  res.json(p);
});

// ---------------------------------------------------------------- Providers & key pool
function publicProvider(p: typeof providerAccounts.$inferSelect) {
  const { encryptedSecret: _s, ...rest } = p;
  return rest;
}

adminRouter.get('/admin/providers', async (_req, res) => {
  const rows = await db.select().from(providerAccounts).where(isNull(providerAccounts.tenantId)).orderBy(asc(providerAccounts.provider));
  res.json({
    items: rows.map(publicProvider),
    env: { twilio: !!config.TWILIO_ACCOUNT_SID, plivo: !!config.PLIVO_AUTH_ID, elevenlabs: !!config.ELEVENLABS_API_KEY, openai: !!config.OPENAI_API_KEY, openaiSip: !!(config.OPENAI_PROJECT_ID && config.OPENAI_SIP_WEBHOOK_SECRET), google: !!(config.GOOGLE_CLIENT_ID && config.GOOGLE_CLIENT_SECRET), whatsapp: !!(config.META_APP_SECRET && config.WHATSAPP_VERIFY_TOKEN), stripe: !!config.STRIPE_SECRET_KEY, razorpay: !!config.RAZORPAY_KEY_ID, paypal: !!config.PAYPAL_CLIENT_ID },
    simulator: config.callSimulator,
    sandboxPayments: config.sandboxPayments,
  });
});

adminRouter.post('/admin/providers', superOnly, async (req, res) => {
  const input = parse(providerAccountSchema, req.body);
  const primary = Object.values(input.secrets)[0] ?? '';
  const [p] = await db
    .insert(providerAccounts)
    .values({ tenantId: null, provider: input.provider, label: input.label, mode: input.mode, encryptedSecret: encryptJson(input.secrets), secretHint: secretHint(primary), publicConfig: input.publicConfig, maxConcurrency: input.maxConcurrency, isPool: input.isPool })
    .returning();
  await audit(req, 'admin.provider_created', { type: 'provider_account', id: p!.id, tenantId: null }, { provider: input.provider, label: input.label });
  res.status(201).json(publicProvider(p!));
});

const providerPatchSchema = z.object({
  label: z.string().trim().min(1).max(80).optional(),
  status: z.enum(['active', 'disabled']).optional(),
  maxConcurrency: z.number().int().min(1).max(1000).optional(),
  mode: z.enum(['live', 'test']).optional(),
  isPool: z.boolean().optional(),
  secrets: z.record(z.string().max(60), z.string().max(500)).optional(),
  publicConfig: z.record(z.string().max(60), z.string().max(500)).optional(),
});

adminRouter.patch('/admin/providers/:id', superOnly, async (req, res) => {
  const body = parse(providerPatchSchema, req.body ?? {});
  const [existing] = await db.select().from(providerAccounts).where(and(eq(providerAccounts.id, String(req.params.id)), isNull(providerAccounts.tenantId)));
  if (!existing) throw notFound('Provider account');
  const spec = PROVIDER_SECRET_KEYS[existing.provider];
  if (spec && body.secrets && Object.keys(body.secrets).length) {
    const allowed = new Set([...spec.required, ...spec.optional]);
    const unknown = Object.keys(body.secrets).filter((k) => !allowed.has(k));
    if (unknown.length) throw badRequest(`Unknown secret field(s) for ${existing.provider}: ${unknown.join(', ')}`);
    const missing = spec.required.filter((k) => !body.secrets![k]?.trim());
    if (missing.length) throw badRequest(`Rotation replaces the whole secret set — ${missing.join(', ')} required`);
  }
  if (body.publicConfig) {
    const pub = new Set(spec?.publicKeys ?? []);
    const unknown = Object.keys(body.publicConfig).filter((k) => !pub.has(k));
    if (unknown.length) throw badRequest(`Unknown public field(s) for ${existing.provider}: ${unknown.join(', ')}`);
  }
  const patch: Partial<typeof providerAccounts.$inferInsert> = { updatedAt: new Date() };
  if (body.publicConfig) patch.publicConfig = body.publicConfig;
  if (body.label) patch.label = body.label;
  if (body.status) patch.status = body.status;
  if (body.maxConcurrency) patch.maxConcurrency = body.maxConcurrency;
  if (body.mode) patch.mode = body.mode;
  if (body.isPool !== undefined) patch.isPool = !!body.isPool;
  if (body.secrets && Object.keys(body.secrets).length) {
    patch.encryptedSecret = encryptJson(body.secrets);
    patch.secretHint = secretHint(Object.values(body.secrets)[0] ?? '');
  }
  const [p] = await db.update(providerAccounts).set(patch).where(and(eq(providerAccounts.id, String(req.params.id)), isNull(providerAccounts.tenantId))).returning();
  if (!p) throw notFound('Provider account');
  await audit(req, body.secrets ? 'admin.provider_secret_rotated' : 'admin.provider_updated', { type: 'provider_account', id: p.id, tenantId: null }, { fields: Object.keys(body).filter((k) => k !== 'secrets') });
  res.json(publicProvider(p));
});

adminRouter.delete('/admin/providers/:id', superOnly, async (req, res) => {
  await db.delete(providerAccounts).where(and(eq(providerAccounts.id, String(req.params.id)), isNull(providerAccounts.tenantId)));
  await audit(req, 'admin.provider_deleted', { type: 'provider_account', id: String(req.params.id), tenantId: null });
  res.json({ ok: true });
});

adminRouter.post('/admin/providers/:id/health', async (req, res) => {
  const [p] = await db.select().from(providerAccounts).where(eq(providerAccounts.id, String(req.params.id)));
  if (!p) throw notFound('Provider account');
  const s = decryptJson<Record<string, string>>(p.encryptedSecret);
  let result: { ok: boolean; message: string };
  switch (p.provider) {
    case 'twilio':
      result = await new TwilioProvider({ accountSid: s.accountSid!, authToken: s.authToken! }).healthCheck();
      break;
    case 'plivo':
      result = await new PlivoProvider({ authId: s.authId!, authToken: s.authToken! }).healthCheck();
      break;
    case 'elevenlabs':
      result = await elevenLabsHealth(s.apiKey!);
      break;
    case 'openai':
      result = await openAiHealth(s.apiKey!);
      break;
    case 'google':
      result = s.clientId?.endsWith('.apps.googleusercontent.com') && s.clientSecret ? { ok: true, message: 'OAuth client stored. Validated on the first tenant Google connection.' } : { ok: false, message: 'Client ID must end with .apps.googleusercontent.com and a secret is required' };
      break;
    case 'whatsapp_meta':
      result = s.appSecret && s.verifyToken && s.verifyToken.length >= 8 ? { ok: true, message: 'App secret and verify token stored. Meta validates them when you subscribe the webhook.' } : { ok: false, message: 'App secret and a verify token (8+ characters) are required' };
      break;
    default:
      result = (await paymentGatewayHealth(p.provider, s, p.mode)) ?? { ok: Object.values(s).every(Boolean), message: 'Credentials stored (no live health check for this provider)' };
  }
  const [updated] = await db
    .update(providerAccounts)
    .set({ lastHealthCheckAt: new Date(), lastHealthStatus: result.ok ? 'healthy' : 'unhealthy', lastError: result.ok ? null : result.message, status: result.ok ? (p.status === 'unhealthy' ? 'active' : p.status) : 'unhealthy' })
    .where(eq(providerAccounts.id, p.id))
    .returning();
  res.json({ ...result, account: publicProvider(updated!) });
});

adminRouter.get('/admin/key-pool', async (_req, res) => {
  const rows = await db.select().from(providerAccounts).where(and(eq(providerAccounts.provider, 'elevenlabs'), isNull(providerAccounts.tenantId)));
  const capacity = rows.filter((r) => r.status === 'active').reduce((a, r) => a + r.maxConcurrency, 0);
  const load = rows.reduce((a, r) => a + r.currentLoad, 0);
  res.json({ items: rows.map(publicProvider), capacity, load, utilization: capacity ? load / capacity : 0 });
});

// ---------------------------------------------------------------- Phone inventory
adminRouter.get('/admin/phone-numbers', async (req, res) => {
  const where = and(req.query.status ? eq(phoneNumbers.status, String(req.query.status)) : undefined, req.query.q ? ilike(phoneNumbers.numberE164, `%${req.query.q}%`) : undefined);
  const rows = await db.select({ n: phoneNumbers, tenantName: tenants.name }).from(phoneNumbers).leftJoin(tenants, eq(tenants.id, phoneNumbers.tenantId)).where(where).orderBy(desc(phoneNumbers.createdAt));
  const items = rows.map((r) => ({ ...r.n, tenantName: r.tenantName }));
  res.json({ items, summary: { total: items.length, assigned: items.filter((i) => i.status === 'assigned').length, available: items.filter((i) => i.status === 'available').length, monthlyCostMinor: items.filter((i) => i.status !== 'released').reduce((a, i) => a + i.monthlyCostMinor, 0) } });
});

adminRouter.post('/admin/phone-numbers', superOnly, async (req, res) => {
  const input = parse(adminNumberSchema, req.body);
  const [dup] = await db.select({ id: phoneNumbers.id }).from(phoneNumbers).where(eq(phoneNumbers.numberE164, input.numberE164));
  if (dup) throw conflict('Number already in inventory');
  const [p] = await db.insert(phoneNumbers).values({ ...input, friendlyName: input.friendlyName ?? input.numberE164, status: 'available' }).returning();
  await audit(req, 'admin.number_added', { type: 'phone_number', id: p!.id, tenantId: null }, { number: p!.numberE164 });
  res.status(201).json(p);
});

adminRouter.post('/admin/phone-numbers/:id/assign', superOnly, async (req, res) => {
  const input = parse(adminAssignNumberSchema, req.body);
  const [p] = await db.select().from(phoneNumbers).where(eq(phoneNumbers.id, String(req.params.id)));
  if (!p) throw notFound('Phone number');
  const [updated] = await db
    .update(phoneNumbers)
    .set({ tenantId: input.tenantId, status: input.tenantId ? 'assigned' : 'available', inboundAgentId: null, assignedAt: input.tenantId ? new Date() : null, updatedAt: new Date() })
    .where(eq(phoneNumbers.id, p.id))
    .returning();
  await audit(req, input.tenantId ? 'admin.number_assigned' : 'admin.number_unassigned', { type: 'phone_number', id: p.id, tenantId: input.tenantId }, { from: p.tenantId, to: input.tenantId, reason: input.reason });
  res.json(updated);
});

// ---------------------------------------------------------------- Global calls & queue
adminRouter.get('/admin/calls', async (req, res) => {
  const { page, pageSize, offset } = pagination(req.query);
  const where = and(req.query.status ? eq(calls.status, String(req.query.status)) : undefined, req.query.active === 'true' ? sql`${calls.status} NOT IN (${sql.join(TERMINAL_CALL_STATUSES.map((s) => sql`${s}`), sql`, `)})` : undefined);
  const [total] = await db.select({ n }).from(calls).where(where);
  const rows = await db
    .select({ id: calls.id, tenantName: tenants.name, campaignName: campaigns.name, agentName: agents.name, status: calls.status, disposition: calls.disposition, provider: calls.provider, direction: calls.direction, toNumber: calls.toNumber, durationSec: calls.durationSec, failureReason: calls.failureReason, createdAt: calls.createdAt })
    .from(calls)
    .innerJoin(tenants, eq(tenants.id, calls.tenantId))
    .leftJoin(campaigns, eq(campaigns.id, calls.campaignId))
    .leftJoin(agents, eq(agents.id, calls.agentId))
    .where(where)
    .orderBy(desc(calls.createdAt))
    .limit(pageSize)
    .offset(offset);
  // Phone numbers are masked for platform staff (least-privilege).
  res.json(paged(rows.map((r) => ({ ...r, toNumber: maskPhone(r.toNumber) })), total?.n ?? 0, page, pageSize));
});

adminRouter.get('/admin/queue', async (req, res) => {
  const { page, pageSize, offset } = pagination(req.query);
  const stats = await db.select({ queue: jobs.queue, status: jobs.status, n }).from(jobs).groupBy(jobs.queue, jobs.status);
  const where = and(req.query.status ? eq(jobs.status, String(req.query.status)) : undefined, req.query.queue ? eq(jobs.queue, String(req.query.queue)) : undefined);
  const [total] = await db.select({ n }).from(jobs).where(where);
  const items = await db
    .select({ id: jobs.id, queue: jobs.queue, name: jobs.name, status: jobs.status, attempts: jobs.attempts, maxAttempts: jobs.maxAttempts, runAt: jobs.runAt, lastError: jobs.lastError, tenantId: jobs.tenantId, tenantName: tenants.name, createdAt: jobs.createdAt, completedAt: jobs.completedAt, data: jobs.data })
    .from(jobs)
    .leftJoin(tenants, eq(tenants.id, jobs.tenantId))
    .where(where)
    .orderBy(desc(jobs.createdAt))
    .limit(pageSize)
    .offset(offset);
  const [campaignQueue] = await db.select({ pending: sql<number>`count(*) filter (where status in ('pending','queued','retry_scheduled'))::int`, inProgress: sql<number>`count(*) filter (where status = 'in_progress')::int` }).from(sql`campaign_contacts`);
  res.json({ ...paged(items, total?.n ?? 0, page, pageSize), stats, campaignQueue });
});

adminRouter.post('/admin/queue/:id/retry', superOnly, async (req, res) => {
  const [j] = await db.update(jobs).set({ status: 'pending', runAt: new Date(), attempts: 0, lastError: null }).where(and(eq(jobs.id, String(req.params.id)), inArray(jobs.status, ['failed', 'dead']))).returning();
  if (!j) throw badRequest('Only failed jobs can be retried');
  await audit(req, 'admin.job_retried', { type: 'job', id: j.id, tenantId: j.tenantId }, { name: j.name });
  res.json({ ok: true });
});

adminRouter.post('/admin/queue/retry-failed', superOnly, async (req, res) => {
  const rows = await db.update(jobs).set({ status: 'pending', runAt: new Date(), attempts: 0, lastError: null }).where(eq(jobs.status, 'failed')).returning({ id: jobs.id });
  await audit(req, 'admin.jobs_retried', { type: 'job', id: null, tenantId: null }, { count: rows.length });
  res.json({ ok: true, count: rows.length });
});

adminRouter.delete('/admin/queue/:id', superOnly, async (req, res) => {
  const [j] = await db.update(jobs).set({ status: 'dead' }).where(and(eq(jobs.id, String(req.params.id)), eq(jobs.status, 'failed'))).returning();
  if (!j) throw badRequest('Only failed jobs can be discarded');
  await audit(req, 'admin.job_discarded', { type: 'job', id: j.id, tenantId: j.tenantId });
  res.json({ ok: true });
});

adminRouter.get('/admin/webhook-deliveries', async (req, res) => {
  const { page, pageSize, offset } = pagination(req.query);
  const where = req.query.status ? eq(webhookDeliveries.status, String(req.query.status)) : undefined;
  const [total] = await db.select({ n }).from(webhookDeliveries).where(where);
  const items = await db
    .select({ id: webhookDeliveries.id, tenantName: tenants.name, url: webhookEndpoints.url, eventType: webhookDeliveries.eventType, status: webhookDeliveries.status, attemptCount: webhookDeliveries.attemptCount, responseStatus: webhookDeliveries.responseStatus, error: webhookDeliveries.error, createdAt: webhookDeliveries.createdAt, lastAttemptAt: webhookDeliveries.lastAttemptAt })
    .from(webhookDeliveries)
    .innerJoin(tenants, eq(tenants.id, webhookDeliveries.tenantId))
    .innerJoin(webhookEndpoints, eq(webhookEndpoints.id, webhookDeliveries.endpointId))
    .where(where)
    .orderBy(desc(webhookDeliveries.createdAt))
    .limit(pageSize)
    .offset(offset);
  res.json(paged(items, total?.n ?? 0, page, pageSize));
});

// ---------------------------------------------------------------- Usage & cost
adminRouter.get('/admin/usage', async (req, res) => {
  const days = Math.min(365, Math.max(1, Number(req.query.days ?? 30)));
  const since = new Date(Date.now() - days * 86_400_000);
  const byTenant = await db
    .select({
      tenantId: tenants.id,
      name: tenants.name,
      calls: sql<number>`count(${calls.id})::int`,
      minutes: sql<number>`coalesce(sum(ceil(${calls.billableSec}::numeric / 60)), 0)::int`,
      credits: sql<number>`coalesce(sum(${calls.creditsCharged}), 0)::int`,
      providerCost: sql<number>`coalesce(sum(${calls.providerCostMinor}), 0)::int`,
    })
    .from(tenants)
    .leftJoin(calls, and(eq(calls.tenantId, tenants.id), gte(calls.createdAt, since)))
    .groupBy(tenants.id)
    .orderBy(desc(sql`count(${calls.id})`));
  const revenueRows = await db.select({ tenantId: payments.tenantId, revenue: sql<number>`sum(${payments.amount})::int` }).from(payments).where(and(eq(payments.status, 'paid'), gte(payments.paidAt, since))).groupBy(payments.tenantId);
  const byProvider = await db
    .select({ provider: providerUsage.provider, usageType: providerUsage.usageType, quantity: sql<number>`sum(${providerUsage.quantity})::float`, cost: sql<number>`sum(${providerUsage.costMinor})::int` })
    .from(providerUsage)
    .where(gte(providerUsage.createdAt, since))
    .groupBy(providerUsage.provider, providerUsage.usageType);
  const daily = await db
    .select({ date: sql<string>`to_char(date_trunc('day', ${calls.createdAt}), 'YYYY-MM-DD')`, minutes: sql<number>`coalesce(sum(ceil(${calls.billableSec}::numeric / 60)), 0)::int`, cost: sql<number>`coalesce(sum(${calls.providerCostMinor}), 0)::int`, credits: sql<number>`coalesce(sum(${calls.creditsCharged}), 0)::int` })
    .from(calls)
    .where(gte(calls.createdAt, since))
    .groupBy(sql`1`)
    .orderBy(sql`1`);
  res.json({ days, byTenant: byTenant.map((t) => ({ ...t, revenue: revenueRows.find((r) => r.tenantId === t.tenantId)?.revenue ?? 0 })), byProvider, daily });
});

// ---------------------------------------------------------------- Announcements
adminRouter.get('/admin/announcements', async (_req, res) => {
  res.json({ items: await db.select().from(announcements).orderBy(desc(announcements.createdAt)) });
});
const announcementCreateSchema = announcementSchema.extend(announcementTargetingSchema.shape);
const escapeHtml = (s: string) => s.replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[c]!);

adminRouter.post('/admin/announcements', superOnly, async (req, res) => {
  const input = parse(announcementCreateSchema, req.body);
  if (input.planIds.length) {
    const found = await db.select({ id: plans.id }).from(plans).where(inArray(plans.id, input.planIds));
    if (found.length !== new Set(input.planIds).size) throw badRequest('Unknown plan in audience');
  }
  const audience = encodeAudience(input.audience, input.planIds, input.tenantStatuses);
  const [a] = await db
    .insert(announcements)
    .values({ title: input.title, body: input.body, level: input.level, audience, startsAt: input.startsAt ? new Date(input.startsAt) : null, endsAt: input.endsAt ? new Date(input.endsAt) : null, createdBy: req.auth!.userId })
    .returning();
  // Fan out as in-app notifications (bell) to every targeted workspace.
  const statuses = input.tenantStatuses.length ? [...input.tenantStatuses] : ['active', 'trial', 'past_due'];
  const targets = await db
    .select({ id: tenants.id })
    .from(tenants)
    .where(and(inArray(tenants.status, statuses), input.planIds.length ? inArray(tenants.planId, input.planIds) : undefined));
  const level = input.level === 'warning' ? 'warning' : input.level === 'success' ? 'success' : 'info';
  const ids = targets.map((t) => t.id);
  const members = ids.length
    ? await db
        .select({ tenantId: tenantMembers.tenantId, userId: tenantMembers.userId, role: tenantMembers.role, email: users.email, name: users.name })
        .from(tenantMembers)
        .innerJoin(users, eq(users.id, tenantMembers.userId))
        .where(and(inArray(tenantMembers.tenantId, ids), eq(tenantMembers.status, 'active'), eq(users.status, 'active'), input.audience === 'owners' ? eq(tenantMembers.role, 'owner') : undefined))
    : [];
  for (const t of targets) {
    if (input.audience === 'owners') {
      // Owner-only: one personal notification per owner (other members never see it).
      for (const m of members.filter((x) => x.tenantId === t.id)) await notify({ tenantId: t.id, userId: m.userId, type: 'announcement', level, title: input.title, body: input.body.slice(0, 400), dedupeKey: `ann:${a!.id}:${t.id}:${m.userId}` });
    } else {
      await notify({ tenantId: t.id, type: 'announcement', level, title: input.title, body: input.body.slice(0, 400), dedupeKey: `ann:${a!.id}:${t.id}` });
    }
  }
  await db.update(notifications).set({ announcementId: a!.id }).where(sql`${notifications.dedupeKey} like ${`ann:${a!.id}:%`}`);
  // Optional email copy, sent in the background (deduplicated by address, capped).
  const emails = input.sendEmail ? [...new Map(members.map((m) => [m.email.toLowerCase(), m])).values()].slice(0, 5000) : [];
  if (emails.length) {
    const html = `<p>${escapeHtml(input.body).replace(/\n/g, '<br>')}</p>`;
    void (async () => {
      for (const m of emails) await sendEmail(m.email, input.title, input.title, html, { label: 'Open dashboard', url: `${config.APP_URL}/app` }).catch(() => undefined);
    })();
  }
  await audit(req, 'admin.announcement_sent', { type: 'announcement', id: a!.id, tenantId: null }, { audience, recipients: targets.length, emailed: emails.length });
  res.status(201).json({ ...a, recipients: targets.length, emailed: emails.length });
});
adminRouter.delete('/admin/announcements/:id', superOnly, async (req, res) => {
  const [a] = await db.delete(announcements).where(eq(announcements.id, String(req.params.id))).returning({ id: announcements.id, title: announcements.title });
  if (!a) throw notFound('Announcement');
  await audit(req, 'admin.announcement_deleted', { type: 'announcement', id: a.id, tenantId: null }, { title: a.title });
  res.json({ ok: true });
});

// ---------------------------------------------------------------- Audit, settings, support
adminRouter.get('/admin/audit-logs', async (req, res) => {
  const { page, pageSize, offset } = pagination(req.query);
  const where = and(req.query.tenantId ? eq(auditLogs.tenantId, String(req.query.tenantId)) : undefined, req.query.action ? ilike(auditLogs.action, `%${req.query.action}%`) : undefined, req.query.actor ? ilike(auditLogs.actorEmail, `%${req.query.actor}%`) : undefined);
  const [total] = await db.select({ n }).from(auditLogs).where(where);
  const items = await db.select({ log: auditLogs, tenantName: tenants.name }).from(auditLogs).leftJoin(tenants, eq(tenants.id, auditLogs.tenantId)).where(where).orderBy(desc(auditLogs.createdAt)).limit(pageSize).offset(offset);
  res.json(paged(items.map((i) => ({ ...i.log, tenantName: i.tenantName })), total?.n ?? 0, page, pageSize));
});

adminRouter.get('/admin/settings', async (_req, res) => {
  res.json({ settings: await getSettings(true), defaults: SETTINGS_DEFAULTS });
});

/**
 * Zod-validated settings (branding, seo, moderation, i18n): the patch is merged over the current
 * value and the full result re-validated, so partial updates can never leave invalid state.
 */
async function saveSchemaSetting(req: Request, key: keyof typeof SETTING_SCHEMAS, body: unknown) {
  const current = (await getSettings(true))[key] as Record<string, unknown>;
  // Only known fields are taken from the body (no .partial(): it would re-apply defaults to omitted keys).
  const shape = (SETTING_SCHEMAS[key] as z.ZodObject<any>).shape as Record<string, unknown>;
  const raw = body && typeof body === 'object' && !Array.isArray(body) ? (body as Record<string, unknown>) : {};
  const patch = Object.fromEntries(Object.entries(raw).filter(([k]) => k in shape));
  let next = parse(SETTING_SCHEMAS[key], { ...current, ...patch }) as Record<string, unknown>;
  if (key === 'i18n') {
    const v = next as z.infer<typeof i18nSettingsSchema>;
    const codes = v.languages.map((l) => l.code);
    if (new Set(codes).size !== codes.length) throw badRequest('Each language code may appear only once');
    const en = v.languages.find((l) => l.code === 'en');
    if (!en || !en.enabled) throw badRequest('English is the fallback language and must stay enabled');
    if (!v.languages.some((l) => l.code === v.defaultLocale && l.enabled)) throw badRequest('The default language must be one of the enabled languages');
  }
  if (key === 'branding') {
    const email = String(next.supportEmail ?? '');
    if (email && !z.string().email().safeParse(email).success) throw badRequest('supportEmail: enter a valid email address');
    // Keep the legacy field used by older readers in sync.
    next = { ...next, platformName: next.appName };
  }
  if (key === 'moderation') next = { ...next, bannedWords: [...new Set(next.bannedWords as string[])].sort() };
  const saved = await updateSetting(key, next as any, req.auth!.userId!);
  if (key === 'seo' || key === 'branding') invalidateSeoCache();
  await audit(req, 'admin.settings_updated', { type: 'setting', id: key, tenantId: null }, { fields: Object.keys(patch), ...(key === 'moderation' ? { words: (next.bannedWords as string[]).length, mode: next.mode } : {}) });
  return saved;
}

adminRouter.patch('/admin/settings/:key', superOnly, async (req, res) => {
  const key = req.params.key as SettingKey;
  if (!(key in SETTINGS_DEFAULTS)) throw notFound('Setting');
  if (key in SETTING_SCHEMAS) {
    const next = await saveSchemaSetting(req, key as keyof typeof SETTING_SCHEMAS, req.body ?? {});
    return res.json(next);
  }
  const defaults = SETTINGS_DEFAULTS[key] as Record<string, unknown>;
  const value: Record<string, unknown> = {};
  for (const [k, v] of Object.entries((req.body ?? {}) as Record<string, unknown>)) {
    if (!(k in defaults)) continue;
    if (typeof defaults[k] !== typeof v) throw badRequest(`Setting ${key}.${k} must be a ${typeof defaults[k]}`);
    value[k] = v;
  }
  const next = await updateSetting(key, value as any, req.auth!.userId!);
  await audit(req, 'admin.settings_updated', { type: 'setting', id: key, tenantId: null }, { value });
  res.json(next);
});

adminRouter.post('/admin/support-sessions', async (req, res) => {
  const input = parse(supportSessionSchema, req.body);
  const [t] = await db.select({ id: tenants.id, name: tenants.name }).from(tenants).where(eq(tenants.id, input.tenantId));
  if (!t) throw notFound('Tenant');
  const [g] = await db.insert(supportGrants).values({ adminUserId: req.auth!.userId!, tenantId: t.id, reason: input.reason, expiresAt: new Date(Date.now() + input.minutes * 60_000) }).returning();
  await audit(req, 'admin.support_session_started', { type: 'support_grant', id: g!.id, tenantId: t.id }, { reason: input.reason, minutes: input.minutes });
  await notify({ tenantId: t.id, type: 'support_access', level: 'info', title: 'Platform support accessed your workspace', body: `Read-only access for ${input.minutes} minutes. Reason: ${input.reason}` });
  res.status(201).json({ ...g, tenantName: t.name });
});

adminRouter.get('/admin/support-sessions', async (req, res) => {
  const rows = await db
    .select({ grant: supportGrants, tenantName: tenants.name, adminEmail: users.email })
    .from(supportGrants)
    .innerJoin(tenants, eq(tenants.id, supportGrants.tenantId))
    .innerJoin(users, eq(users.id, supportGrants.adminUserId))
    .orderBy(desc(supportGrants.createdAt))
    .limit(50);
  res.json({ items: rows.map((r) => ({ ...r.grant, tenantName: r.tenantName, adminEmail: r.adminEmail, active: !r.grant.revokedAt && r.grant.expiresAt > new Date() })) });
});

adminRouter.delete('/admin/support-sessions/:id', async (req, res) => {
  const [g] = await db.update(supportGrants).set({ revokedAt: new Date() }).where(and(eq(supportGrants.id, String(req.params.id)), eq(supportGrants.adminUserId, req.auth!.userId!))).returning();
  if (!g) throw notFound('Support session');
  await audit(req, 'admin.support_session_ended', { type: 'support_grant', id: g.id, tenantId: g.tenantId });
  res.json({ ok: true });
});

adminRouter.get('/admin/email-outbox', async (_req, res) => {
  res.json({ items: await db.select({ id: emailOutbox.id, to: emailOutbox.to, subject: emailOutbox.subject, status: emailOutbox.status, error: emailOutbox.error, createdAt: emailOutbox.createdAt }).from(emailOutbox).orderBy(desc(emailOutbox.createdAt)).limit(100) });
});

// ---------------------------------------------------------------- Plugins (built-in feature modules)
adminRouter.get('/admin/plugins', async (_req, res) => {
  res.json({ items: await listPlugins() });
});

adminRouter.patch('/admin/plugins/:key', superOnly, async (req, res) => {
  const key = String(req.params.key);
  if (!(PLUGIN_KEYS as readonly string[]).includes(key)) throw notFound('Plugin');
  const input = parse(pluginUpdateSchema, req.body ?? {});
  if (input.enabled === undefined && input.config === undefined) throw badRequest('Nothing to update');
  const row = await updatePlugin(key as PluginKey, input);
  if (!row) throw notFound('Plugin');
  await audit(req, input.enabled === undefined ? 'admin.plugin_configured' : input.enabled ? 'admin.plugin_enabled' : 'admin.plugin_disabled', { type: 'plugin', id: key, tenantId: null }, { enabled: input.enabled, configKeys: input.config ? Object.keys(input.config) : undefined });
  res.json(row);
});

// ---------------------------------------------------------------- Moderation, SEO & branding
const moderationTestSchema = z.object({ text: z.string().max(10_000), bannedWords: z.array(z.string().trim().toLowerCase().min(2).max(60)).max(1000).optional() });

/** Dry-run the matcher (optionally with an unsaved word list). Read-only, so support staff may use it. */
adminRouter.post('/admin/moderation/test', async (req, res) => {
  const input = parse(moderationTestSchema, req.body ?? {});
  const words = input.bannedWords ?? (await getSettings()).moderation.bannedWords;
  const c = compileBannedWords(words);
  res.json({ matches: matchBannedWords(c, [input.text]), masked: maskWith(c, input.text) });
});

/** What crawlers see (robots.txt / sitemap.xml) with the saved settings. */
adminRouter.get('/admin/seo/preview', async (_req, res) => {
  const s = await getSettings(true);
  res.json({ robots: renderRobots(s), sitemap: renderSitemap(s, new Date()), servedAtRoot: config.SERVE_WEB });
});

const brandingUpload = multer({ storage: multer.memoryStorage(), limits: { fileSize: BRANDING_MAX_BYTES, files: 1, fields: 5 } });
function brandingFile(req: Request, res: Response, next: NextFunction) {
  brandingUpload.single('file')(req, res, (err: unknown) => {
    if (!err) return next();
    const e = err as { code?: string; message?: string };
    if (e.code === 'LIMIT_FILE_SIZE') return next(new AppError(413, 'too_large', 'Branding images must be 1 MB or smaller'));
    next(badRequest(e.message ?? 'Upload failed'));
  });
}

for (const kind of ['logo', 'favicon'] as const) {
  adminRouter.post(`/admin/branding/${kind}`, superOnly, brandingFile, async (req, res) => {
    const stored = await storeBrandingAsset(kind, req.file ? { buffer: req.file.buffer, size: req.file.size } : undefined);
    const branding = await saveSchemaSetting(req, 'branding', kind === 'logo' ? { logoUrl: stored.url } : { faviconUrl: stored.url });
    await audit(req, `admin.branding_${kind}_uploaded`, { type: 'setting', id: 'branding', tenantId: null }, { mimeType: stored.mimeType, sizeBytes: stored.sizeBytes, url: stored.url });
    res.status(201).json({ url: stored.url, branding });
  });
}

// ---------------------------------------------------------------- Languages & translations
adminRouter.get('/admin/i18n', async (_req, res) => {
  const s = await getSettings(true);
  const stats = await translationStats();
  const total = BASE_MESSAGE_KEYS.length;
  res.json({
    settings: s.i18n,
    baseKeyCount: total,
    languages: s.i18n.languages.map((l) => ({ ...l, isDefault: l.code === s.i18n.defaultLocale, ...(l.code === 'en' ? { translated: total, total, completion: 1 } : (stats[l.code] ?? { translated: 0, total, completion: 0 })) })),
  });
});

async function knownLocale(raw: unknown): Promise<string> {
  const locale = String(raw);
  if (!LOCALE_CODE_RE.test(locale)) throw badRequest('Invalid locale code');
  const s = await getSettings();
  if (!s.i18n.languages.some((l) => l.code === locale)) throw notFound('Language');
  return locale;
}

adminRouter.get('/admin/translations/:locale', async (req, res) => {
  const locale = await knownLocale(req.params.locale);
  res.json({ locale, items: await localeEntries(locale) });
});

adminRouter.patch('/admin/translations/:locale', superOnly, async (req, res) => {
  const locale = await knownLocale(req.params.locale);
  const input = parse(translationsUpsertSchema, req.body ?? {});
  const result = await writeTranslations(locale, input.entries);
  await audit(req, 'admin.translations_updated', { type: 'translation', id: locale, tenantId: null }, { ...result, keys: Object.keys(input.entries).slice(0, 50) });
  res.json({ ok: true, ...result });
});

adminRouter.post('/admin/translations/:locale/import', superOnly, async (req, res) => {
  const locale = await knownLocale(req.params.locale);
  const input = parse(translationsImportSchema, req.body ?? {});
  const result = await writeTranslations(locale, input.messages, input.replace);
  await audit(req, 'admin.translations_imported', { type: 'translation', id: locale, tenantId: null }, { ...result, replace: input.replace });
  res.json({ ok: true, ...result });
});

adminRouter.get('/admin/translations/:locale/export', async (req, res) => {
  const locale = await knownLocale(req.params.locale);
  const items = await localeEntries(locale);
  const messages = Object.fromEntries(items.filter((i) => i.value !== null).map((i) => [i.key, i.value as string]));
  res.setHeader('content-disposition', `attachment; filename="translations-${locale}.json"`);
  res.json({ locale, messages });
});

// ---------------------------------------------------------------- System-wide live calls & queue health
const activeCall = sql`${calls.status} NOT IN (${sql.join(TERMINAL_CALL_STATUSES.map((s) => sql`${s}`), sql`, `)})`;

adminRouter.get('/admin/live-calls', async (_req, res) => {
  const items = await db
    .select({
      id: calls.id,
      tenantId: calls.tenantId,
      tenantName: tenants.name,
      agentName: agents.name,
      campaignName: campaigns.name,
      direction: calls.direction,
      channel: calls.channel,
      engine: calls.engine,
      status: calls.status,
      provider: calls.provider,
      isTest: calls.isTest,
      toNumber: calls.toNumber,
      fromNumber: calls.fromNumber,
      startedAt: calls.startedAt,
      answeredAt: calls.answeredAt,
      createdAt: calls.createdAt,
      updatedAt: calls.updatedAt,
    })
    .from(calls)
    .innerJoin(tenants, eq(tenants.id, calls.tenantId))
    .leftJoin(agents, eq(agents.id, calls.agentId))
    .leftJoin(campaigns, eq(campaigns.id, calls.campaignId))
    .where(activeCall)
    .orderBy(desc(calls.createdAt))
    .limit(200);
  const perTenantRows = await db
    .select({ tenantId: tenants.id, tenantName: tenants.name, tenantStatus: tenants.status, planName: plans.name, limits: plans.limits, active: n })
    .from(calls)
    .innerJoin(tenants, eq(tenants.id, calls.tenantId))
    .leftJoin(plans, eq(plans.id, tenants.planId))
    .where(activeCall)
    .groupBy(tenants.id, plans.id)
    .orderBy(desc(n));
  const s = await getSettings();
  const [total] = await db.select({ n }).from(calls).where(activeCall);
  res.json({
    serverTime: new Date().toISOString(),
    // Phone numbers are masked for platform staff (least-privilege).
    items: items.map((c) => ({ ...c, toNumber: maskPhone(c.toNumber), fromNumber: maskPhone(c.fromNumber) })),
    perTenant: perTenantRows.map((r) => {
      const limit = Number((r.limits as Record<string, number> | null)?.concurrentCalls ?? 2);
      return { tenantId: r.tenantId, tenantName: r.tenantName, tenantStatus: r.tenantStatus, planName: r.planName, active: r.active, limit, utilization: limit ? r.active / limit : 0, overLimit: r.active > limit };
    }),
    global: { active: total?.n ?? 0, limit: s.limits.globalMaxConcurrentCalls },
  });
});

const STALLED_LOCK_MIN = 5;
const OVERDUE_MIN = 10;
const STUCK_CALL_MIN = 30;

adminRouter.get('/admin/queue/stats', async (_req, res) => {
  const now = new Date();
  const lockCutoff = new Date(now.getTime() - STALLED_LOCK_MIN * 60_000);
  const overdueCutoff = new Date(now.getTime() - OVERDUE_MIN * 60_000);
  const callCutoff = new Date(now.getTime() - STUCK_CALL_MIN * 60_000);
  const dayAgo = new Date(now.getTime() - 86_400_000);
  const byQueue = await db
    .select({
      queue: jobs.queue,
      pending: sql<number>`count(*) filter (where ${jobs.status} = 'pending')::int`,
      ready: sql<number>`count(*) filter (where ${jobs.status} = 'pending' and ${jobs.runAt} <= ${now})::int`,
      scheduled: sql<number>`count(*) filter (where ${jobs.status} = 'pending' and ${jobs.runAt} > ${now})::int`,
      running: sql<number>`count(*) filter (where ${jobs.status} = 'running')::int`,
      failed: sql<number>`count(*) filter (where ${jobs.status} = 'failed')::int`,
      dead: sql<number>`count(*) filter (where ${jobs.status} = 'dead')::int`,
      completed24h: sql<number>`count(*) filter (where ${jobs.status} = 'completed' and ${jobs.completedAt} >= ${dayAgo})::int`,
      oldestReadyAt: sql<string | null>`min(${jobs.runAt}) filter (where ${jobs.status} = 'pending' and ${jobs.runAt} <= ${now})`,
    })
    .from(jobs)
    .groupBy(jobs.queue)
    .orderBy(asc(jobs.queue));
  const stuckJobs = await db
    .select({ id: jobs.id, queue: jobs.queue, name: jobs.name, status: jobs.status, attempts: jobs.attempts, maxAttempts: jobs.maxAttempts, runAt: jobs.runAt, lockedAt: jobs.lockedAt, lockedBy: jobs.lockedBy, lastError: jobs.lastError, tenantName: tenants.name })
    .from(jobs)
    .leftJoin(tenants, eq(tenants.id, jobs.tenantId))
    .where(or(and(eq(jobs.status, 'running'), sql`${jobs.lockedAt} < ${lockCutoff}`), and(eq(jobs.status, 'pending'), sql`${jobs.runAt} < ${overdueCutoff}`)))
    .orderBy(asc(jobs.runAt))
    .limit(50);
  const stuckCalls = await db
    .select({ id: calls.id, tenantName: tenants.name, status: calls.status, provider: calls.provider, channel: calls.channel, createdAt: calls.createdAt, updatedAt: calls.updatedAt })
    .from(calls)
    .innerJoin(tenants, eq(tenants.id, calls.tenantId))
    .where(and(activeCall, sql`${calls.updatedAt} < ${callCutoff}`))
    .orderBy(asc(calls.updatedAt))
    .limit(50);
  const [worker] = await db.select({ lastCompletedAt: sql<string | null>`max(${jobs.completedAt})` }).from(jobs);
  const [campaignQueue] = await db.select({ pending: sql<number>`count(*) filter (where status in ('pending','queued','retry_scheduled'))::int`, inProgress: sql<number>`count(*) filter (where status = 'in_progress')::int` }).from(sql`campaign_contacts`);
  res.json({
    serverTime: now.toISOString(),
    thresholds: { stalledLockMinutes: STALLED_LOCK_MIN, overdueMinutes: OVERDUE_MIN, stuckCallMinutes: STUCK_CALL_MIN },
    byQueue,
    stuckJobs: stuckJobs.map((j) => ({ ...j, reason: j.status === 'running' ? 'stalled_lock' : 'overdue' })),
    stuckCalls,
    worker: { lastCompletedAt: worker?.lastCompletedAt ?? null, inProcess: config.runWorkerInProcess },
    campaignQueue,
  });
});
