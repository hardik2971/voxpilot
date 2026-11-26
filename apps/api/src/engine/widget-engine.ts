import { and, eq } from 'drizzle-orm';
import { widgetSettingsSchema } from '@voxpilot/shared';
import { config } from '../config';
import { db } from '../db/client';
import { calls, widgets } from '../db/schema';
import { hmacSha256Hex, sha256, timingSafeEqualStr } from '../lib/crypto';
import { logger } from '../lib/logger';
import { synthesize } from '../providers/voice';
import { hasObject, putObject, signObjectAccess } from '../services/storage';
import { applyCallStatus } from './call-lifecycle';
import { onInterval } from './hooks';
import { finalizeCall } from './post-call';
import type { RuntimeAgent } from './agent-runtime';
import type { ConversationEntry } from './insights';

/**
 * Website voice widget engine: signed session tokens, cached TTS for agent replies,
 * session finalization (shared by the public API and the abandoned-session sweeper).
 */

const TOKEN_SECRET = () => `${config.SESSION_SECRET}:widget-session`;

export interface WidgetSessionClaims {
  /** calls.id */
  s: string;
  /** widgets.id */
  w: string;
  /** tenant id */
  t: string;
  /** Origin the session was created from ('' when none). */
  o: string;
  /** Expiry (unix seconds). */
  e: number;
}

/** Short-lived HMAC-signed session token, scoped to one call + widget + origin. */
export function signWidgetSession(claims: Omit<WidgetSessionClaims, 'e'>, ttlSec: number): { token: string; expiresAt: Date } {
  const e = Math.floor(Date.now() / 1000) + ttlSec;
  const payload = Buffer.from(JSON.stringify({ ...claims, e })).toString('base64url');
  return { token: `ws1.${payload}.${hmacSha256Hex(TOKEN_SECRET(), payload)}`, expiresAt: new Date(e * 1000) };
}

export function verifyWidgetSession(token: string | undefined | null): WidgetSessionClaims | null {
  if (!token || token.length > 2048) return null;
  const [v, payload, sig] = token.split('.');
  if (v !== 'ws1' || !payload || !sig) return null;
  if (!timingSafeEqualStr(hmacSha256Hex(TOKEN_SECRET(), payload), sig)) return null;
  try {
    const c = JSON.parse(Buffer.from(payload, 'base64url').toString('utf8')) as WidgetSessionClaims;
    if (!c.s || !c.w || !c.t || typeof c.e !== 'number' || c.e < Math.floor(Date.now() / 1000)) return null;
    return c;
  } catch {
    return null;
  }
}

export function widgetSettings(raw: unknown) {
  return widgetSettingsSchema.parse(raw ?? {});
}

/**
 * Agent voice for a widget reply. Returns a short-lived signed path served by the public widget
 * API, or null when no ElevenLabs voice/key is available (the embed then uses speechSynthesis).
 * Audio is cached per (voice, settings, text) so repeated greetings cost nothing.
 */
export async function widgetReplyAudio(tenantId: string, agent: RuntimeAgent, text: string): Promise<string | null> {
  const v = agent.config.voice;
  if (!v?.voiceId || v.voiceId.startsWith('demo-') || !text.trim()) return null;
  const hash = sha256(JSON.stringify([v.voiceId, v.model, v.stability, v.similarityBoost, v.style, v.speed, text])).slice(0, 40);
  const key = `tenants/${tenantId}/tts-cache/${hash}.mp3`;
  try {
    if (!(await hasObject(key))) {
      const audio = await synthesize(tenantId, v.voiceId, text, v);
      if (!audio) return null;
      await putObject(key, audio.audio, { contentType: 'audio/mpeg' });
    }
    const { token } = signObjectAccess(key, { ttlSec: 600, mimeType: 'audio/mpeg', tenantId });
    return `/api/v1/widget/audio/${token}`;
  } catch (err) {
    logger.warn({ err, tenantId }, 'widget TTS failed; falling back to browser speech');
    return null;
  }
}

export type WidgetEndReason = 'visitor_ended' | 'agent_ended' | 'max_duration' | 'abandoned';

/**
 * End a widget session: mark the call completed (idempotent), bill only when the visitor spoke,
 * then run the same post-call pipeline as phone calls (transcript, insights, keywords, CRM,
 * credit settlement, call.completed + widget.conversation.completed events).
 */
export async function finalizeWidgetSession(callId: string, reason: WidgetEndReason, opts: { waitMs?: number } = {}): Promise<boolean> {
  const [call] = await db.select().from(calls).where(and(eq(calls.id, callId), eq(calls.channel, 'widget')));
  if (!call) return false;
  if (call.status === 'in_progress') {
    const [w] = call.widgetId ? await db.select({ settings: widgets.settings }).from(widgets).where(eq(widgets.id, call.widgetId)) : [];
    const maxSec = widgetSettings(w?.settings).maxSessionSec;
    const started = call.answeredAt ?? call.createdAt;
    const conv = (call.conversation ?? []) as ConversationEntry[];
    const lastAt = conv.length ? Math.max(...conv.map((c) => Number(c.at) || 0)) : 0;
    const elapsed = Math.round((Date.now() - started.getTime()) / 1000);
    // Abandoned sessions are billed up to the last activity, not the time the sweeper noticed.
    const durationSec = Math.max(0, Math.min(maxSec, reason === 'abandoned' ? Math.ceil(lastAt) + 5 : elapsed));
    const r = await applyCallStatus(callId, 'completed', { dedupeKey: `widget:${callId}:completed`, durationSec, payload: { reason } });
    if (r.applied && !conv.some((c) => c.speaker === 'caller')) {
      await db.update(calls).set({ billableSec: 0 }).where(eq(calls.id, callId));
    }
  }
  const run = finalizeCall(callId).catch((err) => logger.error({ err, callId }, 'widget post-call failed (the queued finalize job will retry)'));
  // Bounded wait: the response should not hang on a slow LLM; the queued finalize job is the backstop.
  await Promise.race([run, new Promise((r) => setTimeout(r, opts.waitMs ?? 8000))]);
  return true;
}

/** Finalize sessions that hit their max duration or whose visitor disappeared (tab closed). */
export async function sweepWidgetSessions(now = Date.now()) {
  const open = await db
    .select({ id: calls.id, answeredAt: calls.answeredAt, createdAt: calls.createdAt, updatedAt: calls.updatedAt, settings: widgets.settings })
    .from(calls)
    .leftJoin(widgets, eq(widgets.id, calls.widgetId))
    .where(and(eq(calls.channel, 'widget'), eq(calls.status, 'in_progress')))
    .limit(500);
  let closed = 0;
  for (const c of open) {
    const maxSec = widgetSettings(c.settings).maxSessionSec;
    const started = (c.answeredAt ?? c.createdAt).getTime();
    const idleMs = now - c.updatedAt.getTime();
    const overMax = now - started > (maxSec + 15) * 1000;
    const abandoned = idleMs > IDLE_TIMEOUT_MS;
    if (!overMax && !abandoned) continue;
    await finalizeWidgetSession(c.id, overMax ? 'max_duration' : 'abandoned', { waitMs: 0 }).catch((err) => logger.warn({ err, callId: c.id }, 'widget sweep failed'));
    closed++;
  }
  return closed;
}

/** A session with no turns for this long is treated as abandoned. */
export const IDLE_TIMEOUT_MS = 3 * 60_000;

onInterval('widget.sessions.sweep', 30_000, async () => {
  const n = await sweepWidgetSessions();
  if (n) logger.info({ closed: n }, 'finalized idle/expired widget sessions');
});

