import crypto from 'node:crypto';
import type { Request } from 'express';
import { config } from '../../config';
import type { AvailableNumber, CreateCallInput, NormalizedCallStatus, PurchaseNumberOptions, TelephonyProvider } from './types';

/**
 * Plivo adapter implementing the same telephony interface as Twilio.
 * Enabled with the `plivo` feature flag (Super Admin → Settings). Webhooks:
 *   answer  → /api/v1/webhooks/plivo/answer   (GetInput speech loop, or <Stream> for realtime engines)
 *   input   → /api/v1/webhooks/plivo/input
 *   hangup  → /api/v1/webhooks/plivo/status
 */
export function mapPlivoStatus(status: string): NormalizedCallStatus {
  switch (status) {
    case 'ringing':
      return 'ringing';
    case 'in-progress':
      return 'in_progress';
    case 'completed':
      return 'completed';
    case 'busy':
      return 'busy';
    case 'no-answer':
    case 'timeout':
      return 'no_answer';
    case 'cancel':
      return 'canceled';
    default:
      return 'failed';
  }
}

function sortedQuery(params: Record<string, string | string[]>) {
  return Object.keys(params)
    .sort()
    .map((k) => {
      const v = params[k];
      return `${k}=${Array.isArray(v) ? v[0] : v}`;
    })
    .join('&');
}

function sortedParams(params: Record<string, unknown>): string {
  return Object.keys(params)
    .sort()
    .map((k) => {
      const v = params[k];
      if (Array.isArray(v)) return v.map(String).sort().map((x) => `${k}${x}`).join('');
      if (v && typeof v === 'object') return `${k}${sortedParams(v as Record<string, unknown>)}`;
      return `${k}${v ?? ''}`;
    })
    .join('');
}

/**
 * Plivo signature V3 base string (mirrors plivo-python `utils/signature_v3.py`):
 *  GET : scheme://host/path[?sorted k=v&…]
 *  POST: scheme://host/path?[sorted query k=v&… "."]<sorted body k+v…>   (bare URL when the body is empty)
 * signature = base64(HMAC-SHA256(authToken, base + "." + nonce)); the header may carry several comma-separated values.
 */
export function plivoV3BaseString(method: string, url: string, params: Record<string, unknown>): string {
  const u = new URL(url);
  let path = u.pathname;
  try {
    path = decodeURIComponent(u.pathname);
  } catch {
    /* keep raw path */
  }
  const base = `${u.protocol}//${u.host}${path}`;
  const query: Record<string, string> = {};
  u.searchParams.forEach((v, k) => {
    if (!(k in query)) query[k] = v;
  });
  if (method.toUpperCase() === 'GET') {
    const q = sortedQuery({ ...(params as Record<string, string>), ...query });
    return q ? `${base}?${q}` : base;
  }
  const hasBody = Object.keys(params).length > 0;
  const q = sortedQuery(query);
  let out = base;
  if (q || hasBody) out += `?${q}`;
  if (q && hasBody) out += '.';
  return out + sortedParams(params);
}

export function computePlivoV3Signature(authToken: string, method: string, url: string, params: Record<string, unknown>, nonce: string): string {
  return crypto.createHmac('sha256', authToken).update(`${plivoV3BaseString(method, url, params)}.${nonce}`).digest('base64');
}

export function validatePlivoV3Signature(authToken: string, r: { method: string; url: string; params: Record<string, unknown>; nonce?: string; signature?: string }): boolean {
  if (!r.signature || !r.nonce) return false;
  const expected = Buffer.from(computePlivoV3Signature(authToken, r.method, r.url, r.params, r.nonce));
  return r.signature.split(',').some((s) => {
    const got = Buffer.from(s.trim());
    return got.length === expected.length && crypto.timingSafeEqual(got, expected);
  });
}

/** Plivo XML builder (same escaping rules as TwiML). */
export const plivoXml = {
  escape(s: string) {
    return s.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;').replace(/'/g, '&apos;');
  },
  response(inner: string) {
    return `<?xml version="1.0" encoding="UTF-8"?><Response>${inner}</Response>`;
  },
  dial(target: string) {
    const e = plivoXml.escape;
    return /^sips?:/i.test(target) ? `<Dial><User>${e(target)}</User></Dial>` : `<Dial><Number>${e(target.replace(/^\+/, ''))}</Number></Dial>`;
  },
};

export class PlivoProvider implements TelephonyProvider {
  readonly name = 'plivo' as const;
  readonly isSimulated = false;
  readonly supportsMediaStreams = true;
  /** SIP trunk origination is routed through Twilio; Plivo calls stay on the PSTN. */
  readonly supportsSip = false;
  constructor(private creds: { authId: string; authToken: string }) {}

  private async request(method: string, path: string, body?: unknown) {
    const res = await fetch(`https://api.plivo.com/v1/Account/${this.creds.authId}${path}`, {
      method,
      headers: {
        authorization: 'Basic ' + Buffer.from(`${this.creds.authId}:${this.creds.authToken}`).toString('base64'),
        'content-type': 'application/json',
      },
      body: body ? JSON.stringify(body) : undefined,
      signal: AbortSignal.timeout(15_000),
    });
    const text = await res.text();
    const json = text ? JSON.parse(text) : {};
    if (!res.ok) throw new Error(`Plivo ${res.status}: ${json.error ?? text}`);
    return json;
  }

  async createCall(input: CreateCallInput) {
    const json = await this.request('POST', '/Call/', {
      from: input.from.replace('+', ''),
      to: input.to.replace('+', ''),
      answer_url: input.answerUrl,
      answer_method: 'POST',
      hangup_url: input.statusCallbackUrl,
      hangup_method: 'POST',
      ring_url: input.statusCallbackUrl,
      ring_method: 'POST',
      ring_timeout: input.ringTimeoutSec,
      time_limit: input.maxDurationSec,
    });
    return { providerCallId: String(json.request_uuid) };
  }
  async hangup(providerCallId: string) {
    await this.request('DELETE', `/Call/${providerCallId}/`);
  }
  /** Redirect the A-leg to our transfer XML (`<Dial>` to the agent's escalation target). */
  async transfer(providerCallId: string, _target: string, opts: { callId: string }) {
    await this.request('POST', `/Call/${providerCallId}/`, { legs: 'aleg', aleg_url: `${config.webhookBaseUrl}/api/v1/webhooks/plivo/transfer?callId=${opts.callId}`, aleg_method: 'POST' });
    return true;
  }
  async redirect(providerCallId: string, url: string) {
    await this.request('POST', `/Call/${providerCallId}/`, { legs: 'aleg', aleg_url: url, aleg_method: 'POST' });
  }
  async searchNumbers(country: string, opts: { areaCode?: string; contains?: string }): Promise<AvailableNumber[]> {
    const q = new URLSearchParams({ country_iso: country.toUpperCase(), services: 'voice', limit: '20' });
    if (opts.contains) q.set('pattern', opts.contains);
    const json = await this.request('GET', `/PhoneNumber/?${q}`);
    return (json.objects ?? []).map((n: any) => ({
      numberE164: `+${n.number}`,
      friendlyName: `+${n.number}`,
      region: n.region,
      country: n.country,
      capabilities: { voice: !!n.voice_enabled, sms: !!n.sms_enabled },
      monthlyCostMinor: Math.round(Number(n.monthly_rental_rate ?? 0.8) * 100),
    }));
  }
  async purchaseNumber(numberE164: string, _opts?: PurchaseNumberOptions) {
    // Plivo routes a number through the Plivo Application attached to it: set that application's
    // answer URL to /api/v1/webhooks/plivo/answer and hangup URL to /api/v1/webhooks/plivo/status.
    await this.request('POST', `/PhoneNumber/${numberE164.replace('+', '')}/`, {});
    return { providerRef: numberE164.replace('+', '') };
  }
  async releaseNumber(providerRef: string) {
    await this.request('DELETE', `/Number/${providerRef}/`);
  }
  verifyWebhook(req: Request): boolean {
    const url = `${config.webhookBaseUrl}${req.originalUrl}`;
    const params = (req.method === 'POST' && req.body && typeof req.body === 'object' ? req.body : {}) as Record<string, unknown>;
    return validatePlivoV3Signature(this.creds.authToken, {
      method: req.method,
      url,
      params,
      nonce: req.get('x-plivo-signature-v3-nonce') ?? undefined,
      signature: req.get('x-plivo-signature-v3') ?? undefined,
    });
  }
  async healthCheck() {
    try {
      const json = await this.request('GET', '/');
      return { ok: true, message: `Plivo account ${json.name ?? this.creds.authId} reachable` };
    } catch (err) {
      return { ok: false, message: (err as Error).message };
    }
  }
}
