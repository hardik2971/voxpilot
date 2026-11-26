import { and, asc, eq, isNull, or } from 'drizzle-orm';
import { config } from '../config';
import { db } from '../db/client';
import { providerAccounts } from '../db/schema';
import { decryptJson } from '../lib/crypto';

export type ResolvedCredential = {
  source: 'tenant' | 'platform' | 'env';
  accountId: string | null;
  mode: string;
  secrets: Record<string, string>;
  publicConfig: Record<string, string>;
};

const ENV_FALLBACK: Record<string, () => Record<string, string> | null> = {
  twilio: () => (config.TWILIO_ACCOUNT_SID && config.TWILIO_AUTH_TOKEN ? { accountSid: config.TWILIO_ACCOUNT_SID, authToken: config.TWILIO_AUTH_TOKEN, defaultFrom: config.TWILIO_DEFAULT_FROM_NUMBER } : null),
  plivo: () => (config.PLIVO_AUTH_ID && config.PLIVO_AUTH_TOKEN ? { authId: config.PLIVO_AUTH_ID, authToken: config.PLIVO_AUTH_TOKEN } : null),
  elevenlabs: () => (config.ELEVENLABS_API_KEY ? { apiKey: config.ELEVENLABS_API_KEY } : null),
  openai: () => (config.OPENAI_API_KEY ? { apiKey: config.OPENAI_API_KEY } : null),
  stripe: () => (config.STRIPE_SECRET_KEY ? { secretKey: config.STRIPE_SECRET_KEY, webhookSecret: config.STRIPE_WEBHOOK_SECRET } : null),
  razorpay: () => (config.RAZORPAY_KEY_ID && config.RAZORPAY_KEY_SECRET ? { keyId: config.RAZORPAY_KEY_ID, keySecret: config.RAZORPAY_KEY_SECRET, webhookSecret: config.RAZORPAY_WEBHOOK_SECRET } : null),
  paypal: () => (config.PAYPAL_CLIENT_ID && config.PAYPAL_CLIENT_SECRET ? { clientId: config.PAYPAL_CLIENT_ID, clientSecret: config.PAYPAL_CLIENT_SECRET, webhookId: process.env.PAYPAL_WEBHOOK_ID ?? '' } : null),
};

/**
 * Credential resolution order: tenant-owned account → platform account (Super Admin) → .env.
 * Secrets never leave the server.
 */
export async function resolveCredential(provider: string, tenantId?: string | null): Promise<ResolvedCredential | null> {
  const rows = await db
    .select()
    .from(providerAccounts)
    .where(
      and(
        eq(providerAccounts.provider, provider),
        eq(providerAccounts.status, 'active'),
        tenantId ? or(eq(providerAccounts.tenantId, tenantId), isNull(providerAccounts.tenantId)) : isNull(providerAccounts.tenantId),
      ),
    )
    .orderBy(asc(providerAccounts.currentLoad), asc(providerAccounts.usageCount));
  const tenantRow = rows.find((r) => r.tenantId === tenantId && tenantId);
  const row = tenantRow ?? rows.find((r) => !r.tenantId);
  if (row) {
    try {
      return { source: row.tenantId ? 'tenant' : 'platform', accountId: row.id, mode: row.mode, secrets: decryptJson(row.encryptedSecret), publicConfig: row.publicConfig };
    } catch {
      return null;
    }
  }
  const env = ENV_FALLBACK[provider]?.();
  // PayPal env credentials follow PAYPAL_ENV (sandbox by default); other providers infer test/live from the key itself.
  const mode = provider === 'paypal' && config.PAYPAL_ENV !== 'live' ? 'sandbox' : 'live';
  return env ? { source: 'env', accountId: null, mode, secrets: env, publicConfig: {} } : null;
}
