import { config } from '../../config';
import { resolveCredential } from '../credentials';
import { PayPalAdapter, RazorpayAdapter, SandboxAdapter, StripeAdapter } from './adapters';
import type { PaymentProvider } from './types';

export * from './types';

/** Currency support per gateway; only gateways that are configured AND support the currency are offered. */
const CURRENCIES: Record<string, string[] | '*'> = {
  stripe: '*',
  paypal: ['USD', 'EUR', 'GBP', 'CAD', 'AUD', 'MXN', 'BRL', 'JPY'],
  razorpay: ['INR', 'USD'],
  sandbox: '*',
};

export async function getPaymentProvider(name: string): Promise<PaymentProvider | null> {
  if (name === 'sandbox') return config.sandboxPayments ? new SandboxAdapter() : null;
  const c = await resolveCredential(name, null);
  if (!c) return null;
  const s = c.secrets;
  switch (name) {
    case 'stripe':
      return s.secretKey ? new StripeAdapter({ secretKey: s.secretKey, webhookSecret: s.webhookSecret ?? '' }) : null;
    case 'razorpay':
      return s.keyId ? new RazorpayAdapter({ keyId: s.keyId, keySecret: s.keySecret ?? '', webhookSecret: s.webhookSecret ?? '' }) : null;
    case 'paypal':
      return s.clientId ? new PayPalAdapter({ clientId: s.clientId, clientSecret: s.clientSecret ?? '', webhookId: s.webhookId ?? '', live: c.mode === 'live' }) : null;
    default:
      return null;
  }
}

/**
 * Gateways without recurring billing here (their adapters have supportsSubscriptions = false). Plans bought
 * through them are prepaid: one payment covers one month or one year, with no automatic renewal.
 */
const PREPAID_GATEWAYS = new Set(['paypal', 'razorpay']);
export function isPrepaidGateway(name: string): boolean {
  return PREPAID_GATEWAYS.has(name);
}

export function gatewayCurrencies(name: string): string[] | '*' {
  return CURRENCIES[name] ?? [];
}

export function gatewaySupportsCurrency(name: string, currency: string): boolean {
  const allowed = CURRENCIES[name];
  return allowed === '*' || !!allowed?.includes(currency.toUpperCase());
}

export interface AvailableGateway {
  name: string;
  label: string;
  supportsSubscriptions: boolean;
  /** ISO currencies the gateway can charge ('*' = any). */
  currencies: string[] | '*';
}

/**
 * Gateways that are configured (platform account or .env) — optionally only those that can charge
 * that currency. The sandbox gateway is offered only when SANDBOX_PAYMENTS is on (default outside production).
 */
export async function availablePaymentProviders(currency?: string): Promise<AvailableGateway[]> {
  const out: AvailableGateway[] = [];
  for (const name of ['stripe', 'paypal', 'razorpay', 'sandbox']) {
    if (currency && !gatewaySupportsCurrency(name, currency)) continue;
    const p = await getPaymentProvider(name);
    if (p) out.push({ name: p.name, label: p.label, supportsSubscriptions: p.supportsSubscriptions, currencies: gatewayCurrencies(name) });
  }
  return out;
}
