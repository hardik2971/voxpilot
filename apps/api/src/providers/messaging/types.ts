/** Normalized outbound WhatsApp request handed to a provider adapter. */
export interface WhatsAppOutbound {
  /** E.164 destination, e.g. +14155550100. */
  to: string;
  /** Free-form text (only inside the 24h customer-service window). */
  body?: string;
  template?: { name: string; language: string; vars: string[]; contentSid?: string | null };
}

export interface WhatsAppSendResult {
  providerMessageId: string;
}

export interface TemplateSubmission {
  name: string;
  language: string;
  category: string;
  body: string;
  headerText?: string | null;
  footerText?: string | null;
  buttons: { type: string; text: string; value?: string }[];
}

export interface RemoteTemplateStatus {
  id: string;
  name: string;
  language: string;
  status: 'pending' | 'approved' | 'rejected' | 'draft';
  reason: string | null;
}

export interface WhatsAppProvider {
  /** Value stored in messages.provider. */
  readonly name: 'meta' | 'twilio' | 'simulator';
  send(msg: WhatsAppOutbound): Promise<WhatsAppSendResult>;
  healthCheck(): Promise<{ ok: boolean; message: string; displayNumber?: string }>;
}

/** Provider failure. `retryable` is false for permanent errors (invalid number, template rejected, bad token…). */
export class MessagingProviderError extends Error {
  constructor(
    message: string,
    public retryable: boolean,
    public code?: string,
  ) {
    super(message);
  }
}

/** HTTP 429 / 5xx / network errors are worth retrying; other 4xx are permanent. */
export function isRetryableStatus(status: number): boolean {
  return status === 429 || status >= 500;
}
