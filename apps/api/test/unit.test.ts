import crypto from 'node:crypto';
import { describe, expect, it } from 'vitest';
import { roleHasPermission, ROLE_PERMISSIONS } from '@voxpilot/shared';
import { normalizePhone } from '../src/lib/phone';
import { escapeCsvCell, toCsv } from '../src/lib/csv';
import { assertPublicUrl, isBlockedIp, SsrfError } from '../src/lib/ssrf';
import { computeTwilioSignature, validateTwilioSignature, mapTwilioStatus } from '../src/providers/telephony/twilio';
import { verifyStripeSignature } from '../src/providers/payments/adapters';
import { signWebhook, evalCondition, getPath } from '../src/engine/automation';
import { chunkText, htmlToText } from '../src/engine/knowledge';
import { isWithinWindow } from '../src/lib/time';
import { parseNaturalTime } from '../src/lib/natural-time';
import { localInsights } from '../src/engine/insights';
import { agentConfigSchema } from '@voxpilot/shared';
import { decrypt, encrypt, hmacSha256Hex } from '../src/lib/crypto';
import { bestSentences, localEmbed } from '../src/providers/llm/local';

describe('phone normalization (E.164)', () => {
  it('normalizes national formats', () => {
    expect(normalizePhone('(415) 555-0123', 'US')).toMatchObject({ ok: true, e164: '+14155550123' });
    expect(normalizePhone('+91 98765 43210', 'US')).toMatchObject({ ok: true, e164: '+919876543210', country: 'IN' });
  });
  it('rejects malformed numbers', () => {
    expect(normalizePhone('12345', 'US').ok).toBe(false);
    expect(normalizePhone('call-me-maybe', 'US').ok).toBe(false);
    expect(normalizePhone('', 'US').ok).toBe(false);
  });
});

describe('CSV formula injection', () => {
  it('escapes cells beginning with formula characters', () => {
    expect(escapeCsvCell('=HYPERLINK("http://evil")')).toBe(`"'=HYPERLINK(""http://evil"")"`);
    expect(escapeCsvCell('+1 555')).toBe("'+1 555");
    expect(escapeCsvCell('-2')).toBe("'-2");
    expect(escapeCsvCell('@SUM(A1)')).toBe("'@SUM(A1)");
    expect(escapeCsvCell('safe')).toBe('safe');
  });
  it('quotes commas and newlines', () => {
    expect(toCsv(['a'], [['x,y'], ['line\nbreak']])).toContain('"x,y"');
  });
});

describe('SSRF guard', () => {
  it('blocks private, loopback, link-local and metadata IPs', () => {
    for (const ip of ['127.0.0.1', '10.1.2.3', '172.16.5.4', '192.168.1.1', '169.254.169.254', '0.0.0.0', '100.64.0.1', '::1', 'fd00::1', 'fe80::1', '::ffff:127.0.0.1']) expect(isBlockedIp(ip)).toBe(true);
    expect(isBlockedIp('8.8.8.8')).toBe(false);
  });
  it('rejects unsafe URLs before any request', async () => {
    for (const u of ['http://localhost/admin', 'http://169.254.169.254/latest/meta-data', 'file:///etc/passwd', 'http://user:pw@example.com', 'http://127.0.0.1:4000/', 'http://service.internal/', 'gopher://x']) {
      await expect(assertPublicUrl(u)).rejects.toBeInstanceOf(SsrfError);
    }
  });
});

describe('provider webhook signatures', () => {
  it('validates Twilio X-Twilio-Signature and rejects forgeries', () => {
    const url = 'https://voxpilot.example.com/api/v1/webhooks/twilio/status?callId=abc';
    const params = { CallSid: 'CA123', CallStatus: 'completed', CallDuration: '42' };
    const sig = computeTwilioSignature('secret-token', url, params);
    expect(validateTwilioSignature('secret-token', sig, url, params)).toBe(true);
    expect(validateTwilioSignature('secret-token', sig, url, { ...params, CallDuration: '9999' })).toBe(false);
    expect(validateTwilioSignature('wrong-token', sig, url, params)).toBe(false);
    expect(validateTwilioSignature('secret-token', undefined, url, params)).toBe(false);
  });
  it('maps Twilio statuses', () => {
    expect(mapTwilioStatus('no-answer')).toBe('no_answer');
    expect(mapTwilioStatus('in-progress')).toBe('in_progress');
  });
  it('verifies Stripe-style signatures with tolerance', () => {
    const body = Buffer.from('{"id":"evt_1"}');
    const t = Math.floor(Date.now() / 1000);
    const header = `t=${t},v1=${hmacSha256Hex('whsec_x', `${t}.${body}`)}`;
    expect(verifyStripeSignature(body, header, 'whsec_x')).toBe(true);
    expect(verifyStripeSignature(Buffer.from('{"id":"evt_2"}'), header, 'whsec_x')).toBe(false);
    const old = t - 3600;
    expect(verifyStripeSignature(body, `t=${old},v1=${hmacSha256Hex('whsec_x', `${old}.${body}`)}`, 'whsec_x')).toBe(false);
  });
  it('signs outbound webhooks with HMAC-SHA256', () => {
    const sig = signWebhook('whsec_abc', '{"a":1}', 1700000000);
    expect(sig).toBe(`t=1700000000,v1=${crypto.createHmac('sha256', 'whsec_abc').update('1700000000.{"a":1}').digest('hex')}`);
  });
});

describe('encryption at rest', () => {
  it('round-trips and detects tampering', () => {
    const c = encrypt('AC_super_secret');
    expect(c).not.toContain('super_secret');
    expect(decrypt(c)).toBe('AC_super_secret');
    const parts = c.split('.');
    parts[3] = Buffer.from('tampered').toString('base64url');
    expect(() => decrypt(parts.join('.'))).toThrow();
  });
});

describe('RBAC matrix', () => {
  it('denies by default and scopes roles', () => {
    expect(roleHasPermission('owner', 'billing.manage')).toBe(true);
    expect(roleHasPermission('admin', 'billing.manage')).toBe(false);
    expect(roleHasPermission('analyst', 'agents.manage')).toBe(false);
    expect(roleHasPermission('analyst', 'calls.transcripts')).toBe(true);
    expect(roleHasPermission('analyst', 'calls.recordings')).toBe(false);
    expect(roleHasPermission('billing_manager', 'contacts.view')).toBe(false);
    expect(roleHasPermission(null, 'dashboard.view')).toBe(false);
    expect(ROLE_PERMISSIONS.readonly.every((p) => p.endsWith('.view'))).toBe(true);
  });
});

describe('RAG chunking & retrieval helpers', () => {
  it('chunks with overlap and strips HTML', () => {
    const text = Array.from({ length: 30 }, (_, i) => `Paragraph ${i} explains solar financing options in detail for homeowners.`).join('\n\n');
    const chunks = chunkText(text, 300, 60);
    expect(chunks.length).toBeGreaterThan(3);
    expect(chunks.every((c) => c.length <= 400)).toBe(true);
    expect(htmlToText('<html><script>alert(1)</script><p>Hello <b>world</b></p></html>')).toBe('Hello world');
  });
  it('local embeddings are normalized and similar texts score higher', () => {
    const a = localEmbed('solar panel financing options');
    const b = localEmbed('financing for solar panels');
    const c = localEmbed('appointment reminder for dental cleaning');
    const dot = (x: number[], y: number[]) => x.reduce((s, v, i) => s + v * y[i]!, 0);
    expect(dot(a, b)).toBeGreaterThan(dot(a, c));
    expect(Math.abs(dot(a, a) - 1)).toBeLessThan(1e-3);
  });
  it('answers FAQ questions with the answer sentence, never the question', () => {
    const kb = 'Do you offer financing? Yes. We offer $0-down solar loans with fixed rates. What are your hours? Monday to Friday 8am to 6pm.';
    const out = bestSentences('Do you offer financing?', [kb], 1);
    expect(out[0]).toContain('$0-down');
  });
});

describe('workflow conditions', () => {
  it('evaluates operators against payload paths', () => {
    const p = { insights: { leadScore: 82, leadTemperature: 'hot' }, contact: { tags: ['vip'] } };
    expect(evalCondition(getPath(p, 'insights.leadScore'), 'gte', 80)).toBe(true);
    expect(evalCondition(getPath(p, 'insights.leadTemperature'), 'eq', 'hot')).toBe(true);
    expect(evalCondition(getPath(p, 'contact.tags'), 'contains', 'vip')).toBe(true);
    expect(evalCondition(getPath(p, 'call.missing'), 'exists', undefined)).toBe(false);
  });
});

describe('scheduling & time', () => {
  it('respects calling windows in the target timezone', () => {
    const monday10amNY = new Date('2026-11-23T15:00:00Z'); // 10:00 in New York
    expect(isWithinWindow(monday10amNY, 'America/New_York', [1, 2, 3, 4, 5], '09:00', '18:00')).toBe(true);
    expect(isWithinWindow(monday10amNY, 'Asia/Tokyo', [1, 2, 3, 4, 5], '09:00', '18:00')).toBe(false);
    expect(isWithinWindow(monday10amNY, 'America/New_York', [0, 6], '09:00', '18:00')).toBe(false);
  });
  it('parses natural appointment times', () => {
    const now = new Date('2026-11-23T15:00:00Z');
    const t = parseNaturalTime('Tomorrow at 2pm', 'UTC', now);
    expect(t.toISOString()).toBe('2026-11-24T14:00:00.000Z');
  });
});

describe('offline call insights', () => {
  it('marks booked appointments as qualified and DNC as do_not_call', () => {
    const cfg = agentConfigSchema.parse({ qualification: { criteria: [], hotThreshold: 75, warmThreshold: 45 } });
    const booked = localInsights(
      [
        { speaker: 'caller', text: "Yes I'm interested, our bill is $250 and we want to start this month", at: 1 },
        { speaker: 'agent', text: "You're all set for tomorrow at 2pm", at: 5, action: 'book_appointment', meta: { when: 'tomorrow 2pm' } },
      ],
      cfg,
      'Jordan',
    );
    expect(booked.disposition).toBe('appointment_booked');
    expect(booked.qualified).toBe(true);
    const dnc = localInsights([{ speaker: 'caller', text: 'Stop calling me', at: 1 }, { speaker: 'agent', text: 'Understood', at: 2, action: 'dnc' }], cfg, 'Pat');
    expect(dnc.disposition).toBe('do_not_call');
    expect(dnc.leadScore).toBe(0);
  });
});
