import crypto from 'node:crypto';
import { config } from '../../config';

export type MediaProvider = 'twilio' | 'plivo';

/** Media stream tokens are valid long enough for the provider to open the socket right after answering. */
export const MEDIA_TOKEN_TTL_SEC = 120;

function key() {
  // Derived key: a leaked media token can never be replayed as any other kind of signature.
  return crypto.createHmac('sha256', config.SESSION_SECRET).update('voxpilot:media-stream:v1').digest();
}

const b64url = (b: Buffer | string) => Buffer.from(b).toString('base64url');

/** Short-lived HMAC token binding a media WebSocket to one call + provider: `<payload>.<sig>`. */
export function signMediaToken(callId: string, provider: MediaProvider, ttlSec = MEDIA_TOKEN_TTL_SEC, now = Date.now()): string {
  const payload = b64url(JSON.stringify({ c: callId, p: provider, e: Math.floor(now / 1000) + ttlSec }));
  const sig = crypto.createHmac('sha256', key()).update(payload).digest('base64url');
  return `${payload}.${sig}`;
}

export function verifyMediaToken(token: string | null | undefined, provider: MediaProvider, now = Date.now()): { callId: string } | null {
  if (!token || token.length > 600) return null;
  const [payload, sig] = token.split('.');
  if (!payload || !sig) return null;
  const expected = crypto.createHmac('sha256', key()).update(payload).digest();
  let got: Buffer;
  try {
    got = Buffer.from(sig, 'base64url');
  } catch {
    return null;
  }
  if (got.length !== expected.length || !crypto.timingSafeEqual(got, expected)) return null;
  try {
    const data = JSON.parse(Buffer.from(payload, 'base64url').toString('utf8')) as { c?: string; p?: string; e?: number };
    if (!data.c || data.p !== provider || typeof data.e !== 'number') return null;
    if (data.e * 1000 < now) return null;
    return { callId: data.c };
  } catch {
    return null;
  }
}

/** wss:// base derived from the public webhook base URL (http → ws, https → wss). */
export function mediaWsBase(): string {
  return config.webhookBaseUrl.replace(/^http/i, 'ws');
}

export function mediaStreamUrl(callId: string, provider: MediaProvider): string {
  // Token travels in the path: Twilio <Stream url> does not allow query strings.
  return `${mediaWsBase()}/media/${provider}/${signMediaToken(callId, provider)}`;
}
