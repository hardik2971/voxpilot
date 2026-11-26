export interface CheckoutInput {
  paymentId: string;
  kind: 'subscription' | 'credits';
  amountMinor: number;
  currency: string;
  description: string;
  interval?: 'month' | 'year';
  customerEmail: string;
  successUrl: string;
  cancelUrl: string;
}

export interface NormalizedPaymentEvent {
  eventId: string;
  type: 'payment.succeeded' | 'payment.failed' | 'payment.refunded' | 'payment.chargeback' | 'subscription.renewed' | 'subscription.canceled' | 'subscription.past_due' | 'ignored';
  /** Our payment id (from metadata/reference) when the provider echoes it. */
  paymentId?: string;
  checkoutRef?: string;
  providerRef?: string;
  subscriptionRef?: string;
  amountMinor?: number;
  raw: unknown;
}

export interface PaymentProvider {
  readonly name: string;
  readonly label: string;
  supportsSubscriptions: boolean;
  createCheckout(input: CheckoutInput): Promise<{ checkoutUrl: string; checkoutRef: string }>;
  /** Verify signature and normalize. Return null when the signature is invalid. */
  parseWebhook(rawBody: Buffer, headers: Record<string, string | undefined>): Promise<NormalizedPaymentEvent | null>;
  cancelSubscription?(subscriptionRef: string): Promise<void>;
}
