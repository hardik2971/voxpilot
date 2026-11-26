import crypto from 'node:crypto';
import type { Request } from 'express';
import { config } from '../../config';
import type { AvailableNumber, CreateCallInput, NormalizedCallStatus, PurchaseNumberOptions, SipDialTarget, TelephonyProvider } from './types';

export interface TwilioCredentials {
  accountSid: string;
  authToken: string;
}

/** Twilio's documented webhook signature: base64(HMAC-SHA1(authToken, url + sorted(key+value)...)). */
export function computeTwilioSignature(authToken: string, url: string, params: Record<string, string>): string {
  const data = Object.keys(params)
    .sort()
    .reduce((acc, key) => acc + key + (params[key] ?? ''), url);
  return crypto.createHmac('sha1', authToken).update(Buffer.from(data, 'utf-8')).digest('base64');
}

export function validateTwilioSignature(authToken: string, signature: string | undefined, url: string, params: Record<string, string>): boolean {
  if (!signature) return false;
  const expected = computeTwilioSignature(authToken, url, params);
  const a = Buffer.from(expected);
  const b = Buffer.from(signature);
  return a.length === b.length && crypto.timingSafeEqual(a, b);
}

export function mapTwilioStatus(status: string): NormalizedCallStatus {
  switch (status) {
    case 'queued':
    case 'initiated':
      return 'initiated';
    case 'ringing':
      return 'ringing';
    case 'in-progress':
    case 'answered':
      return 'in_progress';
    case 'completed':
      return 'completed';
    case 'busy':
      return 'busy';
    case 'no-answer':
      return 'no_answer';
    case 'canceled':
      return 'canceled';
    default:
      return 'failed';
  }
}

export class TwilioProvider implements TelephonyProvider {
  readonly name = 'twilio' as const;
  readonly isSimulated = false;
  readonly supportsMediaStreams = true;
  readonly supportsSip = true;
  constructor(private creds: TwilioCredentials) {}

  private get base() {
    return `https://api.twilio.com/2010-04-01/Accounts/${this.creds.accountSid}`;
  }
  private get authHeader() {
    return 'Basic ' + Buffer.from(`${this.creds.accountSid}:${this.creds.authToken}`).toString('base64');
  }

  private async request(method: string, path: string, form?: Record<string, string | string[]>) {
    const body = form ? new URLSearchParams() : undefined;
    if (form && body) for (const [k, v] of Object.entries(form)) (Array.isArray(v) ? v : [v]).forEach((x) => body.append(k, x));
    const res = await fetch(`${this.base}${path}`, {
      method,
      headers: { authorization: this.authHeader, ...(body ? { 'content-type': 'application/x-www-form-urlencoded' } : {}) },
      body,
      signal: AbortSignal.timeout(15_000),
    });
    const text = await res.text();
    const json = text ? JSON.parse(text) : {};
    if (!res.ok) throw new Error(`Twilio ${res.status}: ${json.message ?? text}`);
    return json;
  }

  async createCall(input: CreateCallInput) {
    const form: Record<string, string | string[]> = {
      To: input.sip?.uri ?? input.to,
      From: input.from,
      Url: input.answerUrl,
      Method: 'POST',
      StatusCallback: input.statusCallbackUrl,
      StatusCallbackMethod: 'POST',
      StatusCallbackEvent: ['initiated', 'ringing', 'answered', 'completed'],
      Timeout: String(input.ringTimeoutSec),
      TimeLimit: String(input.maxDurationSec),
      MachineDetection: 'Enable',
    };
    if (input.sip) {
      // Twilio Programmable Voice → SIP: credentials authenticate against the customer's trunk/PBX.
      if (input.sip.username) form.SipAuthUsername = input.sip.username;
      if (input.sip.password) form.SipAuthPassword = input.sip.password;
    }
    if (input.recordingEnabled) {
      form.Record = 'true';
      form.RecordingChannels = 'dual';
      form.RecordingStatusCallback = input.recordingCallbackUrl;
      form.RecordingStatusCallbackMethod = 'POST';
    }
    const json = await this.request('POST', '/Calls.json', form);
    return { providerCallId: json.sid as string };
  }

  async hangup(providerCallId: string) {
    await this.request('POST', `/Calls/${providerCallId}.json`, { Status: 'completed' });
  }

  /** Replace the live call's instructions with a <Dial> to a human (number or SIP URI). */
  async transfer(providerCallId: string, target: string, opts: { callId: string; sip?: SipDialTarget | null }) {
    await this.request('POST', `/Calls/${providerCallId}.json`, { Twiml: twiml.response(twiml.dial(target, opts.sip)) });
    return true;
  }

  async redirect(providerCallId: string, url: string) {
    await this.request('POST', `/Calls/${providerCallId}.json`, { Url: url, Method: 'POST' });
  }

  async searchNumbers(country: string, opts: { areaCode?: string; contains?: string }): Promise<AvailableNumber[]> {
    const q = new URLSearchParams({ VoiceEnabled: 'true', PageSize: '20' });
    if (opts.areaCode) q.set('AreaCode', opts.areaCode);
    if (opts.contains) q.set('Contains', opts.contains);
    const json = await this.request('GET', `/AvailablePhoneNumbers/${country.toUpperCase()}/Local.json?${q}`);
    return (json.available_phone_numbers ?? []).map((n: any) => ({
      numberE164: n.phone_number,
      friendlyName: n.friendly_name,
      locality: n.locality,
      region: n.region,
      country: n.iso_country,
      capabilities: { voice: !!n.capabilities?.voice, sms: !!n.capabilities?.SMS },
      monthlyCostMinor: 115,
    }));
  }

  async purchaseNumber(numberE164: string, opts: PurchaseNumberOptions) {
    const form: Record<string, string> = {
      PhoneNumber: numberE164,
      VoiceUrl: opts.voiceUrl,
      VoiceMethod: 'POST',
      StatusCallback: opts.statusUrl,
      StatusCallbackMethod: 'POST',
    };
    if (opts.bundleSid) form.BundleSid = opts.bundleSid;
    const json = await this.request('POST', '/IncomingPhoneNumbers.json', form);
    return { providerRef: json.sid as string };
  }

  async releaseNumber(providerRef: string) {
    await this.request('DELETE', `/IncomingPhoneNumbers/${providerRef}.json`);
  }

  verifyWebhook(req: Request): boolean {
    // Twilio signs the full public URL it called (including the query string).
    const url = `${config.webhookBaseUrl}${req.originalUrl.replace(/^\/api(?=\/webhooks)/, '/api')}`;
    const params = (req.body && typeof req.body === 'object' ? req.body : {}) as Record<string, string>;
    return validateTwilioSignature(this.creds.authToken, req.get('x-twilio-signature'), url, params);
  }

  async healthCheck() {
    try {
      const json = await this.request('GET', '.json');
      return { ok: json.status === 'active', message: `Account ${json.friendly_name ?? ''} is ${json.status}` };
    } catch (err) {
      return { ok: false, message: (err as Error).message };
    }
  }

  async downloadRecording(recordingUrl: string): Promise<Buffer> {
    const url = recordingUrl.endsWith('.wav') || recordingUrl.endsWith('.mp3') ? recordingUrl : `${recordingUrl}.wav`;
    const res = await fetch(url, { headers: { authorization: this.authHeader }, signal: AbortSignal.timeout(30_000) });
    if (!res.ok) throw new Error(`Recording download failed: ${res.status}`);
    return Buffer.from(await res.arrayBuffer());
  }
}

/** TwiML builder with XML escaping. */
export const twiml = {
  escape(s: string) {
    return s.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;').replace(/'/g, '&apos;');
  },
  response(inner: string) {
    return `<?xml version="1.0" encoding="UTF-8"?><Response>${inner}</Response>`;
  },
  /** <Dial> to an E.164 number, or <Dial><Sip> for sip: URIs (with optional trunk credentials). */
  dial(target: string, sip?: SipDialTarget | null) {
    const e = twiml.escape;
    if (/^sips?:/i.test(target)) {
      const auth = sip?.username ? ` username="${e(sip.username)}"${sip.password ? ` password="${e(sip.password)}"` : ''}` : '';
      return `<Dial><Sip${auth}>${e(target)}</Sip></Dial>`;
    }
    if (sip?.uri) {
      const auth = sip.username ? ` username="${e(sip.username)}"${sip.password ? ` password="${e(sip.password)}"` : ''}` : '';
      return `<Dial><Sip${auth}>${e(sip.uri)}</Sip></Dial>`;
    }
    return `<Dial>${e(target)}</Dial>`;
  },
};
