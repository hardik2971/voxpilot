import { db } from '../client';
import * as s from '../schema';
import { encrypt } from '../../lib/crypto';
import type { FeatureSeedCtx } from './features';

/**
 * Telephony demo data (fictional hosts on the reserved .example.com domain):
 *  - a custom Asterisk-style PBX gateway (TLS) with digest credentials
 *  - a Twilio BYOC / Elastic SIP trunk (UDP, DNS-only checks)
 * The main line stays on the PSTN (not linked) and Ava keeps the standard pipeline engine.
 */
export async function seedTelephonyDemo(ctx: FeatureSeedCtx): Promise<void> {
  const testedAt = ctx.ago(1, 16, 20);
  await db.insert(s.sipTrunks).values([
    {
      tenantId: ctx.tenantId,
      name: 'Brightline office PBX',
      kind: 'custom',
      host: 'sip.brightline-pbx.example.com',
      port: 5061,
      transport: 'tls',
      username: 'voxpilot-out',
      encryptedPassword: encrypt('demo-pbx-secret-not-real'),
      callerId: ctx.mainLine.numberE164,
      settings: { notes: 'Asterisk 20 at HQ — outbound overflow and warm transfers to the sales desk.', codecs: ['PCMU', 'PCMA'] },
      status: 'active',
      lastTestAt: testedAt,
      lastTestResult: JSON.stringify({
        ok: true,
        message: 'TLS handshake with 203.0.113.24:5061 succeeded — certificate valid',
        addresses: ['203.0.113.24'],
        steps: [
          { step: 'dns', ok: true, detail: 'sip.brightline-pbx.example.com → 203.0.113.24', ms: 18 },
          { step: 'tls', ok: true, detail: 'TLS handshake with 203.0.113.24:5061 succeeded — certificate valid', ms: 142 },
        ],
        testedAt: testedAt.toISOString(),
        demo: true,
      }),
      createdAt: ctx.ago(21, 10),
    },
    {
      tenantId: ctx.tenantId,
      name: 'Twilio BYOC — Brightline carrier',
      kind: 'twilio_byoc',
      host: 'brightline-byoc.pstn.example.com',
      port: 5060,
      transport: 'udp',
      username: null,
      encryptedPassword: null,
      callerId: null,
      settings: { notes: 'Bring-your-own-carrier trunk for regional caller IDs.', region: 'us1' },
      status: 'active',
      lastTestAt: null,
      lastTestResult: null,
      createdAt: ctx.ago(9, 14),
    },
  ]);
}
