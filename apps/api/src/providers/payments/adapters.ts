import crypto from 'node:crypto';
import { config } from '../../config';
import { hmacSha256Hex, timingSafeEqualStr } from '../../lib/crypto';
import { AppError } from '../../lib/errors';
import type { CheckoutInput, NormalizedPaymentEvent, PaymentProvider } from './types';

const safeEq = (a: string, b: string) => timingSafeEqualStr(a, b);

// ------------------------------------------------------------------------- Stripe
export function verifyStripeSignature(rawBody: Buffer, header: string | undefined, secret: string, toleranceSec = 300): boolean {
  if (!header || !secret) return false;
  const parts = Object.fromEntries(header.split(',').map((p) => p.split('=') as [string, string]));
  const t = Number(parts.t);
  if (!t || Math.abs(Date.now() / 1000 - t) > toleranceSec) return false;
  const expected = hmacSha256Hex(secret, `${t}.${rawBody.toString('utf8')}`);
  return header
    .split(',')
    .filter((p) => p.startsWith('v1='))
    .some((p) => safeEq(p.slice(3), expected));
}

export class StripeAdapter implements PaymentProvider {
  readonly name = 'stripe';
  readonly label = 'Stripe';
  supportsSubscriptions = true;
  constructor(private c: { secretKey: string; webhookSecret: string }) {}

  private async api(path: string, form: Record<string, string>, idempotencyKey?: string) {
    const res = await fetch(`https://api.stripe.com/v1${path}`, {
      method: 'POST',
      headers: {
        authorization: `Bearer ${this.c.secretKey}`,
        'content-type': 'application/x-www-form-urlencoded',
        ...(idempotencyKey ? { 'idempotency-key': idempotencyKey } : {}),
      },
      body: new URLSearchParams(form),
      signal: AbortSignal.timeout(20_000),
    });
    const json = (await res.json()) as any;
    if (!res.ok) throw new Error(`Stripe: ${json?.error?.message ?? res.status}`);
    return json;
  }

  async createCheckout(i: CheckoutInput) {
    const form: Record<string, string> = {
      mode: i.kind === 'subscription' ? 'subscription' : 'payment',
      success_url: i.successUrl,
      cancel_url: i.cancelUrl,
      customer_email: i.customerEmail,
      client_reference_id: i.paymentId,
      'metadata[payment_id]': i.paymentId,
      'line_items[0][quantity]': '1',
      'line_items[0][price_data][currency]': i.currency.toLowerCase(),
      'line_items[0][price_data][unit_amount]': String(i.amountMinor),
      'line_items[0][price_data][product_data][name]': i.description,
    };
    if (i.kind === 'subscription') {
      form['line_items[0][price_data][recurring][interval]'] = i.interval ?? 'month';
      form['subscription_data[metadata][payment_id]'] = i.paymentId;
    } else {
      form['payment_intent_data[metadata][payment_id]'] = i.paymentId;
    }
    const s = await this.api('/checkout/sessions', form, `checkout:${i.paymentId}`);
    return { checkoutUrl: s.url as string, checkoutRef: s.id as string };
  }

  async parseWebhook(raw: Buffer, h: Record<string, string | undefined>): Promise<NormalizedPaymentEvent | null> {
    if (!verifyStripeSignature(raw, h['stripe-signature'], this.c.webhookSecret)) return null;
    const evt = JSON.parse(raw.toString('utf8'));
    const o = evt.data?.object ?? {};
    const base = { eventId: evt.id as string, raw: evt };
    switch (evt.type) {
      case 'checkout.session.completed':
        return o.payment_status === 'paid' || o.mode === 'subscription'
          ? { ...base, type: 'payment.succeeded', paymentId: o.metadata?.payment_id ?? o.client_reference_id, checkoutRef: o.id, providerRef: o.payment_intent ?? o.subscription, subscriptionRef: o.subscription, amountMinor: o.amount_total }
          : { ...base, type: 'ignored' };
      case 'checkout.session.async_payment_failed':
        return { ...base, type: 'payment.failed', paymentId: o.metadata?.payment_id, checkoutRef: o.id };
      case 'invoice.payment_succeeded':
        return o.billing_reason === 'subscription_cycle' ? { ...base, type: 'subscription.renewed', subscriptionRef: o.subscription, providerRef: o.id, amountMinor: o.amount_paid } : { ...base, type: 'ignored' };
      case 'invoice.payment_failed':
        return { ...base, type: 'subscription.past_due', subscriptionRef: o.subscription };
      case 'customer.subscription.deleted':
        return { ...base, type: 'subscription.canceled', subscriptionRef: o.id };
      case 'customer.subscription.updated':
        return o.status === 'past_due' ? { ...base, type: 'subscription.past_due', subscriptionRef: o.id } : { ...base, type: 'ignored' };
      case 'charge.refunded':
        return { ...base, type: 'payment.refunded', providerRef: o.payment_intent, paymentId: o.metadata?.payment_id };
      case 'charge.dispute.created':
        return { ...base, type: 'payment.chargeback', providerRef: o.payment_intent };
      default:
        return { ...base, type: 'ignored' };
    }
  }

  async cancelSubscription(subscriptionRef: string) {
    await this.api(`/subscriptions/${subscriptionRef}`, { cancel_at_period_end: 'true' });
  }
}

// ------------------------------------------------------------------------- Razorpay
export class RazorpayAdapter implements PaymentProvider {
  readonly name = 'razorpay';
  readonly label = 'Razorpay';
  supportsSubscriptions = false;
  constructor(private c: { keyId: string; keySecret: string; webhookSecret: string }) {}
  async createCheckout(i: CheckoutInput) {
    const res = await fetch('https://api.razorpay.com/v1/payment_links', {
      method: 'POST',
      headers: { authorization: 'Basic ' + Buffer.from(`${this.c.keyId}:${this.c.keySecret}`).toString('base64'), 'content-type': 'application/json' },
      body: JSON.stringify({
        amount: i.amountMinor,
        currency: i.currency,
        description: i.description,
        reference_id: i.paymentId,
        customer: { email: i.customerEmail },
        callback_url: i.successUrl,
        callback_method: 'get',
        notes: { payment_id: i.paymentId },
      }),
      signal: AbortSignal.timeout(20_000),
    });
    const json = (await res.json()) as any;
    if (!res.ok) throw new Error(`Razorpay: ${json?.error?.description ?? res.status}`);
    return { checkoutUrl: json.short_url as string, checkoutRef: json.id as string };
  }
  async parseWebhook(raw: Buffer, h: Record<string, string | undefined>): Promise<NormalizedPaymentEvent | null> {
    const sig = h['x-razorpay-signature'];
    if (!sig || !this.c.webhookSecret || !safeEq(hmacSha256Hex(this.c.webhookSecret, raw.toString('utf8')), sig)) return null;
    const evt = JSON.parse(raw.toString('utf8'));
    const eventId = h['x-razorpay-event-id'] ?? `${evt.event}:${evt.created_at}:${evt.payload?.payment?.entity?.id ?? ''}`;
    const link = evt.payload?.payment_link?.entity;
    const pay = evt.payload?.payment?.entity;
    if (evt.event === 'payment_link.paid') return { eventId, type: 'payment.succeeded', paymentId: link?.notes?.payment_id ?? link?.reference_id, checkoutRef: link?.id, providerRef: pay?.id, raw: evt };
    if (evt.event === 'payment.failed') return { eventId, type: 'payment.failed', paymentId: pay?.notes?.payment_id, providerRef: pay?.id, raw: evt };
    if (evt.event === 'refund.processed') return { eventId, type: 'payment.refunded', providerRef: evt.payload?.refund?.entity?.payment_id, raw: evt };
    return { eventId, type: 'ignored', raw: evt };
  }
}

// ------------------------------------------------------------------------- PayPal
export class PayPalAdapter implements PaymentProvider {
  readonly name = 'paypal';
  readonly label = 'PayPal';
  supportsSubscriptions = false;
  constructor(private c: { clientId: string; clientSecret: string; webhookId: string; live?: boolean }) {}
  private get base() {
    return this.c.live ? 'https://api-m.paypal.com' : 'https://api-m.sandbox.paypal.com';
  }
  private async token() {
    const res = await fetch(`${this.base}/v1/oauth2/token`, {
      method: 'POST',
      headers: { authorization: 'Basic ' + Buffer.from(`${this.c.clientId}:${this.c.clientSecret}`).toString('base64'), 'content-type': 'application/x-www-form-urlencoded' },
      body: 'grant_type=client_credentials',
      signal: AbortSignal.timeout(15_000),
    });
    const json = (await res.json()) as any;
    if (!res.ok) throw new AppError(502, 'payment_gateway_error', `PayPal rejected the API credentials (${this.c.live ? 'live' : 'sandbox'} mode). Check the client ID/secret and that PAYPAL_ENV matches them.`);
    return json.access_token as string;
  }
  async createCheckout(i: CheckoutInput) {
    const tok = await this.token();
    const res = await fetch(`${this.base}/v2/checkout/orders`, {
      method: 'POST',
      headers: { authorization: `Bearer ${tok}`, 'content-type': 'application/json', 'paypal-request-id': `order-${i.paymentId}` },
      body: JSON.stringify({
        intent: 'CAPTURE',
        purchase_units: [{ reference_id: i.paymentId, custom_id: i.paymentId, description: i.description, amount: { currency_code: i.currency, value: (i.amountMinor / 100).toFixed(2) } }],
        application_context: { return_url: i.successUrl, cancel_url: i.cancelUrl, user_action: 'PAY_NOW' },
      }),
      signal: AbortSignal.timeout(20_000),
    });
    const json = (await res.json()) as any;
    if (!res.ok) throw new Error(`PayPal: ${json?.message ?? res.status}`);
    return { checkoutUrl: json.links.find((l: any) => l.rel === 'approve')?.href as string, checkoutRef: json.id as string };
  }
  async parseWebhook(raw: Buffer, h: Record<string, string | undefined>): Promise<NormalizedPaymentEvent | null> {
    // Without a configured webhook id PayPal cannot verify the transmission: reject.
    if (!this.c.webhookId || !h['paypal-transmission-sig']) return null;
    const evt = JSON.parse(raw.toString('utf8'));
    const tok = await this.token();
    const verify = await fetch(`${this.base}/v1/notifications/verify-webhook-signature`, {
      method: 'POST',
      headers: { authorization: `Bearer ${tok}`, 'content-type': 'application/json' },
      body: JSON.stringify({
        auth_algo: h['paypal-auth-algo'],
        cert_url: h['paypal-cert-url'],
        transmission_id: h['paypal-transmission-id'],
        transmission_sig: h['paypal-transmission-sig'],
        transmission_time: h['paypal-transmission-time'],
        webhook_id: this.c.webhookId,
        webhook_event: evt,
      }),
      signal: AbortSignal.timeout(15_000),
    });
    const vj = (await verify.json()) as any;
    if (vj.verification_status !== 'SUCCESS') return null;
    const r = evt.resource ?? {};
    if (evt.event_type === 'CHECKOUT.ORDER.APPROVED') {
      // Capture server-side; the capture-completed webhook then confirms payment.
      await fetch(`${this.base}/v2/checkout/orders/${r.id}/capture`, { method: 'POST', headers: { authorization: `Bearer ${tok}`, 'content-type': 'application/json', 'paypal-request-id': `capture-${r.id}` }, signal: AbortSignal.timeout(20_000) });
      return { eventId: evt.id, type: 'ignored', raw: evt };
    }
    if (evt.event_type === 'PAYMENT.CAPTURE.COMPLETED') return { eventId: evt.id, type: 'payment.succeeded', paymentId: r.custom_id, providerRef: r.id, raw: evt };
    if (evt.event_type === 'PAYMENT.CAPTURE.DENIED') return { eventId: evt.id, type: 'payment.failed', paymentId: r.custom_id, raw: evt };
    if (evt.event_type === 'PAYMENT.CAPTURE.REFUNDED') return { eventId: evt.id, type: 'payment.refunded', paymentId: r.custom_id, raw: evt };
    return { eventId: evt.id, type: 'ignored', raw: evt };
  }
}

// ------------------------------------------------------------------------- Sandbox
/**
 * Built-in sandbox gateway for demos and tests. The hosted "checkout" page posts back to the API,
 * which then emits a server-signed webhook through the same verification + reconciliation path
 * real providers use. It is disabled in production unless SANDBOX_PAYMENTS=true.
 */
export const SANDBOX_SECRET = () => `${config.SESSION_SECRET}:sandbox-payments`;

export function signSandboxEvent(body: string) {
  const t = Math.floor(Date.now() / 1000);
  return `t=${t},v1=${hmacSha256Hex(SANDBOX_SECRET(), `${t}.${body}`)}`;
}

export class SandboxAdapter implements PaymentProvider {
  readonly name = 'sandbox';
  readonly label = 'Sandbox (test mode)';
  supportsSubscriptions = true;
  async createCheckout(i: CheckoutInput) {
    return { checkoutUrl: `${config.APP_URL}/checkout/sandbox/${i.paymentId}`, checkoutRef: `sbx_${i.paymentId}` };
  }
  async parseWebhook(raw: Buffer, h: Record<string, string | undefined>): Promise<NormalizedPaymentEvent | null> {
    if (!verifyStripeSignature(raw, h['x-sandbox-signature'], SANDBOX_SECRET())) return null;
    const evt = JSON.parse(raw.toString('utf8'));
    return { eventId: evt.id, type: evt.type, paymentId: evt.paymentId, checkoutRef: evt.checkoutRef, providerRef: evt.providerRef, subscriptionRef: evt.subscriptionRef, raw: evt };
  }
  async cancelSubscription() {}
}
