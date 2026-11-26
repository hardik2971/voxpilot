import { Router } from 'express';
import { z } from 'zod';
import { and, eq, isNull, or } from 'drizzle-orm';
import { purchaseNumberSchema, searchNumbersSchema, updateNumberSchema } from '@voxpilot/shared';
import { config } from '../config';
import { db } from '../db/client';
import { agents, campaigns, phoneNumbers, sipTrunks } from '../db/schema';
import { badRequest, conflict, notFound } from '../lib/errors';
import { requirePermission, requireTenant, tid } from '../middleware/auth';
import { parse } from '../middleware/http';
import { getTelephony } from '../providers/telephony';
import { engineAvailability } from '../providers/realtime/engine';
import { audit } from '../services/audit';
import { applyLedger } from '../services/credits';
import { assertKycForNumber, bundleSidForCountry } from '../services/kyc';
import { assertWithinLimit } from '../services/limits';
import { getSettings } from '../services/settings';

export const numbersRouter = Router();
numbersRouter.use(requireTenant);

/** PATCH body: shared schema + optional SIP trunk link (null unlinks). */
const updateNumberWithTrunkSchema = updateNumberSchema.extend({ sipTrunkId: z.string().uuid().nullable().optional() });

/** Provider-specific inbound webhook URLs set on purchased numbers. */
function inboundUrls(provider: string) {
  const base = `${config.webhookBaseUrl}/api/v1/webhooks`;
  return provider === 'plivo' ? { voiceUrl: `${base}/plivo/answer`, statusUrl: `${base}/plivo/status` } : { voiceUrl: `${base}/twilio/voice`, statusUrl: `${base}/twilio/status` };
}

numbersRouter.get('/phone-numbers', requirePermission('numbers.view'), async (req, res) => {
  const rows = await db
    .select({ n: phoneNumbers, agentName: agents.name, trunkName: sipTrunks.name })
    .from(phoneNumbers)
    .leftJoin(agents, and(eq(agents.id, phoneNumbers.inboundAgentId), eq(agents.tenantId, tid(req))))
    .leftJoin(sipTrunks, and(eq(sipTrunks.id, phoneNumbers.sipTrunkId), or(eq(sipTrunks.tenantId, tid(req)), isNull(sipTrunks.tenantId))))
    .where(eq(phoneNumbers.tenantId, tid(req)));
  const telephony = await getTelephony(tid(req)).catch(() => null);
  const settings = await getSettings();
  res.json({ items: rows.map((r) => ({ ...r.n, inboundAgentName: r.agentName, sipTrunkName: r.trunkName })), provider: telephony?.name ?? null, simulated: telephony?.isSimulated ?? true, monthlyCredits: settings.pricing.phoneNumberMonthlyCredits });
});

/** Voice engine availability for this workspace (no secrets — only whether a credential exists and where from). */
numbersRouter.get('/phone-numbers/engines', requirePermission('numbers.view'), async (req, res) => {
  res.json(await engineAvailability(tid(req)));
});

numbersRouter.get('/phone-numbers/available', requirePermission('numbers.manage'), async (req, res) => {
  const q = parse(searchNumbersSchema, req.query);
  const telephony = await getTelephony(tid(req));
  const items = await telephony.searchNumbers(q.country, { areaCode: q.areaCode, contains: q.contains });
  res.json({ items, provider: telephony.name, simulated: telephony.isSimulated });
});

numbersRouter.post('/phone-numbers', requirePermission('numbers.manage'), async (req, res) => {
  const input = parse(purchaseNumberSchema, req.body);
  // Regulatory gate first: some countries need an approved business verification (403 `kyc_required`).
  await assertKycForNumber(tid(req), input.country);
  await assertWithinLimit(tid(req), 'phoneNumbers');
  const [taken] = await db.select({ id: phoneNumbers.id }).from(phoneNumbers).where(eq(phoneNumbers.numberE164, input.numberE164));
  if (taken) throw conflict('This number is already in use');
  const settings = await getSettings();
  const telephony = await getTelephony(tid(req));
  const bundleSid = await bundleSidForCountry(tid(req), input.country);
  const { providerRef } = await telephony.purchaseNumber(input.numberE164, { ...inboundUrls(telephony.name), bundleSid });
  const [n] = await db
    .insert(phoneNumbers)
    .values({ provider: telephony.name, numberE164: input.numberE164, friendlyName: input.friendlyName ?? input.numberE164, country: input.country, status: 'assigned', tenantId: tid(req), providerRef, regulatoryBundleSid: bundleSid, monthlyCostMinor: 115, assignedAt: new Date() })
    .returning();
  // First month's rental is charged immediately in credits (idempotent per number+month).
  await applyLedger({ tenantId: tid(req), type: 'consume', amount: -settings.pricing.phoneNumberMonthlyCredits, description: `Phone number rental ${n!.numberE164} (${new Date().toISOString().slice(0, 7)})`, idempotencyKey: `rental:${n!.id}:${new Date().toISOString().slice(0, 7)}`, referenceType: 'phone_number', referenceId: n!.id });
  await audit(req, 'numbers.purchased', { type: 'phone_number', id: n!.id }, { number: n!.numberE164, provider: telephony.name, bundle: !!bundleSid });
  res.status(201).json(n);
});

numbersRouter.patch('/phone-numbers/:id', requirePermission('numbers.manage'), async (req, res) => {
  const input = parse(updateNumberWithTrunkSchema, req.body);
  if (input.inboundAgentId) {
    const [a] = await db.select().from(agents).where(and(eq(agents.id, input.inboundAgentId), eq(agents.tenantId, tid(req))));
    if (!a) throw badRequest('Select one of your agents');
    if (a.direction === 'outbound') throw badRequest('This agent is configured for outbound calls only. Set its direction to inbound or both.');
  }
  if (input.sipTrunkId) {
    // Own trunks or platform-wide trunks only (never another tenant's).
    const [t] = await db.select({ id: sipTrunks.id, status: sipTrunks.status }).from(sipTrunks).where(and(eq(sipTrunks.id, input.sipTrunkId), or(eq(sipTrunks.tenantId, tid(req)), isNull(sipTrunks.tenantId))));
    if (!t) throw badRequest('Select one of your SIP trunks');
    if (t.status === 'disabled') throw badRequest('This SIP trunk is disabled');
  }
  const [n] = await db.update(phoneNumbers).set({ ...input, updatedAt: new Date() }).where(and(eq(phoneNumbers.id, String(req.params.id)), eq(phoneNumbers.tenantId, tid(req)))).returning();
  if (!n) throw notFound('Phone number');
  await audit(req, 'numbers.updated', { type: 'phone_number', id: n.id }, { fields: Object.keys(input), ...(input.sipTrunkId !== undefined ? { sipTrunkId: input.sipTrunkId } : {}) });
  res.json(n);
});

numbersRouter.delete('/phone-numbers/:id', requirePermission('numbers.manage'), async (req, res) => {
  const [n] = await db.select().from(phoneNumbers).where(and(eq(phoneNumbers.id, String(req.params.id)), eq(phoneNumbers.tenantId, tid(req))));
  if (!n) throw notFound('Phone number');
  const [inUse] = await db.select({ id: campaigns.id }).from(campaigns).where(and(eq(campaigns.phoneNumberId, n.id), eq(campaigns.status, 'running'))).limit(1);
  if (inUse) throw badRequest('This number is used by a running campaign');
  const telephony = await getTelephony(tid(req), n.provider);
  if (n.providerRef) await telephony.releaseNumber(n.providerRef).catch(() => undefined);
  await db.update(phoneNumbers).set({ status: 'released', tenantId: null, inboundAgentId: null, sipTrunkId: null, updatedAt: new Date() }).where(eq(phoneNumbers.id, n.id));
  await audit(req, 'numbers.released', { type: 'phone_number', id: n.id }, { number: n.numberE164 });
  res.json({ ok: true });
});
