import { and, eq } from 'drizzle-orm';
import { db } from '../db/client';
import { callEvents } from '../db/schema';

/** Placeholder names reserved for built-in values (contact, company, agent). */
const RESERVED = new Set(['company', 'agent_name', 'first_name', 'last_name', 'contact_company']);

/** Normalise API-supplied variables into short single-line strings usable as {{key}} in prompts and greetings. */
export function sanitizeCallVariables(raw: unknown): Record<string, string> {
  const out: Record<string, string> = {};
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return out;
  for (const [k, v] of Object.entries(raw as Record<string, unknown>).slice(0, 50)) {
    if (!/^[a-zA-Z][a-zA-Z0-9_]{0,63}$/.test(k) || RESERVED.has(k.toLowerCase())) continue;
    if (v === null || v === undefined || typeof v === 'object') continue;
    out[k] = String(v).replace(/[\r\n\t]+/g, ' ').replace(/[{}<>]/g, '').trim().slice(0, 500);
  }
  return out;
}

/** Variables attached to a call when it was requested through the API (POST /calls); empty for other calls. */
export async function loadCallVariables(callId: string): Promise<Record<string, string>> {
  const [ev] = await db
    .select({ payload: callEvents.payload })
    .from(callEvents)
    .where(and(eq(callEvents.callId, callId), eq(callEvents.eventType, 'api.requested')))
    .limit(1);
  return sanitizeCallVariables((ev?.payload as { variables?: unknown } | null)?.variables);
}
