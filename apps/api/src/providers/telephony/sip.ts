import { and, eq, isNull, ne, or } from 'drizzle-orm';
import { db } from '../../db/client';
import { sipTrunks } from '../../db/schema';
import { decrypt } from '../../lib/crypto';
import type { SipDialTarget } from './types';

export type SipTrunkRow = typeof sipTrunks.$inferSelect;

/** sip:+E164@host[:port];transport=udp|tcp|tls (default ports omitted). */
export function sipUri(e164: string, t: { host: string; port: number; transport: string }) {
  const def = t.transport === 'tls' ? 5061 : 5060;
  const port = t.port && t.port !== def ? `:${t.port}` : '';
  return `sip:${e164}@${t.host}${port};transport=${t.transport}`;
}

/** A trunk usable by this tenant for outbound/transfer: its own, or a platform-wide one. Never OpenAI SIP (inbound only). */
export async function loadDialableTrunk(tenantId: string, trunkId: string): Promise<SipTrunkRow | null> {
  const [t] = await db
    .select()
    .from(sipTrunks)
    .where(and(eq(sipTrunks.id, trunkId), or(eq(sipTrunks.tenantId, tenantId), isNull(sipTrunks.tenantId)), ne(sipTrunks.status, 'disabled'), ne(sipTrunks.kind, 'openai_sip')));
  return t ?? null;
}

export function trunkTarget(t: SipTrunkRow, e164: string): SipDialTarget {
  let password: string | null = null;
  if (t.encryptedPassword) {
    try {
      password = decrypt(t.encryptedPassword);
    } catch {
      password = null;
    }
  }
  return { uri: sipUri(e164, t), username: t.username, password };
}
