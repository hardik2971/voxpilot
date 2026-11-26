import { and, eq, inArray, isNull, lte, notInArray, or, sql } from 'drizzle-orm';
import { complianceSettingsSchema, TERMINAL_CALL_STATUSES } from '@voxpilot/shared';
import { db } from '../db/client';
import { calls, campaignContacts, campaignEvents, campaigns, contacts, phoneNumbers, plans, suppressionEntries, tenants } from '../db/schema';
import { AppError } from '../lib/errors';
import { logger } from '../lib/logger';
import { isWithinWindow } from '../lib/time';
import { getTelephony, type TelephonyProvider } from '../providers/telephony';
import { loadDialableTrunk, trunkTarget } from '../providers/telephony/sip';
import { decideEngine, recordEngine } from '../providers/realtime/engine';
import { isPluginEnabled } from '../services/plugins';
import { loadRuntimeAgent } from './agents';
import { enqueue, registerJob } from '../queue/queue';
import { getBalance, reserveForCall, settleCall } from '../services/credits';
import { emitEvent } from '../services/events';
import { notify } from '../services/notifications';
import { getSettings } from '../services/settings';
import { addCallEvent, applyCallStatus } from './call-lifecycle';
import { recordAmbience } from './ambience';
import { maybeCompleteCampaign } from './post-call';
import { config } from '../config';

const ACTIVE = sql`${calls.status} NOT IN (${sql.join(TERMINAL_CALL_STATUSES.map((s) => sql`${s}`), sql`, `)})`;

export function callbackUrls(callId: string, provider: string = 'twilio') {
  const base = `${config.webhookBaseUrl}/api/v1/webhooks`;
  if (provider === 'plivo') {
    return {
      answerUrl: `${base}/plivo/answer?callId=${callId}`,
      statusCallbackUrl: `${base}/plivo/status?callId=${callId}`,
      recordingCallbackUrl: `${base}/plivo/status?callId=${callId}`,
    };
  }
  return {
    answerUrl: `${base}/twilio/voice?callId=${callId}`,
    statusCallbackUrl: `${base}/twilio/status?callId=${callId}`,
    recordingCallbackUrl: `${base}/twilio/recording?callId=${callId}`,
  };
}

export async function estimateReserve(maxDurationSec: number) {
  const s = await getSettings();
  const minutes = Math.max(s.pricing.minimumReserveMinutes, Math.ceil(maxDurationSec / 60));
  return minutes * s.pricing.creditsPerMinute;
}

export interface OutboundRoute {
  telephony: TelephonyProvider;
  channel: 'phone' | 'sip';
  sipTrunkId: string | null;
  /** Explains a downgrade from the configured route (written to the call timeline). */
  note: string | null;
}

/**
 * Outbound route for an agent + caller-ID number:
 *  - agent.config.telephony.provider 'twilio' | 'plivo' picks that carrier ('default' follows the number/platform);
 *  - 'sip', or a from-number linked to a SIP trunk, originates over the trunk via Twilio (sip:+E164@host).
 * Compliance gates are applied by the callers before this runs and are not affected by the route.
 */
export async function resolveOutboundRoute(tenantId: string, agentId: string | null, agentVersion: number | null, from: typeof phoneNumbers.$inferSelect | null | undefined, opts: { followNumberProvider?: boolean } = {}): Promise<OutboundRoute> {
  const agent = agentId ? await loadRuntimeAgent(agentId, agentVersion) : null;
  const tel = agent?.config.telephony ?? { provider: 'default' as const, sipTrunkId: null };
  const trunkId = tel.sipTrunkId ?? from?.sipTrunkId ?? null;
  if (tel.provider === 'sip' || from?.sipTrunkId) {
    const telephony = await getTelephony(tenantId, 'twilio');
    let note: string | null = null;
    if (!(await isPluginEnabled('sip_trunking'))) note = 'SIP trunking is disabled by the platform administrator; dialing over the PSTN';
    else if (!trunkId) note = 'No SIP trunk is selected; dialing over the PSTN';
    else if (!(await loadDialableTrunk(tenantId, trunkId))) note = 'The selected SIP trunk is unavailable or disabled; dialing over the PSTN';
    else if (!telephony.isSimulated && !telephony.supportsSip) note = `${telephony.name} cannot originate SIP calls; dialing over the PSTN`;
    if (!note) return { telephony, channel: 'sip', sipTrunkId: trunkId, note: telephony.isSimulated ? 'SIP trunk route simulated (no telephony provider connected)' : null };
    return { telephony, channel: 'phone', sipTrunkId: null, note };
  }
  const preferred = tel.provider === 'twilio' || tel.provider === 'plivo' ? tel.provider : (opts.followNumberProvider === false ? null : (from?.provider ?? null));
  const telephony = await getTelephony(tenantId, preferred);
  const note = tel.provider !== 'default' && telephony.name !== tel.provider && !telephony.isSimulated ? `${tel.provider} is not available; using ${telephony.name}` : null;
  return { telephony, channel: 'phone', sipTrunkId: null, note };
}

export interface EligibilityResult {
  ok: boolean;
  reason?: string;
}

/** Per-contact compliance gate applied at validation time AND again right before dialing. */
export async function checkContactEligibility(
  tenant: typeof tenants.$inferSelect,
  contact: typeof contacts.$inferSelect,
  opts: { now?: Date; checkHours?: boolean; suppressed?: Set<string> } = {},
): Promise<EligibilityResult> {
  const compliance = complianceSettingsSchema.parse(tenant.compliance ?? {});
  if (contact.archivedAt) return { ok: false, reason: 'Contact is archived' };
  const suppressed = opts.suppressed
    ? opts.suppressed.has(contact.phoneE164)
    : (await db.select({ id: suppressionEntries.id }).from(suppressionEntries).where(and(eq(suppressionEntries.tenantId, tenant.id), eq(suppressionEntries.phoneE164, contact.phoneE164))).limit(1)).length > 0;
  if (suppressed) return { ok: false, reason: 'Number is on the do-not-call list' };
  if (['denied', 'revoked'].includes(contact.consentStatus)) return { ok: false, reason: 'Consent was denied or revoked' };
  if (compliance.requireConsent && contact.consentStatus !== 'granted') return { ok: false, reason: 'Consent is missing or unknown' };
  if (compliance.allowedCountries.length && contact.country && !compliance.allowedCountries.includes(contact.country)) return { ok: false, reason: `Destination country ${contact.country} is not enabled` };
  if (opts.checkHours !== false) {
    const tz = contact.timezone || tenant.timezone;
    if (!isWithinWindow(opts.now ?? new Date(), tz, [0, 1, 2, 3, 4, 5, 6], compliance.callingHoursStart, compliance.callingHoursEnd)) return { ok: false, reason: 'Outside permitted local calling hours' };
  }
  return { ok: true };
}

/** Tenant-level compliance gate: outbound launch is blocked until required settings are completed. */
export function complianceGaps(tenant: typeof tenants.$inferSelect): string[] {
  const c = complianceSettingsSchema.parse(tenant.compliance ?? {});
  const gaps: string[] = [];
  if (!c.acknowledgedTerms) gaps.push('Acknowledge the calling compliance terms in Settings → Compliance');
  if (!c.dncListReviewed) gaps.push('Confirm your do-not-call list has been reviewed');
  if (!c.aiDisclosureEnabled) gaps.push('Enable the automated/AI voice disclosure');
  if (!c.allowedCountries.length) gaps.push('Select at least one permitted destination country');
  if (['suspended', 'closed', 'past_due'].includes(tenant.status)) gaps.push(`Workspace status is ${tenant.status}`);
  return gaps;
}

async function pauseCampaign(campaignId: string, tenantId: string, reason: string, name: string) {
  const updated = await db.update(campaigns).set({ status: 'paused', pauseReason: reason, updatedAt: new Date() }).where(and(eq(campaigns.id, campaignId), eq(campaigns.status, 'running'))).returning({ id: campaigns.id });
  if (!updated.length) return;
  await db.insert(campaignEvents).values({ campaignId, tenantId, type: 'auto_paused', message: reason });
  await notify({ tenantId, type: 'campaign_paused', level: 'warning', title: `Campaign "${name}" paused`, body: reason, link: `/app/campaigns/${campaignId}`, dedupeKey: `pause:${campaignId}:${new Date().toISOString().slice(0, 13)}` });
  await emitEvent(tenantId, 'campaign.paused', { campaignId, reason, automatic: true });
}

/** Scheduler tick: start scheduled campaigns, enforce windows and limits, enqueue dispatch jobs. */
export async function schedulerTick() {
  const now = new Date();
  const settings = await getSettings();

  // Start scheduled campaigns whose start time arrived.
  const due = await db.select().from(campaigns).where(eq(campaigns.status, 'scheduled'));
  for (const c of due) {
    const startAt = c.schedule?.startAt ? new Date(c.schedule.startAt) : null;
    if (!startAt || startAt <= now) {
      await db.update(campaigns).set({ status: 'running', startedAt: now, updatedAt: now }).where(eq(campaigns.id, c.id));
      await db.insert(campaignEvents).values({ campaignId: c.id, tenantId: c.tenantId, type: 'started', message: 'Scheduled start time reached. Campaign is running.' });
      await emitEvent(c.tenantId, 'campaign.started', { campaignId: c.id, name: c.name });
    }
  }

  const running = await db.select().from(campaigns).where(eq(campaigns.status, 'running'));
  if (!running.length) return;
  const [globalActive] = await db.select({ n: sql<number>`count(*)::int` }).from(calls).where(ACTIVE);
  let globalCapacity = settings.limits.globalMaxConcurrentCalls - (globalActive?.n ?? 0);

  for (const camp of running) {
    if (globalCapacity <= 0) break;
    try {
      const endAt = camp.schedule?.endAt ? new Date(camp.schedule.endAt) : null;
      if (endAt && endAt < now) {
        await db
          .update(campaignContacts)
          .set({ status: 'skipped', skipReason: 'Campaign end date passed', updatedAt: now })
          .where(and(eq(campaignContacts.campaignId, camp.id), inArray(campaignContacts.status, ['pending', 'retry_scheduled'])));
        await maybeCompleteCampaign(camp.id);
        continue;
      }
      const sched = camp.schedule as { weekdays?: number[]; windowStart?: string; windowEnd?: string };
      if (!isWithinWindow(now, camp.timezone, sched.weekdays ?? [1, 2, 3, 4, 5], sched.windowStart ?? '09:00', sched.windowEnd ?? '18:00')) continue;

      const [tenant] = await db.select().from(tenants).where(eq(tenants.id, camp.tenantId));
      if (!tenant || ['suspended', 'closed'].includes(tenant.status)) {
        await pauseCampaign(camp.id, camp.tenantId, 'Workspace is not active', camp.name);
        continue;
      }
      const [plan] = tenant.planId ? await db.select().from(plans).where(eq(plans.id, tenant.planId)) : [];
      const tenantLimit = plan?.limits?.concurrentCalls ?? 2;
      const [tActive] = await db.select({ n: sql<number>`count(*)::int` }).from(calls).where(and(eq(calls.tenantId, camp.tenantId), ACTIVE));
      const [cActive] = await db.select({ n: sql<number>`count(*)::int` }).from(calls).where(and(eq(calls.campaignId, camp.id), ACTIVE));
      let capacity = Math.min(camp.maxConcurrent - (cActive?.n ?? 0), tenantLimit - (tActive?.n ?? 0), globalCapacity);
      if (camp.phoneNumberId) {
        const [nActive] = await db
          .select({ n: sql<number>`count(*)::int` })
          .from(calls)
          .innerJoin(phoneNumbers, eq(phoneNumbers.numberE164, calls.fromNumber))
          .where(and(eq(phoneNumbers.id, camp.phoneNumberId), ACTIVE));
        capacity = Math.min(capacity, Math.max(1, settings.limits.perNumberMaxConcurrentCalls) - (nActive?.n ?? 0));
      }
      if (capacity <= 0) continue;

      const reserve = await estimateReserve(camp.maxCallDurationSec);
      const balance = await getBalance(camp.tenantId);
      if (balance.available < reserve) {
        await pauseCampaign(camp.id, camp.tenantId, `Paused: insufficient credits (${balance.available} available, ${reserve} needed per call). Add credits to resume.`, camp.name);
        continue;
      }
      capacity = Math.min(capacity, Math.floor(balance.available / reserve));

      // Claim eligible recipients atomically (prevents double-dialing across workers).
      const claimed = await db.execute(sql`
        UPDATE campaign_contacts SET status = 'queued', updated_at = now()
        WHERE id IN (
          SELECT id FROM campaign_contacts
          WHERE campaign_id = ${camp.id}
            AND (status = 'pending' OR (status = 'retry_scheduled' AND next_attempt_at <= now()))
          ORDER BY attempts ASC, created_at ASC
          LIMIT ${capacity}
          FOR UPDATE SKIP LOCKED
        )
        RETURNING id, attempts`);
      const rows = ((claimed as any).rows ?? claimed) as { id: string; attempts: number }[];
      const perSecond = Math.max(1, settings.limits.providerMaxCallsPerSecond);
      for (const [i, row] of rows.entries()) {
        const attempt = Number(row.attempts) + 1;
        await enqueue('calls.dispatch', { campaignContactId: row.id, attempt }, { tenantId: camp.tenantId, dedupeKey: `dispatch:${row.id}:${attempt}`, delayMs: Math.floor((i * 1000) / perSecond), maxAttempts: 3 });
      }
      globalCapacity -= rows.length;
    } catch (err) {
      logger.error({ err, campaignId: camp.id }, 'scheduler tick failed for campaign');
    }
  }
}

/** Dispatch a single campaign call (idempotent per campaign-contact attempt). */
export async function dispatchCampaignCall(campaignContactId: string, attempt: number) {
  const [cc] = await db.select().from(campaignContacts).where(eq(campaignContacts.id, campaignContactId));
  if (!cc || cc.status !== 'queued') return;
  const [camp] = await db.select().from(campaigns).where(eq(campaigns.id, cc.campaignId));
  const [contact] = await db.select().from(contacts).where(eq(contacts.id, cc.contactId));
  const [tenant] = camp ? await db.select().from(tenants).where(eq(tenants.id, camp.tenantId)) : [];
  if (!camp || !contact || !tenant) return;
  if (camp.status !== 'running') {
    // Pause/cancel stops new calls immediately: return the recipient to the pool (or cancel it).
    await db.update(campaignContacts).set({ status: camp.status === 'cancelled' ? 'cancelled' : 'pending', updatedAt: new Date() }).where(eq(campaignContacts.id, cc.id));
    return;
  }
  const elig = await checkContactEligibility(tenant, contact);
  if (!elig.ok) {
    const outsideHours = elig.reason?.startsWith('Outside');
    await db
      .update(campaignContacts)
      .set(outsideHours ? { status: 'retry_scheduled', nextAttemptAt: new Date(Date.now() + 30 * 60_000), skipReason: elig.reason, updatedAt: new Date() } : { status: 'skipped', skipReason: elig.reason, updatedAt: new Date() })
      .where(eq(campaignContacts.id, cc.id));
    await maybeCompleteCampaign(camp.id);
    return;
  }
  const [from] = camp.phoneNumberId ? await db.select().from(phoneNumbers).where(eq(phoneNumbers.id, camp.phoneNumberId)) : [];
  const route = await resolveOutboundRoute(camp.tenantId, camp.agentId, camp.agentVersion, from);
  const telephony = route.telephony;
  const fromNumber = from?.numberE164 ?? config.TWILIO_DEFAULT_FROM_NUMBER ?? '';
  const reserve = await estimateReserve(camp.maxCallDurationSec);

  let callId: string;
  try {
    callId = await db.transaction(async (tx) => {
      const [call] = await tx
        .insert(calls)
        .values({
          tenantId: camp.tenantId,
          campaignId: camp.id,
          campaignContactId: cc.id,
          agentId: camp.agentId,
          agentVersion: camp.agentVersion,
          contactId: contact.id,
          direction: 'outbound',
          channel: route.channel,
          sipTrunkId: route.sipTrunkId,
          provider: telephony.name,
          fromNumber: fromNumber || '+15550000000',
          toNumber: contact.phoneE164,
          status: 'queued',
          creditsReserved: reserve,
          recordingEnabled: camp.recordingEnabled && ((tenant.recordingPolicy as any)?.enabled ?? true),
          idempotencyKey: `cc:${cc.id}:${attempt}`,
        })
        .onConflictDoNothing()
        .returning({ id: calls.id });
      if (!call) throw new AppError(409, 'duplicate', 'Call already dispatched');
      await reserveForCall(camp.tenantId, call.id, reserve, tx);
      await tx.update(campaignContacts).set({ status: 'in_progress', attempts: attempt, lastCallId: call.id, updatedAt: new Date() }).where(eq(campaignContacts.id, cc.id));
      return call.id;
    });
  } catch (err) {
    if (err instanceof AppError && err.code === 'duplicate') return;
    if (err instanceof AppError && err.status === 402) {
      await db.update(campaignContacts).set({ status: 'pending', updatedAt: new Date() }).where(eq(campaignContacts.id, cc.id));
      await pauseCampaign(camp.id, camp.tenantId, 'Paused: insufficient credits. Add credits to resume.', camp.name);
      return;
    }
    throw err;
  }
  if (route.note) await addCallEvent(callId, camp.tenantId, 'route.note', { message: route.note, channel: route.channel }, `${callId}:route`);
  await placeCall(callId, telephony.name);
}

/** Hand a prepared call record to the telephony provider. */
export async function placeCall(callId: string, providerName?: string) {
  const [call] = await db.select().from(calls).where(eq(calls.id, callId));
  if (!call) return;
  const telephony = await getTelephony(call.tenantId, providerName ?? call.provider);
  if (telephony.isSimulated && call.agentId) {
    // Simulated calls always run on the pipeline; record why when the agent asked for a realtime engine.
    const agent = await loadRuntimeAgent(call.agentId, call.isTest ? null : call.agentVersion);
    if (agent && agent.config.engine !== 'pipeline') await recordEngine(callId, call.tenantId, await decideEngine(call.tenantId, agent.config, telephony, agent.agentType));
    if (agent) await recordAmbience(callId, call.tenantId, agent.config.ambience, 'simulated');
  }
  let sip = null;
  let from = call.fromNumber!;
  if (call.channel === 'sip' && call.sipTrunkId && !telephony.isSimulated) {
    const trunk = await loadDialableTrunk(call.tenantId, call.sipTrunkId);
    if (!trunk) {
      await applyCallStatus(callId, 'failed', { dedupeKey: `${callId}:create-failed`, failureCode: 'sip_trunk_unavailable', failureReason: 'The SIP trunk for this call is unavailable or disabled' });
      return;
    }
    sip = trunkTarget(trunk, call.toNumber!);
    if (trunk.callerId) from = trunk.callerId;
  }
  try {
    const { providerCallId } = await telephony.createCall({
      callId,
      to: call.toNumber!,
      from,
      sip,
      ...callbackUrls(callId, telephony.name),
      recordingEnabled: call.recordingEnabled,
      ringTimeoutSec: 30,
      maxDurationSec: call.campaignId ? ((await db.select({ m: campaigns.maxCallDurationSec }).from(campaigns).where(eq(campaigns.id, call.campaignId)))[0]?.m ?? 300) : 300,
    });
    await db.update(calls).set({ providerCallId, updatedAt: new Date() }).where(eq(calls.id, callId));
    await applyCallStatus(callId, 'initiated', { dedupeKey: `${callId}:initiated` });
    await emitEvent(call.tenantId, 'call.initiated', { callId, campaignId: call.campaignId, contactId: call.contactId, to: call.toNumber, provider: telephony.name, providerCallId }, { dedupeKey: `call.initiated:${callId}` });
  } catch (err) {
    logger.warn({ callId, err: (err as Error).message }, 'provider rejected call');
    await applyCallStatus(callId, 'failed', { dedupeKey: `${callId}:create-failed`, failureCode: 'provider_error', failureReason: (err as Error).message });
  }
}

/** Single test call from the agent builder (uses the current draft). */
export async function startTestCall(tenantId: string, agentId: string, toE164: string, contactId: string | null, maxDurationSec: number) {
  const reserve = await estimateReserve(maxDurationSec);
  const [num] = await db.select().from(phoneNumbers).where(and(eq(phoneNumbers.tenantId, tenantId), eq(phoneNumbers.status, 'assigned'))).limit(1);
  const route = await resolveOutboundRoute(tenantId, agentId, null, num, { followNumberProvider: false });
  const telephony = route.telephony;
  const callId = await db.transaction(async (tx) => {
    const [call] = await tx
      .insert(calls)
      .values({
        tenantId,
        agentId,
        contactId,
        direction: 'outbound',
        isTest: true,
        channel: route.channel,
        sipTrunkId: route.sipTrunkId,
        provider: telephony.name,
        fromNumber: num?.numberE164 ?? (config.TWILIO_DEFAULT_FROM_NUMBER || '+15550000000'),
        toNumber: toE164,
        creditsReserved: reserve,
        recordingEnabled: true,
        idempotencyKey: `test:${agentId}:${Date.now()}:${Math.random().toString(36).slice(2, 8)}`,
      })
      .returning({ id: calls.id });
    await reserveForCall(tenantId, call!.id, reserve, tx);
    return call!.id;
  });
  if (route.note) await addCallEvent(callId, tenantId, 'route.note', { message: route.note, channel: route.channel }, `${callId}:route`);
  await placeCall(callId, telephony.name);
  return callId;
}

/** Cancel: stop new calls. In-progress calls are allowed to finish (documented behaviour). */
export async function cancelPendingRecipients(campaignId: string) {
  await db
    .update(campaignContacts)
    .set({ status: 'cancelled', updatedAt: new Date() })
    .where(and(eq(campaignContacts.campaignId, campaignId), inArray(campaignContacts.status, ['pending', 'queued', 'retry_scheduled'])));
}

/** Release reservations for calls that never left the queue (e.g. crashed before dialing). */
export async function reconcileStuckCalls() {
  const stuck = await db
    .select()
    .from(calls)
    .where(and(eq(calls.status, 'queued'), isNull(calls.settledAt), lte(calls.createdAt, new Date(Date.now() - 10 * 60_000))));
  for (const c of stuck) {
    await applyCallStatus(c.id, 'failed', { dedupeKey: `${c.id}:stuck`, failureCode: 'stuck', failureReason: 'Call never reached the provider' });
  }
  // Calls stuck in a non-terminal provider state for > 2h are failed so their credits are released.
  const stale = await db
    .select({ id: calls.id })
    .from(calls)
    .where(and(notInArray(calls.status, [...TERMINAL_CALL_STATUSES, 'queued']), lte(calls.updatedAt, new Date(Date.now() - 2 * 3600_000))));
  for (const c of stale) await applyCallStatus(c.id, 'failed', { dedupeKey: `${c.id}:stale`, failureCode: 'timeout', failureReason: 'No final status received from provider' });
}

registerJob('calls.dispatch', 'calls', async (d: { campaignContactId: string; attempt: number }) => dispatchCampaignCall(d.campaignContactId, d.attempt));
void or;
void settleCall;
