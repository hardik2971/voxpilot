import bcrypt from 'bcryptjs';
import { eq, sql } from 'drizzle-orm';
import { config } from '../../config';
import { logger } from '../../lib/logger';
import { db } from '../client';
import { creditPackages, plans, users } from '../schema';

export const DEFAULT_PLANS = [
  {
    name: 'Starter',
    slug: 'starter',
    description: 'Try AI calling with a small team.',
    priceMonthly: 0,
    priceYearly: 0,
    includedCredits: 100,
    trialDays: 14,
    limits: { agents: 2, campaigns: 3, contacts: 500, concurrentCalls: 2, phoneNumbers: 1, teamMembers: 2, knowledgeMb: 20 },
    features: ['2 AI voice agents', '500 contacts', '100 calling credits / month', 'Knowledge base (20 MB)', 'Call transcripts & AI summaries', 'Email support'],
    sortOrder: 1,
  },
  {
    name: 'Growth',
    slug: 'growth',
    description: 'For teams running campaigns every week.',
    priceMonthly: 4900,
    priceYearly: 49000,
    includedCredits: 1000,
    trialDays: 14,
    isFeatured: true,
    limits: { agents: 10, campaigns: 25, contacts: 10000, concurrentCalls: 10, phoneNumbers: 5, teamMembers: 10, knowledgeMb: 200 },
    features: ['10 AI voice agents', '10,000 contacts', '1,000 calling credits / month', '10 concurrent calls', 'Workflows & webhooks', 'Lead scoring & CRM pipeline', 'Priority support'],
    sortOrder: 2,
  },
  {
    name: 'Scale',
    slug: 'scale',
    description: 'High-volume calling with advanced controls.',
    priceMonthly: 19900,
    priceYearly: 199000,
    includedCredits: 5000,
    trialDays: 0,
    limits: { agents: -1, campaigns: -1, contacts: -1, concurrentCalls: 50, phoneNumbers: 25, teamMembers: 50, knowledgeMb: 2048 },
    features: ['Unlimited agents & campaigns', 'Unlimited contacts', '5,000 calling credits / month', '50 concurrent calls', 'Public API & signed webhooks', 'Advanced analytics & exports', 'Dedicated success manager'],
    sortOrder: 3,
  },
  {
    name: 'Enterprise',
    slug: 'enterprise',
    description: 'Custom volumes, security reviews and SLAs.',
    priceMonthly: 49900,
    priceYearly: 499000,
    includedCredits: 15000,
    trialDays: 0,
    limits: { agents: -1, campaigns: -1, contacts: -1, concurrentCalls: 200, phoneNumbers: 100, teamMembers: -1, knowledgeMb: 10240 },
    features: ['Everything in Scale', '15,000 calling credits / month', '200 concurrent calls', 'SSO & custom data retention', 'Security review & DPA', '99.9% uptime SLA'],
    sortOrder: 4,
  },
];

export const DEFAULT_PACKAGES = [
  { name: 'Boost', credits: 500, bonusCredits: 0, price: 2500 },
  { name: 'Pro Pack', credits: 2000, bonusCredits: 100, price: 9000 },
  { name: 'Business Pack', credits: 10000, bonusCredits: 1000, price: 40000 },
  { name: 'Enterprise Pack', credits: 50000, bonusCredits: 7500, price: 180000 },
];

export const SUPER_ADMIN = {
  email: process.env.SEED_SUPERADMIN_EMAIL || 'superadmin@voxpilot.test',
  password: process.env.SEED_SUPERADMIN_PASSWORD || 'SuperAdmin@123',
  name: 'Platform Admin',
};

/** Idempotent: plans, packages and the first Super Admin. Safe to run on every boot. */
export async function ensureBaseData() {
  const [{ n: planCount }] = (await db.select({ n: sql<number>`count(*)::int` }).from(plans)) as [{ n: number }];
  if (!planCount) {
    await db.insert(plans).values(DEFAULT_PLANS);
    logger.info('seeded default plans');
  }
  const [{ n: pkgCount }] = (await db.select({ n: sql<number>`count(*)::int` }).from(creditPackages)) as [{ n: number }];
  if (!pkgCount) await db.insert(creditPackages).values(DEFAULT_PACKAGES);

  const [admin] = await db.select({ id: users.id }).from(users).where(eq(users.platformRole, 'super_admin')).limit(1);
  if (!admin) {
    if (config.isProd && (!process.env.SEED_SUPERADMIN_PASSWORD || process.env.SEED_SUPERADMIN_PASSWORD === 'SuperAdmin@123')) {
      // Never create a production Super Admin with the publicly documented demo password.
      logger.warn('No Super Admin exists. Set SEED_SUPERADMIN_EMAIL and a strong SEED_SUPERADMIN_PASSWORD in .env (not the demo password), then restart the API.');
      return;
    }
    await db
      .insert(users)
      .values({ email: SUPER_ADMIN.email, name: SUPER_ADMIN.name, passwordHash: await bcrypt.hash(SUPER_ADMIN.password, 12), platformRole: 'super_admin', emailVerifiedAt: new Date() })
      .onConflictDoNothing();
    logger.info(`created Super Admin ${SUPER_ADMIN.email}`);
  }
}
