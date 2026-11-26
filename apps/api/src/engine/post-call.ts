import { and, eq, inArray, sql } from 'drizzle-orm';
import type { CallDisposition, LeadStage } from '@voxpilot/shared';
import { db } from '../db/client';
import { appointments, callInsights, calls, campaignContacts, campaignEvents, campaigns, contacts, providerUsage, recordings, suppressionEntries, tasks, tenants, transcripts, widgets } from '../db/schema';
import { logger } from '../lib/logger';
import { parseNaturalTime } from '../lib/natural-time';
import { addDays, addMinutes } from '../lib/time';
import { registerJob } from '../queue/queue';
import { settleCall } from '../services/credits';
import { emitEvent } from '../services/events';
import { notify } from '../services/notifications';
import { bookAppointment, parseWhen, resolveRules } from '../services/scheduling';
import { getSettings } from '../services/settings';
import { loadRuntimeAgent } from './agents';
import { analyzeConversation, type CallInsightResult, type ConversationEntry } from './insights';

const LEAD_STAGE_RANK: Record<LeadStage, number> = { new: 0, contacted: 1, qualified: 2, appointment: 3, converted: 4, lost: 1 };

function nextLeadStage(current: string, disposition: CallDisposition, qualified: boolean): LeadStage {
  const cur = (current as LeadStage) ?? 'new';
  let target: LeadStage = 'contacted';
  if (disposition === 'appointment_booked') target = 'appointment';
  else if (qualified || disposition === 'qualified') target = 'qualified';
  else if (disposition === 'not_interested' || disposition === 'do_not_call') target = 'lost';
  if (cur === 'converted') return cur;
  if (target === 'lost') return LEAD_STAGE_RANK[cur] >= 2 ? cur : 'lost';
  return LEAD_STAGE_RANK[target] > LEAD_STAGE_RANK[cur] ? target : cur;
}

function transcriptFrom(conv: ConversationEntry[]) {
  let t = 0;
  const segments = conv.map((c) => {
    const dur = Math.max(1.5, c.text.split(/\s+/).length / 2.6);
    const start = c.at ?? t;
    t = start + dur;
    return { speaker: c.speaker === 'agent' ? 'agent' : 'caller', text: c.text, startSec: Number(start.toFixed(1)), endSec: Number((start + dur).toFixed(1)) };
  });
  return { segments, text: segments.map((s) => `${s.speaker === 'agent' ? 'Agent' : 'Caller'}: ${s.text}`).join('\n') };
}

/**
 * Post-call processing worker. Runs once per call (dedupe key + settledAt guard):
 * transcript → AI insights → credit settlement → CRM updates → campaign progress → events.
 */
export async function finalizeCall(callId: string) {
  const [call] = await db.select().from(calls).where(eq(calls.id, callId));
  if (!call || call.settledAt) return;
  const [tenant] = await db.select().from(tenants).where(eq(tenants.id, call.tenantId));
  const [contact] = call.contactId ? await db.select().from(contacts).where(eq(contacts.id, call.contactId)) : [];
  const agent = call.agentId ? await loadRuntimeAgent(call.agentId, call.isTest ? null : call.agentVersion) : null;
  const conv = (call.conversation ?? []) as ConversationEntry[];
  const answered = !!call.answeredAt && call.status === 'completed';
  const settings = await getSettings();

  let insights: CallInsightResult | null = null;
  // Widget sessions where the visitor never spoke have nothing to analyze.
  const visitorSpoke = call.channel !== 'widget' || conv.some((c) => c.speaker === 'caller');
  if (answered && agent && conv.length && call.disposition !== 'voicemail' && visitorSpoke) {
    insights = await analyzeConversation(call.tenantId, conv, agent.config, contact ? `${contact.firstName} ${contact.lastName}`.trim() : '', call.id);
  }
  const disposition: CallDisposition = (call.disposition as CallDisposition) ?? insights?.disposition ?? (call.status === 'completed' ? 'completed' : call.status === 'canceled' ? 'failed' : (call.status as CallDisposition));
  const minutes = answered ? Math.ceil(call.billableSec / 60) : 0;
  const creditsCharged = minutes * settings.pricing.creditsPerMinute;
  const rates = settings.providerCostRates as Record<string, number>;
  const providerCost = minutes * ((rates[`${call.provider}PerMinute`] ?? 0) + (call.provider === 'simulator' ? 0 : rates.elevenlabsPerMinute ?? 0) + (call.provider === 'simulator' ? 0 : rates.openaiPerMinute ?? 0));

  await db.transaction(async (tx) => {
    const [locked] = await tx.select({ settledAt: calls.settledAt }).from(calls).where(eq(calls.id, callId)).for('update');
    if (locked?.settledAt) return;

    if (answered && conv.length) {
      const { segments, text } = transcriptFrom(conv);
      await tx
        .insert(transcripts)
        .values({ callId, tenantId: call.tenantId, segments, text, language: agent?.language ?? 'en-US', source: call.provider === 'simulator' ? 'simulator' : 'conversation_log' })
        .onConflictDoNothing();
    }
    if (insights) {
      await tx
        .insert(callInsights)
        .values({
          callId,
          tenantId: call.tenantId,
          summary: insights.summary,
          sentiment: insights.sentiment,
          sentimentScore: insights.sentimentScore,
          sentimentSource: insights.sentimentSource,
          leadScore: insights.leadScore,
          leadTemperature: insights.leadTemperature,
          qualified: insights.qualified,
          keywords: insights.keywords,
          extracted: insights.extracted,
          nextAction: insights.nextAction,
          model: insights.model,
        })
        .onConflictDoNothing();
    }
    // Simulator recordings are generated lazily on first authorized access (no audio is stored unless allowed).
    if (answered && call.provider === 'simulator' && call.recordingEnabled && call.recordingConsent) {
      const policy = (tenant?.recordingPolicy ?? {}) as { retentionDays?: number };
      await tx
        .insert(recordings)
        .values({ callId, tenantId: call.tenantId, storageKey: `tenants/${call.tenantId}/recordings/${callId}.wav`, source: 'simulator', durationSec: call.durationSec, mimeType: 'audio/wav', retentionUntil: addDays(new Date(), policy.retentionDays ?? 90) })
        .onConflictDoNothing();
    }

    await settleCall(call.tenantId, callId, call.creditsReserved, creditsCharged, `Call ${minutes} min (${Math.floor(call.billableSec / 60)}m ${call.billableSec % 60}s) to ${call.toNumber ?? 'contact'}`, tx);
    if (minutes > 0) {
      await tx.insert(providerUsage).values({ tenantId: call.tenantId, provider: call.provider, usageType: 'telephony_minutes', quantity: minutes, unit: 'minutes', costMinor: providerCost, callId });
    }
    await tx.update(calls).set({ disposition, creditsCharged, providerCostMinor: providerCost, settledAt: new Date(), updatedAt: new Date() }).where(eq(calls.id, callId));

    // ---- CRM updates
    if (contact) {
      const patch: Partial<typeof contacts.$inferInsert> = { lastCalledAt: call.endedAt ?? new Date(), updatedAt: new Date() };
      if (answered) {
        patch.leadStage = nextLeadStage(contact.leadStage, disposition, insights?.qualified ?? false);
        if (insights) {
          patch.leadScore = insights.leadScore;
          patch.leadTemperature = insights.leadTemperature;
        }
      }
      if (disposition === 'do_not_call') {
        patch.consentStatus = 'revoked';
        await tx.insert(suppressionEntries).values({ tenantId: call.tenantId, phoneE164: contact.phoneE164, reason: 'Requested during call', source: 'call_outcome' }).onConflictDoNothing();
      }
      await tx.update(contacts).set(patch).where(eq(contacts.id, contact.id));
      const bookAction = conv.find((c) => c.action === 'book_appointment');
      if (disposition === 'appointment_booked') {
        // Agents book live during the call (conflict-checked by the scheduling service); only fall back
        // to booking here when no appointment was created for this call (legacy/scripted conversations).
        const [existing] = await tx.select({ id: appointments.id, notes: appointments.notes }).from(appointments).where(and(eq(appointments.tenantId, call.tenantId), eq(appointments.callId, callId))).limit(1);
        if (existing) {
          if (!existing.notes && insights?.summary) await tx.update(appointments).set({ notes: insights.summary.slice(0, 2000) }).where(eq(appointments.id, existing.id));
        } else {
          const tz = agent ? resolveRules(agent.config.booking, agent.timezone ?? tenant?.timezone ?? 'UTC').timezone : (tenant?.timezone ?? 'UTC');
          const when = (bookAction?.meta?.when as string) ?? '';
          const startsAt = parseWhen(when, tz, call.endedAt ?? new Date())?.date ?? parseNaturalTime(when, tz, call.endedAt ?? new Date());
          const r = await bookAppointment({
            tenantId: call.tenantId,
            contactId: contact.id,
            startsAt,
            title: `Consultation with ${contact.firstName} ${contact.lastName}`.trim(),
            notes: insights?.summary ?? '',
            agentId: call.agentId,
            callId,
            campaignId: call.campaignId,
            // Overlap/capacity are always enforced; hours/notice only when the agent has booking rules.
            rules: agent?.config.tools.includes('book_appointment') ? { ...resolveRules(agent.config.booking, tz), enforceWindow: false } : null,
            by: 'call',
            source: 'call',
            tx,
            now: call.endedAt ?? new Date(),
          });
          if (!r.ok) {
            await tx
              .insert(tasks)
              .values({ tenantId: call.tenantId, contactId: contact.id, callId, type: 'follow_up', title: `Confirm appointment time with ${contact.firstName} ${contact.lastName}`.trim() + ` — requested "${when.slice(0, 80)}" (${r.message.toLowerCase()})`, dueAt: addMinutes(new Date(), 60), source: 'call_outcome', dedupeKey: `call-appt:${callId}` })
              .onConflictDoNothing();
          }
        }
      }
      const cbAction = conv.find((c) => c.action === 'callback');
      if (disposition === 'callback_requested' || disposition === 'escalated') {
        await tx
          .insert(tasks)
          .values({
            tenantId: call.tenantId,
            contactId: contact.id,
            callId,
            type: disposition === 'escalated' ? 'follow_up' : 'callback',
            title: disposition === 'escalated' ? `Personal follow-up: ${contact.firstName} asked for a team member` : `Call back ${contact.firstName} ${contact.lastName}`.trim(),
            dueAt: cbAction ? parseNaturalTime(cbAction.meta?.when as string, tenant?.timezone ?? 'UTC') : addMinutes(new Date(), 60 * 24),
            source: 'call_outcome',
            dedupeKey: `call-task:${callId}`,
          })
          .onConflictDoNothing();
      }
    }

    // ---- Campaign progress & retry policy
    if (call.campaignContactId && call.campaignId) {
      const [cc] = await tx.select().from(campaignContacts).where(eq(campaignContacts.id, call.campaignContactId)).for('update');
      const [camp] = await tx.select().from(campaigns).where(eq(campaigns.id, call.campaignId));
      if (cc && camp && cc.lastCallId === callId) {
        const retry = camp.retry as { maxAttempts: number; retryDelayMinutes: number; backoffMultiplier: number; retryOn: string[] };
        const outcomeKey = disposition === 'voicemail' ? 'voicemail' : call.status;
        const retryable = !answered || disposition === 'voicemail' ? (retry.retryOn ?? []).includes(outcomeKey) : false;
        let status = answered && disposition !== 'voicemail' ? 'completed' : 'failed';
        let nextAttemptAt: Date | null = null;
        if (retryable && cc.attempts < (retry.maxAttempts ?? 1) && !['cancelled', 'completed', 'failed'].includes(camp.status)) {
          status = 'retry_scheduled';
          nextAttemptAt = addMinutes(new Date(), (retry.retryDelayMinutes ?? 60) * Math.pow(retry.backoffMultiplier ?? 1, cc.attempts - 1));
        }
        if (disposition === 'do_not_call') status = 'completed';
        await tx.update(campaignContacts).set({ status, nextAttemptAt, lastOutcome: disposition, updatedAt: new Date() }).where(eq(campaignContacts.id, cc.id));
      }
    }

    const payload = {
      call: { id: callId, status: call.status, disposition, durationSec: call.durationSec, direction: call.direction, channel: call.channel, provider: call.provider, providerCallId: call.providerCallId, creditsCharged, isTest: call.isTest, ...(call.widgetId ? { widgetId: call.widgetId } : {}) },
      insights: insights
        ? { summary: insights.summary, sentiment: insights.sentiment, leadScore: insights.leadScore, leadTemperature: insights.leadTemperature, qualified: insights.qualified, keywords: insights.keywords, extracted: insights.extracted, nextAction: insights.nextAction }
        : null,
      contact: contact ? { id: contact.id, firstName: contact.firstName, lastName: contact.lastName, phone: contact.phoneE164, email: contact.email, tags: contact.tags, leadStage: contact.leadStage } : null,
      campaign: call.campaignId ? { id: call.campaignId } : null,
    };
    await emitEvent(call.tenantId, answered ? 'call.completed' : 'call.failed', payload, { tx, dedupeKey: `call.done:${callId}` });
    if (insights?.qualified) await emitEvent(call.tenantId, 'lead.qualified', payload, { tx, dedupeKey: `lead.qualified:${callId}` });

    // ---- Website widget conversations
    if (call.channel === 'widget' && call.widgetId) {
      const [w] = await tx
        .update(widgets)
        .set({ conversationCount: sql`${widgets.conversationCount} + 1`, updatedAt: new Date() })
        .where(and(eq(widgets.id, call.widgetId), eq(widgets.tenantId, call.tenantId)))
        .returning({ id: widgets.id, name: widgets.name });
      const transcript = answered && conv.length ? transcriptFrom(conv).text : '';
      await emitEvent(
        call.tenantId,
        'widget.conversation.completed',
        { ...payload, widget: w ? { id: w.id, name: w.name } : { id: call.widgetId }, transcript: transcript.slice(0, 20_000) },
        { tx, dedupeKey: `widget.done:${callId}` },
      );
    }
  });

  if (call.campaignId) await maybeCompleteCampaign(call.campaignId);
  logger.info({ callId, status: call.status, disposition, credits: creditsCharged }, 'call finalized');
}

export async function maybeCompleteCampaign(campaignId: string) {
  const [camp] = await db.select().from(campaigns).where(eq(campaigns.id, campaignId));
  if (!camp || !['running', 'paused'].includes(camp.status)) return;
  const [open] = await db
    .select({ n: sql<number>`count(*)::int` })
    .from(campaignContacts)
    .where(and(eq(campaignContacts.campaignId, campaignId), inArray(campaignContacts.status, ['pending', 'queued', 'in_progress', 'retry_scheduled'])));
  if ((open?.n ?? 0) > 0 || camp.status === 'paused') return;
  await db.transaction(async (tx) => {
    const updated = await tx
      .update(campaigns)
      .set({ status: 'completed', completedAt: new Date(), updatedAt: new Date() })
      .where(and(eq(campaigns.id, campaignId), eq(campaigns.status, 'running')))
      .returning({ id: campaigns.id });
    if (!updated.length) return;
    await tx.insert(campaignEvents).values({ campaignId, tenantId: camp.tenantId, type: 'completed', message: 'All contacts reached a final state. Campaign completed.' });
    await notify({ tenantId: camp.tenantId, type: 'campaign_completed', level: 'success', title: `Campaign "${camp.name}" completed`, body: 'Open the campaign to review results and analytics.', link: `/app/campaigns/${campaignId}` }, tx);
    await emitEvent(camp.tenantId, 'campaign.completed', { campaignId, name: camp.name }, { tx, dedupeKey: `campaign.completed:${campaignId}` });
  });
}

registerJob('calls.finalize', 'calls', async (data: { callId: string }) => finalizeCall(data.callId));
