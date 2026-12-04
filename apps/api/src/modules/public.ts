import { Router } from 'express';
import { and, asc, eq } from 'drizzle-orm';
import { z } from 'zod';
import { config } from '../config';
import { db, pingDb } from '../db/client';
import { creditPackages, plans, users } from '../db/schema';
import { parse } from '../middleware/http';
import { notify } from '../services/notifications';
import { sendEmail } from '../services/email';
import { getSettings } from '../services/settings';
import { enabledPluginKeys } from '../services/plugins';
import { getLocaleBundle, isLocaleCode } from '../services/i18n';
import { readBrandingAsset } from '../services/branding';
import { badRequest } from '../lib/errors';
import { openApiDocument } from './openapi';

export const publicRouter = Router();

/**
 * One-click demo logins for the sign-in screens (web + mobile), only when DEMO_MODE is on.
 * The Super Admin login is never published in production, even on a demo site.
 */
function demoAccounts() {
  if (!config.demoMode) return [];
  const list = [{ role: 'owner', email: process.env.SEED_DEMO_EMAIL || 'demo@voxpilot.test', password: process.env.SEED_DEMO_PASSWORD || 'Demo@1234' }];
  if (!config.isProd) list.push({ role: 'super_admin', email: process.env.SEED_SUPERADMIN_EMAIL || 'superadmin@voxpilot.test', password: process.env.SEED_SUPERADMIN_PASSWORD || 'SuperAdmin@123' });
  return list;
}

publicRouter.get('/public/config', async (_req, res) => {
  const s = await getSettings();
  const b = s.branding;
  res.json({
    platformName: b.appName || b.platformName,
    supportEmail: b.supportEmail,
    signupEnabled: s.signup.enabled,
    trialCredits: s.signup.trialCredits,
    maintenance: s.maintenance,
    demoMode: config.demoMode,
    demoAccounts: demoAccounts(),
    sandboxPayments: config.sandboxPayments,
    featureFlags: s.featureFlags,
    branding: { appName: b.appName, tagline: b.tagline, primaryColor: b.primaryColor, accentColor: b.accentColor, logoUrl: b.logoUrl, faviconUrl: b.faviconUrl, supportEmail: b.supportEmail },
    seo: { siteTitle: s.seo.siteTitle, metaDescription: s.seo.metaDescription, keywords: s.seo.keywords, ogImageUrl: s.seo.ogImageUrl, canonicalUrl: s.seo.canonicalUrl, allowIndexing: s.seo.allowIndexing },
    i18n: { defaultLocale: s.i18n.defaultLocale, languages: s.i18n.languages.filter((l) => l.enabled).map((l) => ({ code: l.code, label: l.label, rtl: l.rtl })) },
    plugins: await enabledPluginKeys(),
  });
});

/** UI dictionary for a locale: base English merged with overrides (English fallback per key). */
publicRouter.get('/public/i18n/:locale', async (req, res) => {
  const locale = String(req.params.locale);
  if (!isLocaleCode(locale)) throw badRequest('Invalid locale code');
  const { body, etag } = await getLocaleBundle(locale);
  res.setHeader('etag', etag);
  res.setHeader('cache-control', 'public, max-age=60, must-revalidate');
  res.setHeader('vary', 'accept-encoding');
  if (req.get('if-none-match') === etag) return res.status(304).end();
  res.json(body);
});

/** Public branding assets (logo/favicon). Content-hashed names → immutable caching. */
publicRouter.get('/public/branding/:file', async (req, res) => {
  const asset = await readBrandingAsset(String(req.params.file));
  if (!asset) return res.status(404).json({ error: { code: 'not_found', message: 'File not found' } });
  res.setHeader('content-type', asset.mimeType);
  res.setHeader('cache-control', 'public, max-age=31536000, immutable');
  res.setHeader('x-content-type-options', 'nosniff');
  res.setHeader('cross-origin-resource-policy', 'cross-origin');
  // SVGs never run script even when opened directly.
  res.setHeader('content-security-policy', "default-src 'none'; style-src 'unsafe-inline'; img-src data:; sandbox");
  res.send(asset.data);
});

publicRouter.get('/public/plans', async (_req, res) => {
  res.json({
    plans: await db.select().from(plans).where(and(eq(plans.isActive, true), eq(plans.isPublic, true))).orderBy(asc(plans.sortOrder)),
    packages: await db.select().from(creditPackages).where(eq(creditPackages.isActive, true)).orderBy(asc(creditPackages.price)),
  });
});

const contactSchema = z.object({ name: z.string().trim().min(2).max(120), email: z.string().trim().email().max(254), company: z.string().trim().max(120).optional(), message: z.string().trim().min(10).max(4000) });

publicRouter.post('/public/contact', async (req, res) => {
  const input = parse(contactSchema, req.body);
  const s = await getSettings();
  await sendEmail(s.branding.supportEmail || config.SMTP_EMAIL_FROM, `Contact form: ${input.name}`, 'New contact request', `<p><b>${escapeHtml(input.name)}</b> (${escapeHtml(input.email)}) ${input.company ? `from ${escapeHtml(input.company)}` : ''}</p><p>${escapeHtml(input.message).replace(/\n/g, '<br>')}</p>`);
  const admins = await db.select({ id: users.id }).from(users).where(eq(users.platformRole, 'super_admin'));
  for (const a of admins) await notify({ tenantId: null, userId: a.id, type: 'contact', title: `Contact request from ${input.name}`, body: input.message.slice(0, 300) });
  res.json({ ok: true });
});

function escapeHtml(s: string) {
  return s.replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[c]!);
}

publicRouter.get('/openapi.json', (_req, res) => res.json(openApiDocument()));

export const healthRouter = Router();
healthRouter.get('/health/live', (_req, res) => res.json({ status: 'ok' }));
healthRouter.get('/health/ready', async (_req, res) => {
  const dbOk = await pingDb();
  res.status(dbOk ? 200 : 503).json({ status: dbOk ? 'ready' : 'degraded', database: dbOk ? 'ok' : 'unreachable', time: new Date().toISOString() });
});
