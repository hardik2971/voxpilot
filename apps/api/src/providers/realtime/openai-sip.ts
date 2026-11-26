import crypto from 'node:crypto';
import { and, eq, isNotNull } from 'drizzle-orm';
import { config } from '../../config';
import { db } from '../../db/client';
import { agents, calls, contacts, phoneNumbers, tenants } from '../../db/schema';
import { logger } from '../../lib/logger';
import { isWithinWindow } from '../../lib/time';
import { addCallEvent, applyCallStatus } from '../../engine/call-lifecycle';
import { estimateReserve } from '../../engine/dialer';
import { reserveForCall } from '../../services/credits';
import { isPluginEnabled } from '../../services/plugins';
import { resolveCredential } from '../credentials';
import { OpenAIRealtimeBridge } from './openai-bridge';
import { buildRealtimeSession, realtimeTools, realtimeWsUrl } from './openai-protocol';
import { recordAmbience } from '../../engine/ambience';
import { createCallHandlers, loadRealtimeContext, type CallController } from './session';

/**
 * OpenAI Realtime SIP ("bring your carrier"): the customer's SIP trunk sends calls to
 * sip:<project_id>@sip.api.openai.com;transport=tls. OpenAI posts a `realtime.call.incoming` webhook here;
 * we map the dialed number to the tenant's inbound agent and accept the call with the agent's session config.
 * Audio flows directly between the carrier and OpenAI. We then open the documented *sideband* WebSocket
 * (wss://api.openai.com/v1/realtime?call_id=…) to speak the compliant opening, collect both transcripts,
 * execute function tools (hangup/refer/booking) and detect the end of the call.
 */

export const WEBHOOK_TOLERANCE_SEC = 5 * 60;

/** Standard Webhooks verification (webhook-id / webhook-timestamp / webhook-signature, secret `whsec_<base64>`). */
export function verifyStandardWebhook(secret: string, headers: { id?: string; timestamp?: string; signature?: string }, rawBody: Buffer | string, nowSec = Math.floor(Date.now() / 1000)): { ok: true } | { ok: false; reason: string } {
  if (!secret) return { ok: false, reason: 'webhook secret not configured' };
  if (!headers.id || !headers.timestamp || !headers.signature) return { ok: false, reason: 'missing signature headers' };
  const ts = Number(headers.timestamp);
  if (!Number.isFinite(ts) || Math.abs(nowSec - ts) > WEBHOOK_TOLERANCE_SEC) return { ok: false, reason: 'timestamp outside tolerance' };
  const key = Buffer.from(secret.startsWith('whsec_') ? secret.slice(6) : secret, 'base64');
  const expected = crypto.createHmac('sha256', key).update(`${headers.id}.${headers.timestamp}.${Buffer.isBuffer(rawBody) ? rawBody.toString('utf8') : rawBody}`).digest();
  const ok = headers.signature.split(' ').some((part) => {
    const [ver, sig] = part.split(',');
    if (ver !== 'v1' || !sig) return false;
    const got = Buffer.from(sig, 'base64');
    return got.length === expected.length && crypto.timingSafeEqual(got, expected);
  });
  return ok ? { ok: true } : { ok: false, reason: 'signature mismatch' };
}

/** Sign a payload the same way (tests + local tooling). */
export function signStandardWebhook(secret: string, id: string, timestamp: number, body: string) {
  const key = Buffer.from(secret.startsWith('whsec_') ? secret.slice(6) : secret, 'base64');
  return `v1,${crypto.createHmac('sha256', key).update(`${id}.${timestamp}.${body}`).digest('base64')}`;
}

/** Replay protection: webhook ids seen within the tolerance window are ignored. */
const seen = new Map<string, number>();
export function markWebhookSeen(id: string): boolean {
  const now = Date.now();
  for (const [k, t] of seen) if (now - t > WEBHOOK_TOLERANCE_SEC * 2000) seen.delete(k);
  if (seen.has(id)) return false;
  seen.set(id, now);
  return true;
}

export function forgetWebhook(id: string) {
  seen.delete(id);
}

export function sipHeader(headers: { name?: string; value?: string }[] | undefined, name: string): string | null {
  return headers?.find((h) => h.name?.toLowerCase() === name.toLowerCase())?.value ?? null;
}

/** "Name" <sip:+14155550123@host;user=phone> → +14155550123 (also tel: URIs and bare numbers). */
export function numberFromSipHeader(v: string | null): string | null {
  if (!v) return null;
  const m = v.match(/(?:sips?|tel):\+?(\d{6,15})/i) ?? v.match(/\+?(\d{6,15})/);
  return m ? `+${m[1]}` : null;
}

async function openaiRequest(apiKey: string, path: string, body?: unknown) {
  const res = await fetch(`${config.OPENAI_BASE_URL.replace(/\/$/, '')}${path}`, {
    method: 'POST',
    headers: { authorization: `Bearer ${apiKey}`, 'content-type': 'application/json' },
    body: body === undefined ? undefined : JSON.stringify(body),
    signal: AbortSignal.timeout(10_000),
  });
  if (!res.ok) throw new Error(`OpenAI ${path} failed (${res.status}): ${(await res.text()).slice(0, 200)}`);
}

export function openaiSipController(apiKey: string, openaiCallId: string): CallController {
  const id = encodeURIComponent(openaiCallId);
  return {
    hangup: () => openaiRequest(apiKey, `/realtime/calls/${id}/hangup`),
    async transfer(target) {
      const uri = target.startsWith('sip:') || target.startsWith('tel:') ? target : `tel:${target}`;
      await openaiRequest(apiKey, `/realtime/calls/${id}/refer`, { target_uri: uri });
      return true;
    },
  };
}

export type SipWebhookResult = { status: number; body: Record<string, unknown> };

/** Handle a verified OpenAI webhook event. */
export async function handleOpenAISipEvent(event: any): Promise<SipWebhookResult> {
  if (event?.type !== 'realtime.call.incoming') return { status: 200, body: { ignored: true } };
  const openaiCallId = String(event.data?.call_id ?? '');
  if (!openaiCallId) return { status: 400, body: { error: 'missing call_id' } };
  const headers = event.data?.sip_headers as { name: string; value: string }[] | undefined;
  const to = numberFromSipHeader(sipHeader(headers, 'To'));
  const from = numberFromSipHeader(sipHeader(headers, 'From'));

  const [number] = to ? await db.select().from(phoneNumbers).where(and(eq(phoneNumbers.numberE164, to), isNotNull(phoneNumbers.tenantId))) : [];
  // The tenant's key accepts the call (tenant → platform → env); without any key we cannot answer at all.
  const cred = await resolveCredential('openai', number?.tenantId ?? null);
  const apiKey = cred?.secrets.apiKey;
  if (!apiKey) {
    logger.warn({ to }, 'openai sip: no OpenAI API key to accept/reject the call');
    return { status: 200, body: { accepted: false, reason: 'no_api_key' } };
  }
  const reject = async (status: number, reason: string) => {
    await openaiRequest(apiKey, `/realtime/calls/${encodeURIComponent(openaiCallId)}/reject`, { status_code: status }).catch((e) => logger.warn({ err: (e as Error).message }, 'openai sip reject failed'));
    return { status: 200, body: { accepted: false, reason } };
  };
  if (!(await isPluginEnabled('sip_trunking')) || !(await isPluginEnabled('realtime_voice'))) return reject(503, 'plugin_disabled');
  if (!number?.tenantId || !number.inboundAgentId) return reject(404, 'number_not_routed');
  const tenantId = number.tenantId;
  const [tenant] = await db.select().from(tenants).where(eq(tenants.id, tenantId));
  if (!tenant || ['suspended', 'closed'].includes(tenant.status)) return reject(403, 'tenant_inactive');
  const hours = number.businessHours as { enabled?: boolean; start: string; end: string; weekdays: number[]; timezone: string } | null;
  if (hours?.enabled && !isWithinWindow(new Date(), hours.timezone || tenant.timezone, hours.weekdays, hours.start, hours.end)) return reject(480, 'after_hours');

  const [agentRow] = await db.select().from(agents).where(and(eq(agents.id, number.inboundAgentId), eq(agents.tenantId, tenantId)));
  if (!agentRow) return reject(404, 'agent_missing');
  if (agentRow.status === 'paused') return reject(480, 'agent_inactive');
  const [contact] = from ? await db.select().from(contacts).where(and(eq(contacts.tenantId, tenantId), eq(contacts.phoneE164, from))) : [];
  const reserve = await estimateReserve(300);
  const inserted = await db
    .insert(calls)
    .values({
      tenantId,
      agentId: agentRow.id,
      agentVersion: agentRow.publishedVersion ?? null,
      contactId: contact?.id ?? null,
      direction: 'inbound',
      channel: 'sip',
      engine: 'openai_realtime',
      sipTrunkId: number.sipTrunkId ?? null,
      provider: 'openai',
      providerCallId: openaiCallId,
      fromNumber: from,
      toNumber: to,
      status: 'in_progress',
      startedAt: new Date(),
      answeredAt: new Date(),
      creditsReserved: reserve,
      recordingEnabled: false, // audio never transits VoxPilot on OpenAI SIP; transcripts come from the sideband.
      idempotencyKey: `openai_sip:${openaiCallId}`,
    })
    .onConflictDoNothing()
    .returning();
  if (!inserted[0]) return { status: 200, body: { duplicate: true } };
  const callId = inserted[0].id;
  try {
    await reserveForCall(tenantId, callId, reserve);
  } catch {
    await applyCallStatus(callId, 'failed', { dedupeKey: `${callId}:sip-credits`, failureCode: 'insufficient_credits', failureReason: 'Not enough credits to answer' });
    return reject(486, 'insufficient_credits');
  }
  await applyCallStatus(callId, 'in_progress', { dedupeKey: `${callId}:sip-answered` });

  const rc = await loadRealtimeContext(callId);
  if (!rc) return reject(500, 'agent_unavailable');
  const cfg = rc.agent.config;
  const session = buildRealtimeSession({
    model: cfg.realtime.model,
    reasoningEffort: cfg.realtime.reasoningEffort,
    instructions: rc.instructions,
    voice: cfg.realtime.voice,
    silenceMs: cfg.behavior.turnTimeoutSec * 1000,
    mulaw: false,
    allowInterruptions: cfg.behavior.allowInterruptions,
    tools: realtimeTools(cfg.tools, cfg.behavior.escalationEnabled, cfg.booking),
  });
  try {
    await openaiRequest(apiKey, `/realtime/calls/${encodeURIComponent(openaiCallId)}/accept`, session);
  } catch (err) {
    await applyCallStatus(callId, 'failed', { dedupeKey: `${callId}:sip-accept`, failureCode: 'accept_failed', failureReason: (err as Error).message });
    return { status: 200, body: { accepted: false, reason: 'accept_failed' } };
  }
  await addCallEvent(callId, tenantId, 'engine.selected', { engine: 'openai_realtime', channel: 'sip', transport: 'openai_sip' }, `${callId}:engine`);
  // OpenAI SIP audio flows carrier ↔ OpenAI directly; there is no media path to mix ambience into.
  await recordAmbience(callId, tenantId, cfg.ambience, 'unsupported');
  void runSideband(callId, openaiCallId, apiKey, rc);
  return { status: 200, body: { accepted: true, callId } };
}

/** Sideband control channel for an accepted OpenAI SIP call; its close marks the end of the call. */
async function runSideband(callId: string, openaiCallId: string, apiKey: string, rc: NonNullable<Awaited<ReturnType<typeof loadRealtimeContext>>>) {
  const control = openaiSipController(apiKey, openaiCallId);
  let bridge: OpenAIRealtimeBridge | null = null;
  let done = false;
  const complete = async (reason: string) => {
    if (done) return;
    done = true;
    clearTimeout(maxTimer);
    bridge?.close();
    await applyCallStatus(callId, 'completed', { dedupeKey: `${callId}:sip-ended`, payload: { reason } });
  };
  const maxTimer = setTimeout(() => {
    void control.hangup().catch(() => undefined);
    void complete('max_duration');
  }, rc.agent.config.behavior.maxDurationSec * 1000);
  const handlers = createCallHandlers(rc, control, () => bridge, (reason) => void complete(reason));
  bridge = new OpenAIRealtimeBridge({
    url: realtimeWsUrl(config.OPENAI_BASE_URL, { callId: openaiCallId }),
    apiKey,
    session: null,
    leg: null,
    greeting: rc.opening,
    allowInterruptions: rc.agent.config.behavior.allowInterruptions,
    handlers: { ...handlers, onClose: (reason) => void complete(reason) },
  });
  try {
    await bridge.start();
  } catch (err) {
    // Without the sideband the call still runs on OpenAI, but transcripts/tools are unavailable; end it cleanly.
    await addCallEvent(callId, rc.call.tenantId, 'engine.error', { engine: 'openai_realtime', message: `Sideband connection failed: ${(err as Error).message}` });
    await control.hangup().catch(() => undefined);
    await complete('sideband_failed');
  }
}
