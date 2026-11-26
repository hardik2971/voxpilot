import { eq } from 'drizzle-orm';
import { TERMINAL_CALL_STATUSES, type CallStatus } from '@voxpilot/shared';
import { db } from '../db/client';
import { callEvents, calls } from '../db/schema';
import { enqueue } from '../queue/queue';
import { emitEvent } from '../services/events';
import type { NormalizedCallStatus } from '../providers/telephony/types';

const ORDER: Record<CallStatus, number> = { queued: 0, initiated: 1, ringing: 2, in_progress: 3, completed: 4, busy: 4, no_answer: 4, failed: 4, canceled: 4 };

export function isTerminal(status: string) {
  return TERMINAL_CALL_STATUSES.includes(status as CallStatus);
}

export interface StatusUpdate {
  /** Unique per provider delivery, e.g. `${CallSid}:${CallStatus}:${SequenceNumber}`. Duplicate deliveries are ignored. */
  dedupeKey: string;
  at?: Date;
  durationSec?: number;
  failureCode?: string;
  failureReason?: string;
  answeredBy?: string;
  payload?: Record<string, unknown>;
}

/**
 * Call state machine. Idempotent: every provider event is persisted once (unique dedupe key);
 * duplicates and out-of-order regressions never change state, credits or side effects.
 */
export async function applyCallStatus(callId: string, status: NormalizedCallStatus, u: StatusUpdate): Promise<{ applied: boolean; status: string }> {
  return db.transaction(async (tx) => {
    const [call] = await tx.select().from(calls).where(eq(calls.id, callId)).for('update');
    if (!call) return { applied: false, status: 'missing' };
    const inserted = await tx
      .insert(callEvents)
      .values({ callId, tenantId: call.tenantId, eventType: `status.${status}`, dedupeKey: u.dedupeKey, payload: u.payload ?? {}, occurredAt: u.at ?? new Date() })
      .onConflictDoNothing()
      .returning({ id: callEvents.id });
    if (!inserted.length) return { applied: false, status: call.status };
    if (isTerminal(call.status) || ORDER[status as CallStatus] <= ORDER[call.status as CallStatus]) return { applied: false, status: call.status };

    const at = u.at ?? new Date();
    const patch: Partial<typeof calls.$inferInsert> = { status, updatedAt: new Date() };
    if (status === 'initiated' && !call.startedAt) patch.startedAt = at;
    if (status === 'in_progress') patch.answeredAt = at;
    if (isTerminal(status)) {
      patch.endedAt = at;
      const answeredAt = call.answeredAt;
      const duration = u.durationSec ?? (answeredAt ? Math.max(0, Math.round((at.getTime() - answeredAt.getTime()) / 1000)) : 0);
      patch.durationSec = duration;
      patch.billableSec = answeredAt || status === 'completed' ? duration : 0;
      if (u.failureCode) patch.failureCode = u.failureCode;
      if (u.failureReason) patch.failureReason = u.failureReason.slice(0, 500);
      if (u.answeredBy?.startsWith('machine')) patch.disposition = 'voicemail';
    }
    await tx.update(calls).set(patch).where(eq(calls.id, callId));

    const base = { callId, campaignId: call.campaignId, contactId: call.contactId, agentId: call.agentId, direction: call.direction, provider: call.provider, providerCallId: call.providerCallId };
    if (status === 'ringing') await emitEvent(call.tenantId, 'call.ringing', base, { tx, dedupeKey: `call.ringing:${callId}` });
    if (status === 'in_progress') await emitEvent(call.tenantId, 'call.answered', base, { tx, dedupeKey: `call.answered:${callId}` });
    if (isTerminal(status)) await enqueue('calls.finalize', { callId }, { tx, tenantId: call.tenantId, dedupeKey: `finalize:${callId}`, delayMs: 300 });
    return { applied: true, status };
  });
}

/** Append a conversation turn (agent or caller) to the live call log. */
export async function appendConversation(callId: string, entry: { speaker: 'agent' | 'caller'; text: string; at: number; action?: string; meta?: Record<string, unknown> }) {
  await db.transaction(async (tx) => {
    const [call] = await tx.select({ conversation: calls.conversation }).from(calls).where(eq(calls.id, callId)).for('update');
    if (!call) return;
    await tx
      .update(calls)
      .set({ conversation: [...(call.conversation ?? []), entry as any], updatedAt: new Date() })
      .where(eq(calls.id, callId));
  });
}

/**
 * Record a call action (end/escalate/dnc/book_appointment/callback) taken by a realtime engine tool call.
 * The action is attached to the latest untagged agent turn so post-call insights treat it exactly like a
 * pipeline turn; when there is no such turn a short note is appended instead.
 */
export async function tagConversationAction(callId: string, action: string, meta: Record<string, unknown> = {}, note?: string, at = 0) {
  await db.transaction(async (tx) => {
    const [call] = await tx.select({ conversation: calls.conversation }).from(calls).where(eq(calls.id, callId)).for('update');
    if (!call) return;
    const conv = [...((call.conversation ?? []) as any[])];
    let idx = -1;
    for (let i = conv.length - 1; i >= 0; i--) {
      if (conv[i]?.speaker === 'agent') {
        idx = conv[i].action ? -1 : i;
        break;
      }
      if (conv[i]?.speaker === 'caller') break;
    }
    if (idx >= 0) conv[idx] = { ...conv[idx], action, meta: { ...(conv[idx].meta ?? {}), ...meta } };
    else conv.push({ speaker: 'agent', text: note ?? `(${action.replace(/_/g, ' ')})`, at, action, meta });
    await tx.update(calls).set({ conversation: conv, updatedAt: new Date() }).where(eq(calls.id, callId));
  });
}

/** Non-status timeline event on a call (engine selection, fallbacks, bridge errors). Idempotent per dedupe key. */
export async function addCallEvent(callId: string, tenantId: string, eventType: string, payload: Record<string, unknown>, dedupeKey?: string) {
  await db
    .insert(callEvents)
    .values({ callId, tenantId, eventType, dedupeKey: dedupeKey ?? `${callId}:${eventType}:${Date.now()}:${Math.random().toString(36).slice(2, 8)}`, payload })
    .onConflictDoNothing();
}
