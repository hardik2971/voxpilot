/**
 * Read-only credential checks for payment gateways (Super Admin "Check" button).
 * Each call hits a harmless authenticated endpoint and never creates charges.
 */

type Result = { ok: boolean; message: string };

async function probe(url: string, init: RequestInit, label: string, okMessage: (json: any) => string): Promise<Result> {
  try {
    const res = await fetch(url, { ...init, signal: AbortSignal.timeout(12_000) });
    const json = (await res.json().catch(() => ({}))) as any;
    if (!res.ok) return { ok: false, message: `${label} rejected the credentials (HTTP ${res.status})` };
    return { ok: true, message: okMessage(json) };
  } catch (e) {
    return { ok: false, message: `${label} unreachable: ${(e as Error).message}` };
  }
}

const basic = (a: string, b: string) => 'Basic ' + Buffer.from(`${a}:${b}`).toString('base64');

export async function paymentGatewayHealth(provider: string, s: Record<string, string>, mode: string): Promise<Result | null> {
  switch (provider) {
    case 'stripe': {
      if (!s.secretKey) return { ok: false, message: 'Secret key missing' };
      const keyMode = s.secretKey.startsWith('sk_live_') || s.secretKey.startsWith('rk_live_') ? 'live' : 'test';
      if (keyMode !== mode) return { ok: false, message: `Key is a ${keyMode} key but the account is set to ${mode} mode` };
      const r = await probe('https://api.stripe.com/v1/balance', { headers: { authorization: `Bearer ${s.secretKey}` } }, 'Stripe', (j) => `Stripe ${j.livemode ? 'live' : 'test'} account reachable`);
      return r.ok && !s.webhookSecret ? { ok: true, message: `${r.message} — add the webhook signing secret so payments can be confirmed` } : r;
    }
    case 'paypal': {
      if (!s.clientId || !s.clientSecret) return { ok: false, message: 'Client ID and secret are required' };
      const base = mode === 'live' ? 'https://api-m.paypal.com' : 'https://api-m.sandbox.paypal.com';
      const r = await probe(`${base}/v1/oauth2/token`, { method: 'POST', headers: { authorization: basic(s.clientId, s.clientSecret), 'content-type': 'application/x-www-form-urlencoded' }, body: 'grant_type=client_credentials' }, 'PayPal', () => `PayPal ${mode === 'live' ? 'live' : 'sandbox'} credentials valid`);
      return r.ok && !s.webhookId ? { ok: true, message: `${r.message} — add the webhook ID so payments can be confirmed` } : r;
    }
    case 'razorpay': {
      if (!s.keyId || !s.keySecret) return { ok: false, message: 'Key ID and secret are required' };
      const keyMode = s.keyId.startsWith('rzp_live_') ? 'live' : 'test';
      if (keyMode !== mode) return { ok: false, message: `Key is a ${keyMode} key but the account is set to ${mode} mode` };
      const r = await probe('https://api.razorpay.com/v1/payments?count=1', { headers: { authorization: basic(s.keyId, s.keySecret) } }, 'Razorpay', () => `Razorpay ${keyMode} credentials valid`);
      return r.ok && !s.webhookSecret ? { ok: true, message: `${r.message} — add the webhook secret so payments can be confirmed` } : r;
    }
    default:
      return null;
  }
}
