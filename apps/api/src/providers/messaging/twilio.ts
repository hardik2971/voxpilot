import { validateTwilioSignature } from '../telephony/twilio';
import { isRetryableStatus, MessagingProviderError, type WhatsAppOutbound, type WhatsAppProvider, type WhatsAppSendResult } from './types';

export interface TwilioWhatsAppCredentials {
  accountSid: string;
  authToken: string;
  fromNumber: string;
  statusCallbackUrl?: string;
}

/** Re-export of Twilio's documented webhook signature validator (HMAC-SHA1 over URL + sorted params). */
export const verifyTwilioWhatsAppSignature = validateTwilioSignature;

export const stripWhatsAppPrefix = (v: string | undefined | null) => String(v ?? '').replace(/^whatsapp:/i, '').trim();

/** Twilio message status → our message statuses (null = intermediate state we don't surface). */
export function mapTwilioMessageStatus(s: string): 'sent' | 'delivered' | 'read' | 'failed' | null {
  switch (s) {
    case 'sent':
      return 'sent';
    case 'delivered':
      return 'delivered';
    case 'read':
      return 'read';
    case 'failed':
    case 'undelivered':
      return 'failed';
    default:
      return null;
  }
}

export class TwilioWhatsAppProvider implements WhatsAppProvider {
  readonly name = 'twilio' as const;
  constructor(private creds: TwilioWhatsAppCredentials) {}

  private get authHeader() {
    return `Basic ${Buffer.from(`${this.creds.accountSid}:${this.creds.authToken}`).toString('base64')}`;
  }

  private async call(method: string, path: string, form?: Record<string, string>): Promise<any> {
    let res: Response;
    try {
      res = await fetch(`https://api.twilio.com/2010-04-01/Accounts/${encodeURIComponent(this.creds.accountSid)}${path}`, {
        method,
        headers: { authorization: this.authHeader, ...(form ? { 'content-type': 'application/x-www-form-urlencoded' } : {}) },
        body: form ? new URLSearchParams(form).toString() : undefined,
        signal: AbortSignal.timeout(15_000),
      });
    } catch (err) {
      throw new MessagingProviderError(`Could not reach Twilio: ${(err as Error).message}`, true);
    }
    const text = await res.text();
    let json: any = {};
    try {
      json = text ? JSON.parse(text) : {};
    } catch {
      /* ignore */
    }
    if (!res.ok) throw new MessagingProviderError(`Twilio: ${json.message ?? `HTTP ${res.status}`}`, isRetryableStatus(res.status), json.code ? String(json.code) : undefined);
    return json;
  }

  async send(msg: WhatsAppOutbound): Promise<WhatsAppSendResult> {
    const form: Record<string, string> = { From: `whatsapp:${this.creds.fromNumber}`, To: `whatsapp:${msg.to}` };
    if (this.creds.statusCallbackUrl) form.StatusCallback = this.creds.statusCallbackUrl;
    if (msg.template) {
      if (!msg.template.contentSid) throw new MessagingProviderError('This Twilio template has no Content SID', false);
      form.ContentSid = msg.template.contentSid;
      if (msg.template.vars.length) form.ContentVariables = JSON.stringify(Object.fromEntries(msg.template.vars.map((v, i) => [String(i + 1), v])));
    } else {
      form.Body = msg.body ?? '';
    }
    const json = await this.call('POST', '/Messages.json', form);
    if (!json.sid) throw new MessagingProviderError('Twilio returned no message SID', true);
    return { providerMessageId: String(json.sid) };
  }

  async healthCheck() {
    try {
      const json = await this.call('GET', '.json');
      return { ok: json.status === 'active', message: `Twilio account ${json.friendly_name ?? ''} is ${json.status}; sending from whatsapp:${this.creds.fromNumber}` };
    } catch (err) {
      return { ok: false, message: (err as Error).message };
    }
  }
}
