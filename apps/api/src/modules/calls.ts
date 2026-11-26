import crypto from 'node:crypto';
import { Router, type NextFunction, type Request, type Response } from 'express';
import { z } from 'zod';
import { and, desc, eq, gte, ilike, inArray, lte, or, sql, type SQL } from 'drizzle-orm';
import { recordingPolicySchema, TERMINAL_CALL_STATUSES, type CallStatus } from '@voxpilot/shared';
import { config } from '../config';
import { resolveAgentConfig } from '../engine/agent-runtime';
import { applyCallStatus } from '../engine/call-lifecycle';
import { checkContactEligibility, complianceGaps, estimateReserve, placeCall } from '../engine/dialer';
import { normalizePhone } from '../lib/phone';
import { getTelephony, getTelephonyByName } from '../providers/telephony';
import { reserveForCall } from '../services/credits';
import { assertWithinLimit } from '../services/limits';
import { db } from '../db/client';
import { agents, callEvents, callInsights, calls, campaigns, contacts, phoneNumbers, recordings, tenants, transcripts } from '../db/schema';
import { toCsv } from '../lib/csv';
import { AppError, badRequest, conflict, forbidden, notFound, unauthorized } from '../lib/errors';
import { requirePermission, requireTenant, tid } from '../middleware/auth';
import { paged, pagination, parse } from '../middleware/http';
import { audit } from '../services/audit';
import { signedObjectUrl } from '../services/storage';

const CALL_CHANNELS = ['phone', 'widget', 'sip'] as const;

export const callsRouter = Router();
callsRouter.use(requireTenant);

function filters(tenantId: string, q: Record<string, unknown>): SQL[] {
  const w: SQL[] = [eq(calls.tenantId, tenantId)];
  if (q.status) w.push(inArray(calls.status, String(q.status).split(',')));
  if (q.disposition) w.push(eq(calls.disposition, String(q.disposition)));
  if (q.campaignId) w.push(eq(calls.campaignId, String(q.campaignId)));
  if (q.agentId) w.push(eq(calls.agentId, String(q.agentId)));
  if (q.contactId) w.push(eq(calls.contactId, String(q.contactId)));
  if (q.direction) w.push(eq(calls.direction, String(q.direction)));
  if (q.channel) w.push(inArray(calls.channel, String(q.channel).split(',').filter((c) => (CALL_CHANNELS as readonly string[]).includes(c))));
  if (q.engine) w.push(eq(calls.engine, String(q.engine)));
  if (q.sentiment) w.push(eq(callInsights.sentiment, String(q.sentiment)));
  if (q.temperature) w.push(eq(callInsights.leadTemperature, String(q.temperature)));
  if (q.from) w.push(gte(calls.createdAt, new Date(String(q.from))));
  if (q.to) w.push(lte(calls.createdAt, new Date(String(q.to))));
  if (q.hasRecording === 'true') w.push(sql`exists (select 1 from recordings r where r.call_id = ${calls.id} and r.deleted_at is null)`);
  if (q.hasTranscript === 'true') w.push(sql`exists (select 1 from transcripts t where t.call_id = ${calls.id})`);
  if (q.tag) w.push(sql`${contacts.tags} @> ${JSON.stringify([String(q.tag)])}::jsonb`);
  const keyword = String(q.keyword ?? '').trim().slice(0, 200);
  if (keyword) {
    const like = `%${keyword.replace(/[\\%_]/g, (m) => '\\' + m)}%`;
    w.push(or(ilike(callInsights.summary, like), sql`exists (select 1 from transcripts t where t.call_id = ${calls.id} and t.text ilike ${like})`, sql`${calls.conversation}::text ilike ${like}`)!);
  }
  const search = String(q.q ?? '').trim();
  if (search) {
    const like = `%${search}%`;
    w.push(or(ilike(contacts.firstName, like), ilike(contacts.lastName, like), ilike(calls.toNumber, like), ilike(callInsights.summary, like), sql`exists (select 1 from transcripts t where t.call_id = ${calls.id} and t.text ilike ${like})`)!);
  }
  return w;
}

const listSelect = {
  id: calls.id,
  direction: calls.direction,
  channel: calls.channel,
  engine: calls.engine,
  status: calls.status,
  disposition: calls.disposition,
  provider: calls.provider,
  isTest: calls.isTest,
  toNumber: calls.toNumber,
  fromNumber: calls.fromNumber,
  durationSec: calls.durationSec,
  creditsCharged: calls.creditsCharged,
  startedAt: calls.startedAt,
  endedAt: calls.endedAt,
  createdAt: calls.createdAt,
  campaignId: calls.campaignId,
  campaignName: campaigns.name,
  agentId: calls.agentId,
  agentName: agents.name,
  contactId: calls.contactId,
  firstName: contacts.firstName,
  lastName: contacts.lastName,
  company: contacts.company,
  summary: callInsights.summary,
  sentiment: callInsights.sentiment,
  leadScore: callInsights.leadScore,
  leadTemperature: callInsights.leadTemperature,
  qualified: callInsights.qualified,
  hasRecording: sql<boolean>`exists (select 1 from recordings r where r.call_id = ${calls.id} and r.deleted_at is null)`,
};

function baseQuery() {
  return db
    .select(listSelect)
    .from(calls)
    .leftJoin(contacts, eq(contacts.id, calls.contactId))
    .leftJoin(campaigns, eq(campaigns.id, calls.campaignId))
    .leftJoin(agents, eq(agents.id, calls.agentId))
    .leftJoin(callInsights, eq(callInsights.callId, calls.id));
}

callsRouter.get('/calls', requirePermission('calls.view'), async (req, res) => {
  const { page, pageSize, offset } = pagination(req.query);
  const where = and(...filters(tid(req), req.query));
  const [total] = await db
    .select({ n: sql<number>`count(*)::int` })
    .from(calls)
    .leftJoin(contacts, eq(contacts.id, calls.contactId))
    .leftJoin(callInsights, eq(callInsights.callId, calls.id))
    .where(where);
  const items = await baseQuery().where(where).orderBy(desc(calls.createdAt)).limit(pageSize).offset(offset);
  const canSeeSummary = req.auth!.permissions.has('calls.transcripts');
  res.json(paged(canSeeSummary ? items : items.map((i) => ({ ...i, summary: null })), total?.n ?? 0, page, pageSize));
});

callsRouter.get('/calls/active', requirePermission('calls.view'), async (req, res) => {
  const items = await baseQuery()
    .where(and(eq(calls.tenantId, tid(req)), sql`${calls.status} NOT IN (${sql.join(TERMINAL_CALL_STATUSES.map((s) => sql`${s}`), sql`, `)})`))
    .orderBy(desc(calls.createdAt))
    .limit(50);
  res.json({ items });
});

callsRouter.get('/calls/export/csv', requirePermission('calls.export'), async (req, res) => {
  const rows = await baseQuery().where(and(...filters(tid(req), req.query))).orderBy(desc(calls.createdAt)).limit(50_000);
  await audit(req, 'calls.exported', { type: 'call', id: null }, { count: rows.length, filters: req.query });
  res.setHeader('content-type', 'text/csv; charset=utf-8');
  res.setHeader('content-disposition', `attachment; filename="calls-${new Date().toISOString().slice(0, 10)}.csv"`);
  res.send(
    toCsv(
      ['Call ID', 'Date', 'Direction', 'Contact', 'Company', 'To', 'Campaign', 'Agent', 'Status', 'Disposition', 'Duration (s)', 'Credits', 'Sentiment', 'Lead score', 'Temperature', 'Summary (AI-generated)'],
      rows.map((r) => [r.id, r.createdAt, r.direction, `${r.firstName ?? ''} ${r.lastName ?? ''}`.trim(), r.company, r.toNumber, r.campaignName, r.agentName, r.status, r.disposition, r.durationSec, r.creditsCharged, r.sentiment, r.leadScore, r.leadTemperature, r.summary]),
    ),
  );
});

callsRouter.get('/calls/:id', requirePermission('calls.view'), async (req, res) => {
  const [row] = await baseQuery().where(and(eq(calls.id, String(req.params.id)), eq(calls.tenantId, tid(req))));
  if (!row) throw notFound('Call');
  const [full] = await db.select().from(calls).where(eq(calls.id, row.id));
  const [insight] = await db.select().from(callInsights).where(eq(callInsights.callId, row.id));
  const [rec] = await db.select({ id: recordings.id, durationSec: recordings.durationSec, source: recordings.source, retentionUntil: recordings.retentionUntil, legalHold: recordings.legalHold, deletedAt: recordings.deletedAt, mimeType: recordings.mimeType }).from(recordings).where(eq(recordings.callId, row.id));
  const events = await db.select({ id: callEvents.id, eventType: callEvents.eventType, occurredAt: callEvents.occurredAt, payload: callEvents.payload }).from(callEvents).where(eq(callEvents.callId, row.id)).orderBy(callEvents.occurredAt);
  const canTranscripts = req.auth!.permissions.has('calls.transcripts');
  if (canTranscripts) await audit(req, 'calls.viewed', { type: 'call', id: row.id });
  res.json({
    ...row,
    answeredAt: full!.answeredAt,
    billableSec: full!.billableSec,
    widgetId: full!.widgetId,
    sipTrunkId: full!.sipTrunkId,
    creditsReserved: full!.creditsReserved,
    providerCallId: full!.providerCallId,
    providerCostMinor: full!.providerCostMinor,
    failureCode: full!.failureCode,
    failureReason: full!.failureReason,
    recordingEnabled: full!.recordingEnabled,
    agentVersion: full!.agentVersion,
    insights: canTranscripts ? (insight ?? null) : null,
    liveConversation: canTranscripts && !TERMINAL_CALL_STATUSES.includes(full!.status as any) ? full!.conversation : undefined,
    recording: rec ?? null,
    events: events.map((e) => ({ ...e, payload: undefined, summary: e.eventType === 'audio.ambience' && typeof (e.payload as any)?.message === 'string' ? String((e.payload as any).message) : undefined })),
    permissions: { transcripts: canTranscripts, recordings: req.auth!.permissions.has('calls.recordings') },
  });
});

callsRouter.get('/calls/:id/transcript', requirePermission('calls.transcripts'), async (req, res) => {
  const [call] = await db.select({ id: calls.id }).from(calls).where(and(eq(calls.id, String(req.params.id)), eq(calls.tenantId, tid(req))));
  if (!call) throw notFound('Call');
  const [t] = await db.select().from(transcripts).where(eq(transcripts.callId, call.id));
  const [full] = await db.select({ conversation: calls.conversation }).from(calls).where(eq(calls.id, call.id));
  await audit(req, 'calls.transcript_viewed', { type: 'call', id: call.id });
  // Sources show which knowledge chunks the agent used (answer traceability).
  const sources = (full?.conversation ?? []).flatMap((c: any) => (c.meta?.sources ?? []).map((s: any) => ({ ...s, turnAt: c.at })));
  res.json({ transcript: t ?? null, sources });
});

/** Authenticated, short-lived (5 min) and audited recording access. No public storage URLs. */
callsRouter.post('/calls/:id/recording-access', requirePermission('calls.recordings'), async (req, res) => {
  const [call] = await db.select({ id: calls.id, tenantId: calls.tenantId }).from(calls).where(and(eq(calls.id, String(req.params.id)), eq(calls.tenantId, tid(req))));
  if (!call) throw notFound('Call');
  const [rec] = await db.select().from(recordings).where(eq(recordings.callId, call.id));
  if (!rec || rec.deletedAt) throw notFound('Recording');
  if (req.auth!.readOnly) throw forbidden('Support sessions cannot access recordings');
  const { url, expiresAt } = signedObjectUrl(rec.storageKey, { ttlSec: 300, mimeType: rec.mimeType, tenantId: call.tenantId });
  await audit(req, 'calls.recording_accessed', { type: 'recording', id: rec.id }, { callId: call.id });
  res.json({ url, expiresAt, source: rec.source });
});

callsRouter.post('/calls/:id/legal-hold', requirePermission('compliance.manage'), async (req, res) => {
  const hold = Boolean((req.body as any)?.hold);
  const [rec] = await db
    .update(recordings)
    .set({ legalHold: hold })
    .where(and(eq(recordings.callId, String(req.params.id)), eq(recordings.tenantId, tid(req))))
    .returning();
  if (!rec) throw notFound('Recording');
  await audit(req, hold ? 'calls.legal_hold_set' : 'calls.legal_hold_removed', { type: 'recording', id: rec.id });
  res.json({ ok: true, legalHold: hold });
});

// ---------------------------------------------------------------- Public API: trigger & hang up single calls

const scalar = z.union([z.string().max(500), z.number(), z.boolean()]);
export const triggerCallSchema = z
  .object({
    agentId: z.string().uuid(),
    phone: z.string().trim().min(3).max(32).optional(),
    contactId: z.string().uuid().optional(),
    variables: z
      .record(z.string().regex(/^[a-zA-Z_]\w{0,63}$/, 'Variable names must be identifiers'), scalar)
      .refine((v) => Object.keys(v).length <= 50, 'At most 50 variables')
      .default({}),
    metadata: z
      .record(z.string().max(64), z.any())
      .refine((m) => JSON.stringify(m).length <= 4096, 'metadata must be at most 4 KB of JSON')
      .default({}),
    /** Consent evidence for a phone number that is not yet a contact (never overrides an existing contact). */
    consent: z.object({ status: z.enum(['granted', 'unknown']), source: z.string().trim().min(2).max(200) }).optional(),
  })
  .refine((v) => !!v.phone !== !!v.contactId, { message: 'Provide either phone or contactId (not both)', path: ['phone'] });

const IDEMPOTENCY_KEY = /^[\w.:-]{8,100}$/;

/** calls:write for API keys; campaigns.manage for dashboard users. */
function requireCallWrite(req: Request, _res: Response, next: NextFunction) {
  const a = req.auth;
  if (!a) return next(unauthorized());
  const allowed = a.apiKeyId ? !!a.scopes?.includes('calls:write') : a.permissions.has('campaigns.manage');
  if (!allowed) return next(forbidden(a.apiKeyId ? 'API key is missing the required scope (calls:write)' : 'Your role does not allow this action'));
  next();
}

const blocked = (message: string, details?: unknown) => new AppError(422, 'call_blocked', message, details);

async function callResponse(tenantId: string, callId: string, extra: Record<string, unknown> = {}) {
  const [row] = await baseQuery().where(and(eq(calls.id, callId), eq(calls.tenantId, tenantId)));
  const [full] = await db.select({ providerCallId: calls.providerCallId, failureCode: calls.failureCode, failureReason: calls.failureReason }).from(calls).where(eq(calls.id, callId));
  return { ...row, ...full, simulated: row?.provider === 'simulator', ...extra };
}

async function replay(res: Response, tenantId: string, idemKey: string) {
  const [existing] = await db.select({ id: calls.id }).from(calls).where(and(eq(calls.idempotencyKey, idemKey), eq(calls.tenantId, tenantId)));
  if (!existing) return false;
  res.setHeader('idempotent-replayed', 'true');
  res.status(200).json(await callResponse(tenantId, existing.id, { idempotentReplay: true }));
  return true;
}

/**
 * Place a single outbound call. Runs the same tenant and per-contact compliance gates as the
 * campaign dialer (consent, do-not-call, calling hours, allowed countries, required disclosures),
 * reserves credits atomically and hands the call to the same telephony path (placeCall).
 */
callsRouter.post('/calls', requireCallWrite, async (req, res) => {
  const tenantId = tid(req);
  const idemHeader = req.get('idempotency-key')?.trim();
  if (idemHeader !== undefined && !IDEMPOTENCY_KEY.test(idemHeader)) throw badRequest('Idempotency-Key must be 8-100 characters (letters, digits, _ - . :)');
  const idemKey = idemHeader ? `api:${tenantId}:${idemHeader}` : null;
  if (idemKey && (await replay(res, tenantId, idemKey))) return;
  const input = parse(triggerCallSchema, req.body);
  const [tenant] = await db.select().from(tenants).where(eq(tenants.id, tenantId));
  if (!tenant) throw notFound('Workspace');
  const [agent] = await db.select().from(agents).where(and(eq(agents.id, input.agentId), eq(agents.tenantId, tenantId)));
  if (!agent) throw notFound('Agent');
  if (!agent.publishedVersion) throw blocked(`Agent "${agent.name}" has no published version — publish it first`);
  if (agent.status === 'archived') throw blocked(`Agent "${agent.name}" is archived`);
  if (agent.status === 'paused') throw blocked(`Agent "${agent.name}" is inactive — activate it first`);

  const gaps = complianceGaps(tenant);
  if (gaps.length) throw blocked(`Outbound calling is blocked: ${gaps[0]}`, { gaps });

  // Resolve (or create) the contact so the gates and CRM history apply exactly as for campaigns.
  let contact: typeof contacts.$inferSelect | undefined;
  if (input.contactId) {
    [contact] = await db.select().from(contacts).where(and(eq(contacts.id, input.contactId), eq(contacts.tenantId, tenantId)));
    if (!contact) throw notFound('Contact');
  } else {
    const phone = normalizePhone(input.phone, tenant.country ?? 'US');
    if (!phone.ok) throw badRequest(phone.reason);
    [contact] = await db.select().from(contacts).where(and(eq(contacts.tenantId, tenantId), eq(contacts.phoneE164, phone.e164)));
    if (!contact) {
      const v = input.variables;
      const draft = {
        tenantId,
        firstName: String(v.first_name ?? '').slice(0, 100),
        lastName: String(v.last_name ?? '').slice(0, 100),
        company: v.contact_company !== undefined ? String(v.contact_company).slice(0, 200) : null,
        phoneE164: phone.e164,
        country: phone.country ?? null,
        consentStatus: input.consent?.status ?? 'unknown',
        consentSource: input.consent ? `api: ${input.consent.source}` : null,
        consentAt: input.consent?.status === 'granted' ? new Date() : null,
        tags: ['api'],
      };
      // Gate before creating anything: a blocked request must not leave CRM records behind.
      const transient = {
        id: '',
        email: null,
        timezone: null,
        customFields: {},
        consentPurpose: null,
        consentEvidence: null,
        leadStage: 'new',
        leadTemperature: null,
        leadScore: null,
        ownerId: null,
        notes: null,
        lastCalledAt: null,
        archivedAt: null,
        createdAt: new Date(),
        updatedAt: new Date(),
        ...draft,
      } as typeof contacts.$inferSelect;
      const pre = await checkContactEligibility(tenant, transient);
      if (!pre.ok) throw blocked(pre.reason ?? 'Contact is not eligible for calling');
      await assertWithinLimit(tenantId, 'contacts');
      [contact] = await db.insert(contacts).values(draft).onConflictDoNothing().returning();
      if (!contact) [contact] = await db.select().from(contacts).where(and(eq(contacts.tenantId, tenantId), eq(contacts.phoneE164, phone.e164)));
      if (!contact) throw conflict('Contact could not be created');
    }
  }
  const elig = await checkContactEligibility(tenant, contact);
  if (!elig.ok) throw blocked(elig.reason ?? 'Contact is not eligible for calling');

  const cfg = resolveAgentConfig(agent.config);
  let telephony: Awaited<ReturnType<typeof getTelephony>>;
  try {
    telephony = await getTelephony(tenantId);
  } catch (err) {
    throw new AppError(503, 'telephony_unavailable', (err as Error).message);
  }
  const reserve = await estimateReserve(cfg.behavior.maxDurationSec);
  const [num] = await db.select().from(phoneNumbers).where(and(eq(phoneNumbers.tenantId, tenantId), eq(phoneNumbers.status, 'assigned'))).limit(1);
  const recordingEnabled = recordingPolicySchema.parse(tenant.recordingPolicy ?? {}).enabled;
  const contactRow = contact;
  const callId = await db.transaction(async (tx) => {
    const [call] = await tx
      .insert(calls)
      .values({
        tenantId,
        agentId: agent.id,
        agentVersion: agent.publishedVersion,
        contactId: contactRow.id,
        direction: 'outbound',
        channel: 'phone',
        provider: telephony.name,
        fromNumber: num?.numberE164 ?? (config.TWILIO_DEFAULT_FROM_NUMBER || '+15550000000'),
        toNumber: contactRow.phoneE164,
        status: 'queued',
        creditsReserved: reserve,
        recordingEnabled,
        idempotencyKey: idemKey ?? `api:${tenantId}:${crypto.randomUUID()}`,
      })
      .onConflictDoNothing()
      .returning({ id: calls.id });
    if (!call) return null; // a concurrent request with the same Idempotency-Key won the race
    await reserveForCall(tenantId, call.id, reserve, tx);
    await tx.insert(callEvents).values({
      callId: call.id,
      tenantId,
      eventType: 'api.requested',
      dedupeKey: `${call.id}:api.requested`,
      payload: { variables: input.variables, metadata: input.metadata, apiKeyId: req.auth!.apiKeyId ?? null, userId: req.auth!.userId },
    });
    return call.id;
  });
  if (!callId) {
    if (idemKey && (await replay(res, tenantId, idemKey))) return;
    throw conflict('Duplicate call request');
  }
  await placeCall(callId, telephony.name);
  await audit(req, 'calls.triggered', { type: 'call', id: callId }, { agentId: agent.id, contactId: contactRow.id, to: contactRow.phoneE164, via: req.auth!.apiKeyId ? 'api_key' : 'user' });
  res.status(201).json(await callResponse(tenantId, callId, { metadata: input.metadata, variables: input.variables }));
});

/** Hang up a live call. Idempotent: ending an already-finished call returns its final state. */
callsRouter.post('/calls/:id/hangup', requireCallWrite, async (req, res) => {
  const [call] = await db.select().from(calls).where(and(eq(calls.id, String(req.params.id)), eq(calls.tenantId, tid(req))));
  if (!call) throw notFound('Call');
  if (TERMINAL_CALL_STATUSES.includes(call.status as CallStatus)) return res.json({ id: call.id, status: call.status, alreadyEnded: true });
  if (call.provider === 'simulator' || !call.providerCallId) {
    // Simulated (or never dialled) call: end it through the normal state machine (settles credits, insights, webhooks).
    const answered = call.status === 'in_progress';
    await applyCallStatus(call.id, answered ? 'completed' : 'canceled', {
      dedupeKey: `${call.id}:api-hangup`,
      ...(answered ? {} : { failureCode: 'hangup', failureReason: 'Hung up via API before the call was answered' }),
    });
  } else {
    const provider = await getTelephonyByName(call.provider, call.tenantId);
    if (!provider) throw new AppError(503, 'telephony_unavailable', `Telephony provider ${call.provider} is not configured`);
    try {
      await provider.hangup(call.providerCallId);
    } catch (err) {
      throw new AppError(502, 'provider_error', `The provider could not hang up the call: ${(err as Error).message}`.slice(0, 300));
    }
    // The provider's status callback finalizes the call (duration, credits, insights).
  }
  await audit(req, 'calls.hangup', { type: 'call', id: call.id }, { provider: call.provider });
  const [after] = await db.select({ status: calls.status }).from(calls).where(eq(calls.id, call.id));
  res.json({ id: call.id, status: after?.status ?? call.status, alreadyEnded: false });
});
