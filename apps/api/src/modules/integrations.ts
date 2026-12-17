import crypto from 'node:crypto';
import { Router, type NextFunction, type Request, type Response } from 'express';
import { z } from 'zod';
import { and, desc, eq, isNull, sql } from 'drizzle-orm';
import { API_KEY_LIMITS, API_SCOPES, createApiKeySchema, webhookEndpointSchema, WEBHOOK_EVENTS, WEBHOOK_EVENT_DESCRIPTIONS, workflowSchema } from '@voxpilot/shared';
import { db } from '../db/client';
import { apiKeys, webhookDeliveries, webhookEndpoints, workflowRuns, workflowVersions, workflows } from '../db/schema';
import { decrypt, encrypt, randomToken, sha256 } from '../lib/crypto';
import { badRequest, forbidden, notFound } from '../lib/errors';
import { parseIpRule } from '../lib/ip-allowlist';
import { assertPublicUrl, SsrfError } from '../lib/ssrf';
import { addDays } from '../lib/time';
import { requirePermission, requireTenant, tid } from '../middleware/auth';
import { paged, pagination, parse, parsePatch } from '../middleware/http';
import { enqueue } from '../queue/queue';
import { audit } from '../services/audit';
import { emitEvent } from '../services/events';
import { getSettings } from '../services/settings';
import { resolveCredential } from '../providers/credentials';
import { listVoices } from '../providers/voice';
import { llmAvailable } from '../providers/llm';
import { getTelephony } from '../providers/telephony';

export const integrationsRouter = Router();
integrationsRouter.use(requireTenant);

/** API-key management, workflows and provider status are dashboard-only (an API key can never mint keys). */
function requireUser(req: Request, _res: Response, next: NextFunction) {
  if (!req.auth?.userId || req.auth.apiKeyId) return next(forbidden('This action requires a signed-in user'));
  next();
}

const idList = z.array(z.string().trim().min(1).max(120)).max(100);
const webhookFiltersSchema = z
  .object({ formIds: idList.optional(), nodeIds: idList.optional(), agentIds: idList.optional() })
  .strict()
  .transform(
    (f) =>
      Object.fromEntries(
        Object.entries(f)
          .filter(([, v]) => Array.isArray(v) && v.length)
          .map(([k, v]) => [k, [...new Set(v as string[])]]),
      ) as { formIds?: string[]; nodeIds?: string[]; agentIds?: string[] },
  );
const webhookCreateSchema = webhookEndpointSchema.extend({ filters: webhookFiltersSchema.default({}) });
const webhookUpdateSchema = webhookEndpointSchema.partial().extend({ filters: webhookFiltersSchema.optional() });

const ipAllowlistSchema = z
  .array(z.string().trim().max(64))
  .max(API_KEY_LIMITS.maxIpRules, `At most ${API_KEY_LIMITS.maxIpRules} IP rules per key`)
  .transform((rules, ctx) => {
    const out: string[] = [];
    for (const r of rules) {
      const parsed = parseIpRule(r);
      if (!parsed) {
        ctx.addIssue({ code: 'custom', message: `"${r}" is not a valid IPv4/IPv6 address or CIDR range` });
        return z.NEVER;
      }
      if (!out.includes(parsed)) out.push(parsed);
    }
    return out;
  });
const rateLimitSchema = z.number().int().min(API_KEY_LIMITS.rateLimitMin).max(API_KEY_LIMITS.rateLimitMax);
const apiKeyCreateSchema = createApiKeySchema.extend({ ipAllowlist: ipAllowlistSchema.default([]), rateLimitPerMin: rateLimitSchema.default(API_KEY_LIMITS.rateLimitDefault) });
const apiKeyUpdateSchema = z.object({
  name: z.string().trim().min(2).max(80).optional(),
  scopes: z.array(z.enum(API_SCOPES)).min(1, 'Select at least one scope').optional(),
  ipAllowlist: ipAllowlistSchema.optional(),
  rateLimitPerMin: rateLimitSchema.optional(),
});
const keyColumns = {
  id: apiKeys.id,
  name: apiKeys.name,
  prefix: apiKeys.prefix,
  scopes: apiKeys.scopes,
  ipAllowlist: apiKeys.ipAllowlist,
  rateLimitPerMin: apiKeys.rateLimitPerMin,
  expiresAt: apiKeys.expiresAt,
  lastUsedAt: apiKeys.lastUsedAt,
  revokedAt: apiKeys.revokedAt,
  createdAt: apiKeys.createdAt,
};

/** Integration status for the tenant (no secrets are ever returned). */
integrationsRouter.get('/integrations', requireUser, requirePermission('integrations.view'), async (req, res) => {
  const telephony = await getTelephony(tid(req)).catch(() => null);
  const twilio = await resolveCredential('twilio', tid(req));
  const voices = await listVoices(tid(req));
  const [endpoints] = await db.select({ n: sql<number>`count(*)::int` }).from(webhookEndpoints).where(eq(webhookEndpoints.tenantId, tid(req)));
  const [keys] = await db.select({ n: sql<number>`count(*)::int` }).from(apiKeys).where(and(eq(apiKeys.tenantId, tid(req)), isNull(apiKeys.revokedAt)));
  const [flows] = await db.select({ n: sql<number>`count(*)::int` }).from(workflows).where(eq(workflows.tenantId, tid(req)));
  res.json({
    providers: [
      { key: 'twilio', name: 'Twilio', kind: 'Telephony', connected: !!twilio, detail: twilio ? `Configured (${twilio.source})` : telephony?.isSimulated ? 'Not configured — call simulator active' : 'Not configured' },
      { key: 'elevenlabs', name: 'ElevenLabs', kind: 'Voice', connected: voices.source === 'elevenlabs', detail: voices.source === 'elevenlabs' ? `${voices.voices.length} voices available` : 'Not configured — demo voice catalog active' },
      { key: 'openai', name: 'OpenAI', kind: 'LLM & embeddings', connected: await llmAvailable(tid(req)), detail: (await llmAvailable(tid(req))) ? 'Configured' : 'Not configured — offline reasoning engine active' },
    ],
    counts: { webhookEndpoints: endpoints?.n ?? 0, apiKeys: keys?.n ?? 0, workflows: flows?.n ?? 0 },
    events: WEBHOOK_EVENTS.map((e) => ({ name: e, description: WEBHOOK_EVENT_DESCRIPTIONS[e] })),
  });
});

// ---- Webhook endpoints
integrationsRouter.get('/webhook-endpoints', requirePermission('integrations.view'), async (req, res) => {
  const rows = await db.select().from(webhookEndpoints).where(eq(webhookEndpoints.tenantId, tid(req))).orderBy(desc(webhookEndpoints.createdAt));
  res.json({ items: rows.map(({ encryptedSecret: _s, ...r }) => r) });
});

async function checkUrl(url: string) {
  try {
    await assertPublicUrl(url);
  } catch (err) {
    throw badRequest(err instanceof SsrfError ? `Webhook URL rejected: ${err.message}` : 'Invalid URL');
  }
}

integrationsRouter.post('/webhook-endpoints', requirePermission('integrations.manage'), async (req, res) => {
  const input = parse(webhookCreateSchema, req.body);
  await checkUrl(input.url);
  const secret = `whsec_${randomToken(24)}`;
  const [ep] = await db.insert(webhookEndpoints).values({ tenantId: tid(req), url: input.url, description: input.description, enabledEvents: input.enabledEvents, filters: input.filters, isActive: input.isActive, encryptedSecret: encrypt(secret) }).returning();
  await audit(req, 'integrations.webhook_created', { type: 'webhook_endpoint', id: ep!.id }, { url: input.url });
  // The signing secret is shown once, at creation time.
  res.status(201).json({ ...ep, encryptedSecret: undefined, secret });
});

integrationsRouter.patch('/webhook-endpoints/:id', requirePermission('integrations.manage'), async (req, res) => {
  const body = (req.body ?? {}) as Record<string, unknown>;
  const parsed = parse(webhookUpdateSchema, body);
  // Only apply keys the caller sent (schema defaults must not overwrite stored values).
  const input = Object.fromEntries(Object.entries(parsed).filter(([k]) => k in body)) as typeof parsed;
  if (input.url) await checkUrl(input.url);
  const [ep] = await db.update(webhookEndpoints).set({ ...input, updatedAt: new Date() }).where(and(eq(webhookEndpoints.id, String(req.params.id)), eq(webhookEndpoints.tenantId, tid(req)))).returning();
  if (!ep) throw notFound('Webhook endpoint');
  await audit(req, 'integrations.webhook_updated', { type: 'webhook_endpoint', id: ep.id });
  res.json({ ...ep, encryptedSecret: undefined });
});

integrationsRouter.post('/webhook-endpoints/:id/rotate-secret', requirePermission('integrations.manage'), async (req, res) => {
  const secret = `whsec_${randomToken(24)}`;
  const [ep] = await db.update(webhookEndpoints).set({ encryptedSecret: encrypt(secret), updatedAt: new Date() }).where(and(eq(webhookEndpoints.id, String(req.params.id)), eq(webhookEndpoints.tenantId, tid(req)))).returning();
  if (!ep) throw notFound('Webhook endpoint');
  await audit(req, 'integrations.webhook_secret_rotated', { type: 'webhook_endpoint', id: ep.id });
  res.json({ secret });
});

integrationsRouter.delete('/webhook-endpoints/:id', requirePermission('integrations.manage'), async (req, res) => {
  const [ep] = await db.delete(webhookEndpoints).where(and(eq(webhookEndpoints.id, String(req.params.id)), eq(webhookEndpoints.tenantId, tid(req)))).returning();
  if (!ep) throw notFound('Webhook endpoint');
  await audit(req, 'integrations.webhook_deleted', { type: 'webhook_endpoint', id: ep.id });
  res.json({ ok: true });
});

integrationsRouter.post('/webhook-endpoints/:id/test', requirePermission('integrations.manage'), async (req, res) => {
  const [ep] = await db.select().from(webhookEndpoints).where(and(eq(webhookEndpoints.id, String(req.params.id)), eq(webhookEndpoints.tenantId, tid(req))));
  if (!ep) throw notFound('Webhook endpoint');
  const eventId = crypto.randomUUID();
  const payload = { id: eventId, type: 'webhook.test', version: '2026-11-01', createdAt: new Date().toISOString(), tenantId: tid(req), data: { message: 'This is a test event from VoxPilot.' } };
  const [d] = await db.insert(webhookDeliveries).values({ tenantId: tid(req), endpointId: ep.id, eventId, eventType: 'webhook.test', payload, dedupeKey: `test:${eventId}` }).returning();
  await enqueue('webhooks.deliver', { deliveryId: d!.id }, { tenantId: tid(req), dedupeKey: `deliver:${d!.id}:1`, maxAttempts: 1 });
  res.json({ ok: true, deliveryId: d!.id });
});

integrationsRouter.get('/webhook-deliveries', requirePermission('integrations.view'), async (req, res) => {
  const { page, pageSize, offset } = pagination(req.query);
  const where = and(eq(webhookDeliveries.tenantId, tid(req)), req.query.endpointId ? eq(webhookDeliveries.endpointId, String(req.query.endpointId)) : undefined, req.query.status ? eq(webhookDeliveries.status, String(req.query.status)) : undefined);
  const [total] = await db.select({ n: sql<number>`count(*)::int` }).from(webhookDeliveries).where(where);
  const items = await db
    .select({ id: webhookDeliveries.id, endpointId: webhookDeliveries.endpointId, url: webhookEndpoints.url, eventId: webhookDeliveries.eventId, eventType: webhookDeliveries.eventType, status: webhookDeliveries.status, attemptCount: webhookDeliveries.attemptCount, responseStatus: webhookDeliveries.responseStatus, error: webhookDeliveries.error, replayOf: webhookDeliveries.replayOf, nextAttemptAt: webhookDeliveries.nextAttemptAt, lastAttemptAt: webhookDeliveries.lastAttemptAt, createdAt: webhookDeliveries.createdAt, payload: webhookDeliveries.payload, responseBody: webhookDeliveries.responseBody })
    .from(webhookDeliveries)
    .innerJoin(webhookEndpoints, eq(webhookEndpoints.id, webhookDeliveries.endpointId))
    .where(where)
    .orderBy(desc(webhookDeliveries.createdAt))
    .limit(pageSize)
    .offset(offset);
  res.json(paged(items, total?.n ?? 0, page, pageSize));
});

/** Manual replay. The Idempotency-Key header makes repeated replay requests safe. */
integrationsRouter.post('/webhook-deliveries/:deliveryId/replay', requirePermission('integrations.manage'), async (req, res) => {
  const [d] = await db.select().from(webhookDeliveries).where(and(eq(webhookDeliveries.id, String(req.params.deliveryId)), eq(webhookDeliveries.tenantId, tid(req))));
  if (!d) throw notFound('Delivery');
  const idem = (req.get('idempotency-key') ?? crypto.randomUUID()).slice(0, 80);
  const [replay] = await db
    .insert(webhookDeliveries)
    .values({ tenantId: d.tenantId, endpointId: d.endpointId, eventId: d.eventId, eventType: d.eventType, payload: d.payload, dedupeKey: `replay:${d.id}:${idem}`, replayOf: d.id })
    .onConflictDoNothing()
    .returning();
  if (replay) await enqueue('webhooks.deliver', { deliveryId: replay.id }, { tenantId: d.tenantId, dedupeKey: `deliver:${replay.id}:1`, maxAttempts: 1 });
  await audit(req, 'integrations.webhook_replayed', { type: 'webhook_delivery', id: d.id });
  res.json({ ok: true, deliveryId: replay?.id ?? null, duplicate: !replay });
});

integrationsRouter.get('/webhook-endpoints/:id/secret', requirePermission('integrations.manage'), async (req, res) => {
  // Secrets are never re-displayed after creation (spec §10). Rotate instead.
  void decrypt;
  res.status(410).json({ error: { code: 'gone', message: 'Signing secrets are only shown once. Rotate the secret to get a new one.' } });
});

// ---- API keys
integrationsRouter.get('/api-keys', requireUser, requirePermission('integrations.view'), async (req, res) => {
  const rows = await db
    .select(keyColumns)
    .from(apiKeys)
    .where(eq(apiKeys.tenantId, tid(req)))
    .orderBy(desc(apiKeys.createdAt));
  res.json({ items: rows });
});

integrationsRouter.post('/api-keys', requireUser, requirePermission('integrations.manage'), async (req, res) => {
  const settings = await getSettings();
  if (!settings.featureFlags.publicApi) throw badRequest('The public API is disabled by the platform administrator');
  const input = parse(apiKeyCreateSchema, req.body);
  const raw = `vp_live_${randomToken(30)}`;
  const [key] = await db
    .insert(apiKeys)
    .values({ tenantId: tid(req), name: input.name, prefix: raw.slice(0, 14), keyHash: sha256(raw), scopes: input.scopes, ipAllowlist: input.ipAllowlist, rateLimitPerMin: input.rateLimitPerMin, expiresAt: input.expiresInDays ? addDays(new Date(), input.expiresInDays) : null, createdBy: req.auth!.userId })
    .returning();
  await audit(req, 'integrations.api_key_created', { type: 'api_key', id: key!.id }, { scopes: input.scopes, ipAllowlist: input.ipAllowlist, rateLimitPerMin: input.rateLimitPerMin });
  res.status(201).json({ id: key!.id, name: key!.name, prefix: key!.prefix, scopes: key!.scopes, ipAllowlist: key!.ipAllowlist, rateLimitPerMin: key!.rateLimitPerMin, expiresAt: key!.expiresAt, key: raw });
});

integrationsRouter.patch('/api-keys/:keyId', requireUser, requirePermission('integrations.manage'), async (req, res) => {
  const input = parse(apiKeyUpdateSchema, req.body);
  const patch = Object.fromEntries(Object.entries(input).filter(([, v]) => v !== undefined));
  if (!Object.keys(patch).length) throw badRequest('Nothing to update');
  const [key] = await db
    .update(apiKeys)
    .set(patch)
    .where(and(eq(apiKeys.id, String(req.params.keyId)), eq(apiKeys.tenantId, tid(req)), isNull(apiKeys.revokedAt)))
    .returning(keyColumns);
  if (!key) throw notFound('API key');
  await audit(req, 'integrations.api_key_updated', { type: 'api_key', id: key.id }, { changed: Object.keys(patch), scopes: key.scopes, ipAllowlist: key.ipAllowlist, rateLimitPerMin: key.rateLimitPerMin });
  res.json(key);
});

integrationsRouter.post('/api-keys/:keyId/rotate', requireUser, requirePermission('integrations.manage'), async (req, res) => {
  const [old] = await db.select().from(apiKeys).where(and(eq(apiKeys.id, String(req.params.keyId)), eq(apiKeys.tenantId, tid(req)), isNull(apiKeys.revokedAt)));
  if (!old) throw notFound('API key');
  const raw = `vp_live_${randomToken(30)}`;
  const [key] = await db.transaction(async (tx) => {
    await tx.update(apiKeys).set({ revokedAt: new Date() }).where(eq(apiKeys.id, old.id));
    return tx.insert(apiKeys).values({ tenantId: old.tenantId, name: old.name, prefix: raw.slice(0, 14), keyHash: sha256(raw), scopes: old.scopes, ipAllowlist: old.ipAllowlist, rateLimitPerMin: old.rateLimitPerMin, expiresAt: old.expiresAt, createdBy: req.auth!.userId }).returning();
  });
  await audit(req, 'integrations.api_key_rotated', { type: 'api_key', id: key!.id }, { previous: old.id });
  res.json({ id: key!.id, name: key!.name, prefix: key!.prefix, scopes: key!.scopes, ipAllowlist: key!.ipAllowlist, rateLimitPerMin: key!.rateLimitPerMin, expiresAt: key!.expiresAt, key: raw });
});

integrationsRouter.delete('/api-keys/:keyId', requireUser, requirePermission('integrations.manage'), async (req, res) => {
  const [key] = await db.update(apiKeys).set({ revokedAt: new Date() }).where(and(eq(apiKeys.id, String(req.params.keyId)), eq(apiKeys.tenantId, tid(req)))).returning();
  if (!key) throw notFound('API key');
  await audit(req, 'integrations.api_key_revoked', { type: 'api_key', id: key.id });
  res.json({ ok: true });
});

// ---- Workflows
integrationsRouter.get('/workflows', requireUser, requirePermission('integrations.view'), async (req, res) => {
  const rows = await db.select().from(workflows).where(eq(workflows.tenantId, tid(req))).orderBy(desc(workflows.updatedAt));
  const stats = await db
    .select({ workflowId: workflowRuns.workflowId, total: sql<number>`count(*)::int`, succeeded: sql<number>`count(*) filter (where ${workflowRuns.status} = 'succeeded')::int`, failed: sql<number>`count(*) filter (where ${workflowRuns.status} = 'failed')::int`, lastRunAt: sql<string>`max(${workflowRuns.createdAt})` })
    .from(workflowRuns)
    .where(eq(workflowRuns.tenantId, tid(req)))
    .groupBy(workflowRuns.workflowId);
  const m = new Map(stats.map((s) => [s.workflowId, s]));
  res.json({ items: rows.map((w) => ({ ...w, stats: m.get(w.id) ?? { total: 0, succeeded: 0, failed: 0, lastRunAt: null } })) });
});

function validateActions(actions: { type: string; config: Record<string, any> }[]) {
  return Promise.all(
    actions.map(async (a) => {
      if (a.type === 'send_webhook') await checkUrl(String(a.config.url ?? ''));
      if (a.type === 'add_tag' && !String(a.config.tag ?? '').trim()) throw badRequest('Tag action needs a tag');
    }),
  );
}

integrationsRouter.post('/workflows', requireUser, requirePermission('workflows.manage'), async (req, res) => {
  const settings = await getSettings();
  if (!settings.featureFlags.workflows) throw badRequest('Workflows are disabled by the platform administrator');
  const input = parse(workflowSchema, req.body);
  await validateActions(input.actions);
  const definition = { match: input.match, conditions: input.conditions, actions: input.actions };
  const [wf] = await db.insert(workflows).values({ tenantId: tid(req), name: input.name, description: input.description, trigger: input.trigger, isActive: input.isActive, definition, createdBy: req.auth!.userId }).returning();
  await db.insert(workflowVersions).values({ workflowId: wf!.id, version: 1, definition: { trigger: input.trigger, ...definition } });
  await audit(req, 'workflows.created', { type: 'workflow', id: wf!.id });
  res.status(201).json(wf);
});

integrationsRouter.patch('/workflows/:id', requireUser, requirePermission('workflows.manage'), async (req, res) => {
  const [wf] = await db.select().from(workflows).where(and(eq(workflows.id, String(req.params.id)), eq(workflows.tenantId, tid(req))));
  if (!wf) throw notFound('Workflow');
  const input = parsePatch(workflowSchema.partial(), req.body);
  const definitionChanged = input.conditions !== undefined || input.actions !== undefined || input.match !== undefined || input.trigger !== undefined;
  if (input.actions) await validateActions(input.actions);
  const def = wf.definition as any;
  const definition = { match: input.match ?? def.match, conditions: input.conditions ?? def.conditions, actions: input.actions ?? def.actions };
  const version = definitionChanged ? wf.version + 1 : wf.version;
  const [updated] = await db
    .update(workflows)
    .set({ ...(input.name ? { name: input.name } : {}), ...(input.description !== undefined ? { description: input.description } : {}), ...(input.trigger ? { trigger: input.trigger } : {}), ...(input.isActive !== undefined ? { isActive: input.isActive } : {}), definition, version, updatedAt: new Date() })
    .where(eq(workflows.id, wf.id))
    .returning();
  if (definitionChanged) await db.insert(workflowVersions).values({ workflowId: wf.id, version, definition: { trigger: input.trigger ?? wf.trigger, ...definition } }).onConflictDoNothing();
  await audit(req, 'workflows.updated', { type: 'workflow', id: wf.id }, { version });
  res.json(updated);
});

integrationsRouter.delete('/workflows/:id', requireUser, requirePermission('workflows.manage'), async (req, res) => {
  const [wf] = await db.delete(workflows).where(and(eq(workflows.id, String(req.params.id)), eq(workflows.tenantId, tid(req)))).returning();
  if (!wf) throw notFound('Workflow');
  await audit(req, 'workflows.deleted', { type: 'workflow', id: wf.id });
  res.json({ ok: true });
});

integrationsRouter.get('/workflows/:id/runs', requireUser, requirePermission('integrations.view'), async (req, res) => {
  const rows = await db.select().from(workflowRuns).where(and(eq(workflowRuns.workflowId, String(req.params.id)), eq(workflowRuns.tenantId, tid(req)))).orderBy(desc(workflowRuns.createdAt)).limit(50);
  const versions = await db.select().from(workflowVersions).where(eq(workflowVersions.workflowId, String(req.params.id))).orderBy(desc(workflowVersions.version));
  res.json({ items: rows, versions });
});

/** Fire a synthetic event to test a workflow end-to-end. */
integrationsRouter.post('/workflows/:id/test', requireUser, requirePermission('workflows.manage'), async (req, res) => {
  const [wf] = await db.select().from(workflows).where(and(eq(workflows.id, String(req.params.id)), eq(workflows.tenantId, tid(req))));
  if (!wf) throw notFound('Workflow');
  const sample = (req.body as any)?.payload ?? { call: { status: 'completed', disposition: 'qualified', durationSec: 142 }, insights: { sentiment: 'positive', leadScore: 82, leadTemperature: 'hot', qualified: true }, contact: null, test: true };
  const eventId = await emitEvent(tid(req), wf.trigger as any, sample, { dedupeKey: `wftest:${wf.id}:${Date.now()}` });
  res.json({ ok: true, eventId });
});
