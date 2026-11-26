import { and, eq } from 'drizzle-orm';
import type { WhatsAppProviderName } from '@voxpilot/shared';
import { config } from '../../config';
import { db } from '../../db/client';
import { integrationConnections } from '../../db/schema';
import { decryptJson } from '../../lib/crypto';
import { resolveCredential } from '../credentials';
import { MetaWhatsAppProvider } from './meta';
import { SandboxWhatsAppProvider } from './sandbox';
import { TwilioWhatsAppProvider } from './twilio';
import { MessagingProviderError, type WhatsAppProvider } from './types';

export * from './types';

export type WhatsAppConnectionRow = typeof integrationConnections.$inferSelect;

/** Shape of integration_connections.config for provider = 'whatsapp'. */
export interface WhatsAppConnectionConfig {
  provider: WhatsAppProviderName;
  displayNumber?: string;
  phoneNumberId?: string;
  businessAccountId?: string;
  fromNumber?: string;
  verifyToken?: string;
  tokenHint?: string;
  hasAppSecret?: boolean;
}

export interface MetaSecrets {
  accessToken: string;
  appSecret?: string;
}

export const whatsappWebhookUrls = () => ({
  meta: `${config.webhookBaseUrl}/api/v1/webhooks/whatsapp/meta`,
  twilio: `${config.webhookBaseUrl}/api/v1/webhooks/whatsapp/twilio`,
});

export function connectionConfig(row: WhatsAppConnectionRow): WhatsAppConnectionConfig {
  return (row.config ?? { provider: 'sandbox' }) as WhatsAppConnectionConfig;
}

export async function loadWhatsAppConnection(tenantId: string): Promise<WhatsAppConnectionRow | null> {
  const [row] = await db
    .select()
    .from(integrationConnections)
    .where(and(eq(integrationConnections.tenantId, tenantId), eq(integrationConnections.provider, 'whatsapp')));
  return row ?? null;
}

export function metaSecrets(row: WhatsAppConnectionRow): MetaSecrets | null {
  if (!row.encryptedTokens) return null;
  try {
    return decryptJson<MetaSecrets>(row.encryptedTokens);
  } catch {
    return null;
  }
}

export function metaProviderFor(row: WhatsAppConnectionRow): MetaWhatsAppProvider {
  const cfg = connectionConfig(row);
  const secrets = metaSecrets(row);
  if (!secrets?.accessToken || !cfg.phoneNumberId || !cfg.businessAccountId) throw new MessagingProviderError('WhatsApp Cloud API credentials are missing or unreadable — reconnect WhatsApp', false);
  return new MetaWhatsAppProvider({ phoneNumberId: cfg.phoneNumberId, businessAccountId: cfg.businessAccountId, accessToken: secrets.accessToken });
}

/** Build the provider adapter for a tenant's WhatsApp connection. */
export async function providerForConnection(row: WhatsAppConnectionRow): Promise<WhatsAppProvider> {
  const cfg = connectionConfig(row);
  if (cfg.provider === 'meta') return metaProviderFor(row);
  if (cfg.provider === 'twilio') {
    const cred = await resolveCredential('twilio', row.tenantId);
    if (!cred?.secrets.accountSid || !cred.secrets.authToken) throw new MessagingProviderError('Twilio credentials are not configured for this workspace', false);
    return new TwilioWhatsAppProvider({ accountSid: cred.secrets.accountSid, authToken: cred.secrets.authToken, fromNumber: cfg.fromNumber ?? '', statusCallbackUrl: whatsappWebhookUrls().twilio });
  }
  return new SandboxWhatsAppProvider();
}

/** messages.provider value for a connection. */
export function messageProviderName(row: WhatsAppConnectionRow): 'meta' | 'twilio' | 'simulator' {
  const p = connectionConfig(row).provider;
  return p === 'meta' ? 'meta' : p === 'twilio' ? 'twilio' : 'simulator';
}
