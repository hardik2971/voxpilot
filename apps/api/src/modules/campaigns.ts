import { Router } from 'express';
import { and, desc, eq, ilike, inArray, isNull, or, sql, type SQL } from 'drizzle-orm';
import { addCampaignContactsSchema, createCampaignSchema, updateCampaignSchema, TERMINAL_CALL_STATUSES } from '@voxpilot/shared';
import { db } from '../db/client';
import { agents, callInsights, calls, campaignContacts, campaignEvents, campaigns, contacts, phoneNumbers, suppressionEntries, tenants } from '../db/schema';
import { badRequest, conflict, notFound } from '../lib/errors';
import { requirePermission, requireTenant, tid } from '../middleware/auth';
import { paged, pagination, parse, parsePatch } from '../middleware/http';
import { audit } from '../services/audit';
import { getBalance } from '../services/credits';
import { emitEvent } from '../services/events';
import { assertWithinLimit } from '../services/limits';
import { cancelPendingRecipients, checkContactEligibility, complianceGaps, estimateReserve } from '../engine/dialer';
import { maybeCompleteCampaign } from '../engine/post-call';

export const campaignsRouter = Router();
campaignsRouter.use(requireTenant);

async function loadCampaign(tenantId: string, id: string) {
  const [c] = await db.select().from(campaigns).where(and(eq(campaigns.id, id), eq(campaigns.tenantId, tenantId)));
  if (!c) throw notFound('Campaign');
  return c;
}

async function logEvent(campaignId: string, tenantId: string, type: string, message: string, actorId?: string | null, data: Record<string, unknown> = {}) {
  await db.insert(campaignEvents).values({ campaignId, tenantId, type, message, actorId: actorId ?? null, data });
}

async function resolveRecipients(tenantId: string, input: { contactIds?: string[]; contactFilter?: { tags: string[]; leadStages: string[]; all: boolean } }) {
  const ids = new Set(input.contactIds ?? []);
  const f = input.contactFilter;
  if (f && (f.all || f.tags.length || f.leadStages.length)) {
    const where: SQL[] = [eq(contacts.tenantId, tenantId), isNull(contacts.archivedAt)];
    if (f.tags.length) where.push(or(...f.tags.map((t) => sql`${contacts.tags} @> ${JSON.stringify([t])}::jsonb`))!);
    if (f.leadStages.length) where.push(inArray(contacts.leadStage, f.leadStages));
    for (const r of await db.select({ id: contacts.id }).from(contacts).where(and(...where))) ids.add(r.id);
  }
  if (!ids.size) return [];
  // Only the tenant's own contacts can ever be attached (no cross-tenant ids).
  return (await db.select({ id: contacts.id }).from(contacts).where(and(eq(contacts.tenantId, tenantId), inArray(contacts.id, [...ids])))).map((r) => r.id);
}

async function campaignStats(campaignIds: string[]) {
  if (!campaignIds.length) return new Map<string, any>();
  const rec = await db
    .select({
      campaignId: campaignContacts.campaignId,
      total: sql<number>`count(*)::int`,
      pending: sql<number>`count(*) filter (where ${campaignContacts.status} in ('pending','queued','retry_scheduled'))::int`,
      inProgress: sql<number>`count(*) filter (where ${campaignContacts.status} = 'in_progress')::int`,
      completed: sql<number>`count(*) filter (where ${campaignContacts.status} = 'completed')::int`,
      failed: sql<number>`count(*) filter (where ${campaignContacts.status} = 'failed')::int`,
      skipped: sql<number>`count(*) filter (where ${campaignContacts.status} in ('skipped','cancelled'))::int`,
    })
    .from(campaignContacts)
    .where(inArray(campaignContacts.campaignId, campaignIds))
    .groupBy(campaignContacts.campaignId);
  const cs = await db
    .select({
      campaignId: calls.campaignId,
      calls: sql<number>`count(*)::int`,
      connected: sql<number>`count(*) filter (where ${calls.answeredAt} is not null)::int`,
      qualified: sql<number>`count(*) filter (where ${callInsights.qualified})::int`,
      appointments: sql<number>`count(*) filter (where ${calls.disposition} = 'appointment_booked')::int`,
      minutes: sql<number>`coalesce(sum(ceil(${calls.billableSec}::numeric / 60)), 0)::int`,
      credits: sql<number>`coalesce(sum(${calls.creditsCharged}), 0)::int`,
      avgDuration: sql<number>`coalesce(avg(${calls.durationSec}) filter (where ${calls.answeredAt} is not null), 0)::int`,
    })
    .from(calls)
    .leftJoin(callInsights, eq(callInsights.callId, calls.id))
    .where(inArray(calls.campaignId, campaignIds))
    .groupBy(calls.campaignId);
  const map = new Map<string, any>();
  for (const id of campaignIds) map.set(id, { total: 0, pending: 0, inProgress: 0, completed: 0, failed: 0, skipped: 0, calls: 0, connected: 0, qualified: 0, appointments: 0, minutes: 0, credits: 0, avgDuration: 0 });
  for (const r of rec) Object.assign(map.get(r.campaignId)!, r);
  for (const r of cs) if (r.campaignId) Object.assign(map.get(r.campaignId)!, r);
  for (const v of map.values()) {
    v.progress = v.total ? (v.completed + v.failed + v.skipped) / v.total : 0;
    v.connectionRate = v.calls ? v.connected / v.calls : 0;
  }
  return map;
}

campaignsRouter.get('/campaigns', requirePermission('campaigns.view'), async (req, res) => {
  const { page, pageSize, offset } = pagination(req.query);
  const where = and(eq(campaigns.tenantId, tid(req)), req.query.status ? eq(campaigns.status, String(req.query.status)) : undefined, req.query.q ? ilike(campaigns.name, `%${req.query.q}%`) : undefined);
  const [total] = await db.select({ n: sql<number>`count(*)::int` }).from(campaigns).where(where);
  const rows = await db
    .select({ campaign: campaigns, agentName: agents.name })
    .from(campaigns)
    .leftJoin(agents, eq(agents.id, campaigns.agentId))
    .where(where)
    .orderBy(desc(campaigns.createdAt))
    .limit(pageSize)
    .offset(offset);
  const stats = await campaignStats(rows.map((r) => r.campaign.id));
  res.json(paged(rows.map((r) => ({ ...r.campaign, agentName: r.agentName, stats: stats.get(r.campaign.id) })), total?.n ?? 0, page, pageSize));
});

campaignsRouter.post('/campaigns', requirePermission('campaigns.manage'), async (req, res) => {
  const input = parse(createCampaignSchema, req.body);
  await assertWithinLimit(tid(req), 'campaigns');
  const [agent] = await db.select().from(agents).where(and(eq(agents.id, input.agentId), eq(agents.tenantId, tid(req))));
  if (!agent) throw badRequest('Select one of your agents');
  if (input.phoneNumberId) {
    const [n] = await db.select().from(phoneNumbers).where(and(eq(phoneNumbers.id, input.phoneNumberId), eq(phoneNumbers.tenantId, tid(req))));
    if (!n) throw badRequest('Select one of your phone numbers');
  }
  const recipientIds = await resolveRecipients(tid(req), input);
  const camp = await db.transaction(async (tx) => {
    const [c] = await tx
      .insert(campaigns)
      .values({
        tenantId: tid(req),
        name: input.name,
        description: input.description,
        type: input.type,
        goal: input.goal,
        agentId: input.agentId,
        phoneNumberId: input.phoneNumberId ?? null,
        timezone: input.timezone,
        schedule: input.schedule,
        maxConcurrent: input.maxConcurrent,
        retry: input.retry,
        maxCallDurationSec: input.maxCallDurationSec,
        recordingEnabled: input.recordingEnabled,
        createdBy: req.auth!.userId,
      })
      .returning();
    for (let i = 0; i < recipientIds.length; i += 500) {
      await tx.insert(campaignContacts).values(recipientIds.slice(i, i + 500).map((contactId) => ({ campaignId: c!.id, tenantId: tid(req), contactId }))).onConflictDoNothing();
    }
    await tx.insert(campaignEvents).values({ campaignId: c!.id, tenantId: tid(req), type: 'created', message: `Campaign created with ${recipientIds.length} recipients`, actorId: req.auth!.userId });
    await emitEvent(tid(req), 'campaign.created', { campaignId: c!.id, name: c!.name, recipients: recipientIds.length }, { tx });
    return c!;
  });
  await audit(req, 'campaigns.created', { type: 'campaign', id: camp.id }, { recipients: recipientIds.length });
  res.status(201).json(camp);
});

campaignsRouter.get('/campaigns/:id', requirePermission('campaigns.view'), async (req, res) => {
  const c = await loadCampaign(tid(req), String(req.params.id));
  const [agent] = c.agentId ? await db.select({ id: agents.id, name: agents.name, status: agents.status, publishedVersion: agents.publishedVersion }).from(agents).where(eq(agents.id, c.agentId)) : [];
  const [number] = c.phoneNumberId ? await db.select().from(phoneNumbers).where(eq(phoneNumbers.id, c.phoneNumberId)) : [];
  const stats = (await campaignStats([c.id])).get(c.id);
  const events = await db.select().from(campaignEvents).where(eq(campaignEvents.campaignId, c.id)).orderBy(desc(campaignEvents.createdAt)).limit(50);
  res.json({ ...c, agent: agent ?? null, phoneNumber: number ?? null, stats, events });
});

campaignsRouter.patch('/campaigns/:id', requirePermission('campaigns.manage'), async (req, res) => {
  const c = await loadCampaign(tid(req), String(req.params.id));
  const input = parsePatch(updateCampaignSchema, req.body);
  // Nested settings merge into the saved ones, so sending part of the schedule or retry policy keeps the rest.
  if (input.schedule) input.schedule = { ...(c.schedule as object), ...input.schedule } as typeof input.schedule;
  if (input.retry) input.retry = { ...(c.retry as object), ...input.retry } as typeof input.retry;
  if (['completed', 'cancelled'].includes(c.status)) throw badRequest(`A ${c.status} campaign cannot be edited`);
  if (c.status === 'running' && ((input.agentId && input.agentId !== c.agentId) || (input.type && input.type !== c.type))) throw badRequest('Pause the campaign before changing its agent or type');
  if (input.agentId) {
    const [agent] = await db.select().from(agents).where(and(eq(agents.id, input.agentId), eq(agents.tenantId, tid(req))));
    if (!agent) throw badRequest('Select one of your agents');
  }
  const [updated] = await db.update(campaigns).set({ ...input, updatedAt: new Date() }).where(eq(campaigns.id, c.id)).returning();
  await logEvent(c.id, tid(req), 'updated', `Settings updated: ${Object.keys(input).join(', ')}`, req.auth!.userId);
  await audit(req, 'campaigns.updated', { type: 'campaign', id: c.id }, { fields: Object.keys(input) });
  res.json(updated);
});

campaignsRouter.delete('/campaigns/:id', requirePermission('campaigns.manage'), async (req, res) => {
  const c = await loadCampaign(tid(req), String(req.params.id));
  if (c.status !== 'draft') throw badRequest('Only draft campaigns can be deleted. Cancel it instead to keep history.');
  await db.delete(campaigns).where(eq(campaigns.id, c.id));
  await audit(req, 'campaigns.deleted', { type: 'campaign', id: c.id });
  res.json({ ok: true });
});

campaignsRouter.post('/campaigns/:id/contacts', requirePermission('campaigns.manage'), async (req, res) => {
  const c = await loadCampaign(tid(req), String(req.params.id));
  if (['completed', 'cancelled'].includes(c.status)) throw badRequest('Cannot add recipients to a finished campaign');
  const input = parse(addCampaignContactsSchema, req.body);
  const ids = await resolveRecipients(tid(req), input);
  for (let i = 0; i < ids.length; i += 500) await db.insert(campaignContacts).values(ids.slice(i, i + 500).map((contactId) => ({ campaignId: c.id, tenantId: tid(req), contactId }))).onConflictDoNothing();
  await logEvent(c.id, tid(req), 'recipients_added', `${ids.length} recipients added`, req.auth!.userId);
  res.json({ ok: true, added: ids.length });
});

campaignsRouter.get('/campaigns/:id/contacts', requirePermission('campaigns.view'), async (req, res) => {
  const c = await loadCampaign(tid(req), String(req.params.id));
  const { page, pageSize, offset } = pagination(req.query);
  const where = and(eq(campaignContacts.campaignId, c.id), req.query.status ? eq(campaignContacts.status, String(req.query.status)) : undefined);
  const [total] = await db.select({ n: sql<number>`count(*)::int` }).from(campaignContacts).where(where);
  const items = await db
    .select({ id: campaignContacts.id, status: campaignContacts.status, attempts: campaignContacts.attempts, nextAttemptAt: campaignContacts.nextAttemptAt, lastOutcome: campaignContacts.lastOutcome, skipReason: campaignContacts.skipReason, lastCallId: campaignContacts.lastCallId, updatedAt: campaignContacts.updatedAt, contactId: contacts.id, firstName: contacts.firstName, lastName: contacts.lastName, phone: contacts.phoneE164, company: contacts.company })
    .from(campaignContacts)
    .innerJoin(contacts, eq(contacts.id, campaignContacts.contactId))
    .where(where)
    .orderBy(desc(campaignContacts.updatedAt))
    .limit(pageSize)
    .offset(offset);
  res.json(paged(items, total?.n ?? 0, page, pageSize));
});

/** Pre-launch validation: compliance gates, eligibility breakdown and credit estimate. */
async function validateCampaign(tenantId: string, c: typeof campaigns.$inferSelect) {
  const [tenant] = await db.select().from(tenants).where(eq(tenants.id, tenantId));
  const errors: string[] = [...complianceGaps(tenant!)];
  const warnings: string[] = [];
  const [agent] = c.agentId ? await db.select().from(agents).where(eq(agents.id, c.agentId)) : [];
  if (!agent) errors.push('Select an agent');
  else if (agent.status === 'paused') errors.push(`Agent "${agent.name}" is inactive — activate it in the Flow Builder first`);
  else if (!agent.publishedVersion) errors.push(`Agent "${agent.name}" has no published version — publish it first`);
  else if (agent.hasUnpublishedChanges) warnings.push(`Agent "${agent.name}" has unpublished changes; the campaign uses published v${agent.publishedVersion}`);
  if (c.type === 'outbound' && !c.phoneNumberId) warnings.push('No caller ID selected — the default platform number will be used');
  const recips = await db
    .select({ contact: contacts })
    .from(campaignContacts)
    .innerJoin(contacts, eq(contacts.id, campaignContacts.contactId))
    .where(and(eq(campaignContacts.campaignId, c.id), inArray(campaignContacts.status, ['pending', 'retry_scheduled'])));
  const suppressed = new Set((await db.select({ p: suppressionEntries.phoneE164 }).from(suppressionEntries).where(eq(suppressionEntries.tenantId, tenantId))).map((r) => r.p));
  const breakdown: Record<string, number> = {};
  let eligible = 0;
  for (const r of recips) {
    const e = await checkContactEligibility(tenant!, r.contact, { checkHours: false, suppressed });
    if (e.ok) eligible++;
    else breakdown[e.reason!] = (breakdown[e.reason!] ?? 0) + 1;
  }
  if (!recips.length) errors.push('Add at least one recipient');
  else if (!eligible) errors.push('No recipients are eligible to be called (see breakdown)');
  const perCall = await estimateReserve(c.maxCallDurationSec);
  const expectedMinutes = Math.round(eligible * 0.7 * 1.8);
  const balance = await getBalance(tenantId);
  if (balance.available < perCall) errors.push(`Not enough credits to start (need at least ${perCall})`);
  else if (balance.available < expectedMinutes) warnings.push(`Estimated usage (~${expectedMinutes} credits) exceeds your balance (${balance.available}); the campaign will pause when credits run out`);
  return { ok: errors.length === 0, errors, warnings, recipients: recips.length, eligible, ineligible: breakdown, estimate: { perCallReserve: perCall, expectedCredits: expectedMinutes, available: balance.available } };
}

campaignsRouter.post('/campaigns/:id/validate', requirePermission('campaigns.view'), async (req, res) => {
  const c = await loadCampaign(tid(req), String(req.params.id));
  res.json(await validateCampaign(tid(req), c));
});

campaignsRouter.post('/campaigns/:id/start', requirePermission('campaigns.manage'), async (req, res) => {
  const c = await loadCampaign(tid(req), String(req.params.id));
  if (!['draft', 'scheduled'].includes(c.status)) throw conflict(`Campaign is ${c.status}`);
  const v = await validateCampaign(tid(req), c);
  if (!v.ok) throw badRequest(`Campaign cannot launch: ${v.errors.join('; ')}`, v);
  const [agent] = await db.select().from(agents).where(eq(agents.id, c.agentId!));
  const startAt = c.schedule?.startAt ? new Date(c.schedule.startAt) : null;
  const status = startAt && startAt > new Date() ? 'scheduled' : 'running';
  // Skip ineligible recipients up front so progress reflects reality.
  const [tenant] = await db.select().from(tenants).where(eq(tenants.id, tid(req)));
  const recips = await db.select({ ccId: campaignContacts.id, contact: contacts }).from(campaignContacts).innerJoin(contacts, eq(contacts.id, campaignContacts.contactId)).where(and(eq(campaignContacts.campaignId, c.id), eq(campaignContacts.status, 'pending')));
  for (const r of recips) {
    const e = await checkContactEligibility(tenant!, r.contact, { checkHours: false });
    if (!e.ok) await db.update(campaignContacts).set({ status: 'skipped', skipReason: e.reason }).where(eq(campaignContacts.id, r.ccId));
  }
  await db.update(campaigns).set({ status, agentVersion: agent!.publishedVersion, startedAt: status === 'running' ? new Date() : null, pauseReason: null, updatedAt: new Date() }).where(eq(campaigns.id, c.id));
  await logEvent(c.id, tid(req), status === 'running' ? 'started' : 'scheduled', status === 'running' ? `Launched with agent v${agent!.publishedVersion} — ${v.eligible} eligible recipients` : `Scheduled for ${startAt!.toISOString()}`, req.auth!.userId);
  if (status === 'running') await emitEvent(tid(req), 'campaign.started', { campaignId: c.id, name: c.name, eligible: v.eligible });
  await audit(req, 'campaigns.started', { type: 'campaign', id: c.id }, { status, eligible: v.eligible });
  res.json({ ok: true, status, validation: v });
});

campaignsRouter.post('/campaigns/:id/pause', requirePermission('campaigns.manage'), async (req, res) => {
  const c = await loadCampaign(tid(req), String(req.params.id));
  if (!['running', 'scheduled', 'queued'].includes(c.status)) throw conflict(`Campaign is ${c.status}`);
  await db.update(campaigns).set({ status: 'paused', pauseReason: 'Paused manually', updatedAt: new Date() }).where(eq(campaigns.id, c.id));
  // Queued-but-not-dialed recipients return to the pool; calls already in progress finish normally.
  await db.update(campaignContacts).set({ status: 'pending' }).where(and(eq(campaignContacts.campaignId, c.id), eq(campaignContacts.status, 'queued')));
  await logEvent(c.id, tid(req), 'paused', 'Paused manually. No new calls will be placed; in-progress calls finish normally.', req.auth!.userId);
  await emitEvent(tid(req), 'campaign.paused', { campaignId: c.id, name: c.name, automatic: false });
  await audit(req, 'campaigns.paused', { type: 'campaign', id: c.id });
  res.json({ ok: true });
});

campaignsRouter.post('/campaigns/:id/resume', requirePermission('campaigns.manage'), async (req, res) => {
  const c = await loadCampaign(tid(req), String(req.params.id));
  if (c.status !== 'paused') throw conflict(`Campaign is ${c.status}`);
  const v = await validateCampaign(tid(req), c);
  const blocking = v.errors.filter((e) => !e.startsWith('No recipients') && !e.startsWith('Add at least'));
  if (blocking.length) throw badRequest(`Cannot resume: ${blocking.join('; ')}`, v);
  await db.update(campaigns).set({ status: 'running', pauseReason: null, updatedAt: new Date() }).where(eq(campaigns.id, c.id));
  await logEvent(c.id, tid(req), 'resumed', 'Campaign resumed', req.auth!.userId);
  await emitEvent(tid(req), 'campaign.started', { campaignId: c.id, name: c.name, resumed: true });
  await audit(req, 'campaigns.resumed', { type: 'campaign', id: c.id });
  await maybeCompleteCampaign(c.id);
  res.json({ ok: true });
});

campaignsRouter.post('/campaigns/:id/cancel', requirePermission('campaigns.manage'), async (req, res) => {
  const c = await loadCampaign(tid(req), String(req.params.id));
  if (['completed', 'cancelled'].includes(c.status)) throw conflict(`Campaign is already ${c.status}`);
  await db.update(campaigns).set({ status: 'cancelled', completedAt: new Date(), updatedAt: new Date() }).where(eq(campaigns.id, c.id));
  await cancelPendingRecipients(c.id);
  await logEvent(c.id, tid(req), 'cancelled', 'Cancelled. Pending recipients were cancelled; in-progress calls finish normally.', req.auth!.userId);
  await audit(req, 'campaigns.cancelled', { type: 'campaign', id: c.id });
  res.json({ ok: true });
});

campaignsRouter.post('/campaigns/:id/duplicate', requirePermission('campaigns.manage'), async (req, res) => {
  const c = await loadCampaign(tid(req), String(req.params.id));
  await assertWithinLimit(tid(req), 'campaigns');
  const [copy] = await db
    .insert(campaigns)
    .values({ tenantId: c.tenantId, name: `${c.name} (copy)`, description: c.description, type: c.type, goal: c.goal, agentId: c.agentId, phoneNumberId: c.phoneNumberId, timezone: c.timezone, schedule: { ...c.schedule, startAt: null, endAt: null }, maxConcurrent: c.maxConcurrent, retry: c.retry, maxCallDurationSec: c.maxCallDurationSec, recordingEnabled: c.recordingEnabled, createdBy: req.auth!.userId })
    .returning();
  const recips = await db.select({ contactId: campaignContacts.contactId }).from(campaignContacts).where(eq(campaignContacts.campaignId, c.id));
  for (let i = 0; i < recips.length; i += 500) await db.insert(campaignContacts).values(recips.slice(i, i + 500).map((r) => ({ campaignId: copy!.id, tenantId: c.tenantId, contactId: r.contactId }))).onConflictDoNothing();
  res.status(201).json(copy);
});

/** Live monitor: active calls with the latest conversation turns, refreshed by the UI every few seconds. */
campaignsRouter.get('/campaigns/:id/live', requirePermission('campaigns.view'), async (req, res) => {
  const c = await loadCampaign(tid(req), String(req.params.id));
  const active = await db
    .select({ id: calls.id, status: calls.status, toNumber: calls.toNumber, startedAt: calls.startedAt, answeredAt: calls.answeredAt, conversation: calls.conversation, provider: calls.provider, firstName: contacts.firstName, lastName: contacts.lastName })
    .from(calls)
    .leftJoin(contacts, eq(contacts.id, calls.contactId))
    .where(and(eq(calls.campaignId, c.id), sql`${calls.status} NOT IN (${sql.join(TERMINAL_CALL_STATUSES.map((s) => sql`${s}`), sql`, `)})`))
    .orderBy(desc(calls.createdAt));
  const recent = await db
    .select({ id: calls.id, status: calls.status, disposition: calls.disposition, durationSec: calls.durationSec, endedAt: calls.endedAt, firstName: contacts.firstName, lastName: contacts.lastName, leadTemperature: callInsights.leadTemperature })
    .from(calls)
    .leftJoin(contacts, eq(contacts.id, calls.contactId))
    .leftJoin(callInsights, eq(callInsights.callId, calls.id))
    .where(and(eq(calls.campaignId, c.id), inArray(calls.status, TERMINAL_CALL_STATUSES)))
    .orderBy(desc(calls.endedAt))
    .limit(12);
  const stats = (await campaignStats([c.id])).get(c.id);
  res.json({
    status: c.status,
    pauseReason: c.pauseReason,
    stats,
    active: active.map((a) => ({ ...a, conversation: (a.conversation ?? []).slice(-3) })),
    recent,
  });
});

campaignsRouter.get('/campaigns/:id/analytics', requirePermission('campaigns.view'), async (req, res) => {
  const c = await loadCampaign(tid(req), String(req.params.id));
  const dispositions = await db.select({ key: calls.disposition, n: sql<number>`count(*)::int` }).from(calls).where(eq(calls.campaignId, c.id)).groupBy(calls.disposition);
  const sentiment = await db.select({ key: callInsights.sentiment, n: sql<number>`count(*)::int` }).from(callInsights).innerJoin(calls, eq(calls.id, callInsights.callId)).where(eq(calls.campaignId, c.id)).groupBy(callInsights.sentiment);
  const temps = await db.select({ key: callInsights.leadTemperature, n: sql<number>`count(*)::int` }).from(callInsights).innerJoin(calls, eq(calls.id, callInsights.callId)).where(eq(calls.campaignId, c.id)).groupBy(callInsights.leadTemperature);
  const hourly = await db
    .select({ bucket: sql<string>`to_char(date_trunc('hour', ${calls.createdAt}), 'YYYY-MM-DD"T"HH24:00')`, total: sql<number>`count(*)::int`, connected: sql<number>`count(*) filter (where ${calls.answeredAt} is not null)::int` })
    .from(calls)
    .where(eq(calls.campaignId, c.id))
    .groupBy(sql`1`)
    .orderBy(sql`1`);
  const attempts = await db.select({ attempts: campaignContacts.attempts, n: sql<number>`count(*)::int` }).from(campaignContacts).where(eq(campaignContacts.campaignId, c.id)).groupBy(campaignContacts.attempts).orderBy(campaignContacts.attempts);
  res.json({ stats: (await campaignStats([c.id])).get(c.id), dispositions, sentiment, temperatures: temps, timeline: hourly, attempts });
});
