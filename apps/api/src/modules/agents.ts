import { isPluginEnabled as isPluginOn } from '../services/plugins';
import { Router, type Request } from 'express';
import { and, desc, eq, ilike, inArray, isNull, ne, or, sql } from 'drizzle-orm';
import {
  AGENT_EXPORT_FORMAT,
  AGENT_EXPORT_VERSION,
  agentExportDocSchema,
  agentImportOptionsSchema,
  type AgentExportReferences,
  AGENT_TYPES,
  FLOW_SECRET_MASK,
  agentConfigSchema,
  complianceSettingsSchema,
  createAgentSchema,
  flowTexts,
  incomingConfigSchema,
  publishAgentSchema,
  starterFlow,
  testAgentSchema,
  testCallSchema,
  updateAgentSchema,
  validateFlow,
  type AgentConfig,
  type AgentType,
  type Flow,
} from '@voxpilot/shared';
import { db } from '../db/client';
import { agentVersions, agents, calls, campaigns, flowExecutions, forms, knowledgeSources, sipTrunks, tenants, users } from '../db/schema';
import { encrypt } from '../lib/crypto';
import { AppError, badRequest, notFound } from '../lib/errors';
import { normalizePhone } from '../lib/phone';
import { requirePermission, requireTenant, tid } from '../middleware/auth';
import { paged, pagination, parse } from '../middleware/http';
import { audit } from '../services/audit';
import { assertWithinLimit } from '../services/limits';
import { withIdempotency } from '../services/idempotency';
import { assertNoBannedWords } from '../services/moderation';
import { agentTurn, resolveAgentConfig, startConversation, type RuntimeAgent } from '../engine/agent-runtime';
import { applyVoiceAgent, loadVoiceProfile, tenantName } from '../engine/agents';
import { resolveCueMedia } from '../engine/flow-runtime';
import { startTestCall } from '../engine/dialer';
import { ELEVENLABS_MODELS, listVoices, synthesize, validateVoiceSelection } from '../providers/voice';
import { llmAvailable } from '../providers/llm';
import { AGENT_TEMPLATES } from './agent-templates';
import { getTelephony } from '../providers/telephony';
import { registerVoiceCloneRoutes } from './voice-clones';

export const agentsRouter = Router();

/** Flow agents need the Flow Builder plugin; reject creating or switching to them while it is off. */
async function flowPluginGuard(req: import('express').Request, _res: import('express').Response, next: import('express').NextFunction) {
  try {
    const type = req.body?.agentType ?? req.body?.agent?.agentType;
    if (type === 'flow' && !(await isPluginOn('flow_builder'))) return next(new AppError(403, 'plugin_disabled', 'Flow agents are disabled by the platform administrator.'));
    next();
  } catch (e) {
    next(e);
  }
}
agentsRouter.use(requireTenant);

type AgentRow = typeof agents.$inferSelect;

async function loadAgent(tenantId: string, id: string) {
  const [a] = await db.select().from(agents).where(and(eq(agents.id, id), eq(agents.tenantId, tenantId)));
  if (!a) throw notFound('Agent');
  return a;
}

const isPlainObject = (v: unknown): v is Record<string, unknown> => !!v && typeof v === 'object' && !Array.isArray(v);

/**
 * zod's `.partial()` still applies field defaults, so a parsed partial config contains every key.
 * Keep only the paths the client actually sent (validated values from `parsed`, shape from `raw`).
 */
export function pickSent(parsed: unknown, raw: unknown): unknown {
  if (!isPlainObject(parsed) || !isPlainObject(raw)) return parsed;
  const out: Record<string, unknown> = {};
  for (const k of Object.keys(raw)) if (k in parsed) out[k] = pickSent(parsed[k], raw[k]);
  return out;
}

/** Deep-merge a partial config into the current one: objects merge key by key, arrays and scalars replace. */
export function deepMergeConfig(current: unknown, patch: unknown): unknown {
  if (!isPlainObject(current) || !isPlainObject(patch)) return patch === undefined ? current : patch;
  const out: Record<string, unknown> = { ...current };
  for (const [k, v] of Object.entries(patch)) out[k] = deepMergeConfig(current[k], v);
  return out;
}

function merge(current: Record<string, unknown>, patch: Record<string, unknown> | undefined, raw?: unknown) {
  const sent = raw === undefined ? patch : pickSent(patch, raw);
  return agentConfigSchema.parse(deepMergeConfig(current, sent ?? {}));
}

// ---------------------------------------------------------------- secrets in flow API-call headers

function mapApiHeaders(flow: Flow | null, fn: (h: { key: string; value: string; secret?: boolean }, nodeId: string) => { key: string; value: string; secret?: boolean }): Flow | null {
  if (!flow) return flow;
  return {
    ...flow,
    nodes: flow.nodes.map((n) => ((n.type === 'api_call' || n.type === 'webhook') && n.data.headers?.length ? { ...n, data: { ...n.data, headers: n.data.headers.map((h) => fn(h, n.id)) } } : n)),
  };
}

/** Webhook nodes' signing secrets (same at-rest rules as secret headers). */
function mapWebhookSecrets(flow: Flow | null, fn: (secret: string | undefined, nodeId: string) => string | undefined): Flow | null {
  if (!flow) return flow;
  return { ...flow, nodes: flow.nodes.map((n) => (n.type === 'webhook' ? { ...n, data: { ...n.data, secret: fn(n.data.secret, n.id) } } : n)) };
}

/** Never return stored secret header values or webhook signing secrets. */
export function sanitizeConfig(config: AgentConfig): AgentConfig {
  return { ...config, flow: mapWebhookSecrets(mapApiHeaders(config.flow, (h) => (h.secret ? { ...h, value: h.value ? FLOW_SECRET_MASK : '' } : h)), (v) => (v ? FLOW_SECRET_MASK : undefined)) };
}

/** Encrypt new secret header values; the mask placeholder keeps the previously stored value. */
function sealSecrets(next: AgentConfig, prev: AgentConfig | null): AgentConfig {
  const prevValue = (nodeId: string, key: string) => prev?.flow?.nodes.find((n) => n.id === nodeId)?.data.headers?.find((h) => h.key === key && h.secret)?.value ?? '';
  const headersSealed = mapApiHeaders(next.flow, (h, nodeId) => {
    if (h.value === FLOW_SECRET_MASK) return { ...h, value: h.secret ? prevValue(nodeId, h.key) : '' };
    if (h.secret && h.value) return { ...h, value: `enc:${encrypt(h.value)}` };
    return h;
  });
  return {
    ...next,
    flow: mapWebhookSecrets(headersSealed, (v, nodeId) => {
      if (!v) return undefined;
      if (v === FLOW_SECRET_MASK) return prev?.flow?.nodes.find((n) => n.id === nodeId && n.type === 'webhook')?.data.secret || undefined;
      if (v.startsWith('enc:')) return prev?.flow?.nodes.some((n) => n.id === nodeId && n.data.secret === v) ? v : undefined; // never accept foreign ciphertext
      return `enc:${encrypt(v)}`;
    }),
  };
}

function publicAgent<T extends AgentRow>(a: T) {
  return { ...a, config: sanitizeConfig(resolveAgentConfig(a.config)) };
}

// ---------------------------------------------------------------- tenant-owned references

/** Drop references to knowledge sources, forms and SIP trunks the tenant does not own. */
async function filterOwnedRefs(tenantId: string, config: AgentConfig): Promise<AgentConfig> {
  const c = structuredClone(config);
  if (c.knowledgeSourceIds.length) {
    const owned = await db.select({ id: knowledgeSources.id }).from(knowledgeSources).where(and(eq(knowledgeSources.tenantId, tenantId), inArray(knowledgeSources.id, c.knowledgeSourceIds)));
    const ok = new Set(owned.map((o) => o.id));
    c.knowledgeSourceIds = c.knowledgeSourceIds.filter((id) => ok.has(id));
  }
  const formRefs = [...c.formIds, ...(c.flow?.nodes.map((n) => n.data.formId).filter((x): x is string => !!x) ?? []), ...(c.incoming?.routes.map((r) => r.formId).filter((x): x is string => !!x) ?? [])];
  if (formRefs.length) {
    const owned = await db.select({ id: forms.id }).from(forms).where(and(eq(forms.tenantId, tenantId), inArray(forms.id, [...new Set(formRefs)])));
    const ok = new Set(owned.map((o) => o.id));
    c.formIds = c.formIds.filter((id) => ok.has(id));
    if (c.flow) c.flow.nodes = c.flow.nodes.map((n) => (n.data.formId && !ok.has(n.data.formId) ? { ...n, data: { ...n.data, formId: undefined } } : n));
    if (c.incoming) c.incoming.routes = c.incoming.routes.map((r) => (r.formId && !ok.has(r.formId) ? { ...r, formId: null } : r));
  }
  if (c.voiceAgentId) {
    // Voice Agent must be one of this tenant's own prompt / incoming agents.
    const [va] = await db.select({ id: agents.id }).from(agents).where(and(eq(agents.id, c.voiceAgentId), eq(agents.tenantId, tenantId), ne(agents.agentType, 'flow'), ne(agents.status, 'archived')));
    if (!va) c.voiceAgentId = null;
  }
  if (c.telephony.sipTrunkId) {
    const [trunk] = await db
      .select({ id: sipTrunks.id })
      .from(sipTrunks)
      .where(and(eq(sipTrunks.id, c.telephony.sipTrunkId), or(eq(sipTrunks.tenantId, tenantId), isNull(sipTrunks.tenantId))));
    if (!trunk) c.telephony = { ...c.telephony, sipTrunkId: null };
  }
  return c;
}

/** Strip ids that only make sense inside the exporting workspace. */
function portableConfig(config: AgentConfig): AgentConfig {
  const c = structuredClone(config);
  c.knowledgeSourceIds = [];
  c.formIds = [];
  c.telephony = { provider: c.telephony.provider === 'sip' ? 'default' : c.telephony.provider, sipTrunkId: null };
  c.realtime = { ...c.realtime, elevenlabsAgentId: '' };
  c.voiceAgentId = null;
  if (c.flow) {
    c.flow = mapWebhookSecrets(mapApiHeaders(c.flow, (h) => (h.secret ? { ...h, value: '' } : h)), () => undefined)!;
    c.flow.nodes = c.flow.nodes.map((n) => (n.data.formId ? { ...n, data: { ...n.data, formId: undefined } } : n));
    c.flow.nodes = c.flow.nodes.map((n) => (n.data.audioKey ? { ...n, data: { ...n.data, audioKey: undefined } } : n));
  }
  if (c.incoming) c.incoming.routes = c.incoming.routes.map((r) => ({ ...r, formId: null }));
  return c;
}

// ---------------------------------------------------------------- moderation & validation

async function moderate(name: string | undefined, description: string | undefined, c: AgentConfig) {
  await assertNoBannedWords([
    name,
    description,
    c.objective,
    c.systemPrompt,
    c.greeting,
    c.closing,
    c.behavior.fallbackResponse,
    c.behavior.refusalMessage,
    c.behavior.voicemailMessage,
    ...flowTexts(c.flow),
    c.incoming?.menuPrompt,
    c.incoming?.afterHoursMessage,
    ...(c.incoming?.routes.map((r) => r.message) ?? []),
  ]);
}

/** Corruption checks that block even a draft save (incomplete flows are fine until publish). */
function assertFlowStructure(flow: Flow | null) {
  if (!flow) return;
  const ids = new Set<string>();
  for (const n of flow.nodes) {
    if (ids.has(n.id)) throw badRequest(`Flow: two nodes share the id "${n.id}"`);
    ids.add(n.id);
  }
  const dangling = flow.edges.filter((e) => !ids.has(e.source) || !ids.has(e.target));
  if (dangling.length) throw badRequest(`Flow: ${dangling.length} connection(s) point to nodes that do not exist`);
}

function normalizeForType(type: AgentType, config: AgentConfig): AgentConfig {
  if (type === 'flow' && !config.flow) return { ...config, flow: starterFlow() };
  if (type === 'incoming' && !config.incoming) return { ...config, incoming: incomingConfigSchema.parse({ menuPrompt: 'How can I direct your call today?' }) };
  return config;
}

function flowValidationFor(type: string, config: AgentConfig) {
  return type === 'flow' ? validateFlow(config.flow, { greeting: config.greeting }) : null;
}

export const runtimeOf = (a: AgentRow): RuntimeAgent => ({ id: a.id, tenantId: a.tenantId, name: a.name, language: a.language, timezone: a.timezone, agentType: a.agentType as AgentType, version: null, config: resolveAgentConfig(a.config) });

// ---------------------------------------------------------------- routes

agentsRouter.get('/agents/templates', requirePermission('agents.view'), (_req, res) => res.json({ items: AGENT_TEMPLATES }));

agentsRouter.get('/agents', requirePermission('agents.view'), async (req, res) => {
  const q = String(req.query.q ?? '').trim();
  const status = String(req.query.status ?? '');
  const type = String(req.query.type ?? '');
  const rows = await db
    .select()
    .from(agents)
    .where(
      and(
        eq(agents.tenantId, tid(req)),
        status && status !== 'all' ? eq(agents.status, status) : status === 'all' ? undefined : ne(agents.status, 'archived'),
        q ? ilike(agents.name, `%${q}%`) : undefined,
        (AGENT_TYPES as readonly string[]).includes(type) ? eq(agents.agentType, type) : undefined,
      ),
    )
    .orderBy(desc(agents.updatedAt));
  const stats = await db
    .select({ agentId: calls.agentId, total: sql<number>`count(*)::int`, completed: sql<number>`count(*) filter (where ${calls.status} = 'completed')::int`, avgDuration: sql<number>`coalesce(avg(${calls.durationSec}) filter (where ${calls.status} = 'completed'), 0)::int` })
    .from(calls)
    .where(eq(calls.tenantId, tid(req)))
    .groupBy(calls.agentId);
  const byId = new Map(stats.map((s) => [s.agentId, s]));
  res.json({ items: rows.map((a) => ({ ...publicAgent(a), stats: byId.get(a.id) ?? { total: 0, completed: 0, avgDuration: 0 } })) });
});

export async function insertAgent(req: Request, input: { name: string; description: string; language: string; timezone: string; direction: string; agentType: AgentType; config: Partial<AgentConfig> }, auditAction: string) {
  await assertWithinLimit(tid(req), 'agents');
  let config = normalizeForType(input.agentType, agentConfigSchema.parse(input.config ?? {}));
  config = await filterOwnedRefs(tid(req), sealSecrets(config, null));
  assertFlowStructure(config.flow);
  await moderate(input.name, input.description, config);
  const [a] = await db
    .insert(agents)
    .values({ tenantId: tid(req), name: input.name, description: input.description, language: input.language, timezone: input.timezone, direction: input.direction, agentType: input.agentType, config, createdBy: req.auth!.userId })
    .returning();
  await audit(req, auditAction, { type: 'agent', id: a!.id }, { agentType: input.agentType });
  return a!;
}

agentsRouter.post('/agents', requirePermission('agents.manage'), flowPluginGuard, async (req, res) => {
  const input = parse(createAgentSchema, req.body);
  const a = await insertAgent(req, input, 'agents.created');
  res.status(201).json(publicAgent(a));
});

// ---------------------------------------------------------------- portable export / import (v2)

/** Names of the workspace-specific things an agent links to, so another workspace can re-link them. */
async function exportReferences(tenantId: string, c: AgentConfig): Promise<AgentExportReferences> {
  const ks = c.knowledgeSourceIds.length
    ? await db.select({ id: knowledgeSources.id, name: knowledgeSources.name, type: knowledgeSources.type }).from(knowledgeSources).where(and(eq(knowledgeSources.tenantId, tenantId), inArray(knowledgeSources.id, c.knowledgeSourceIds)))
    : [];
  const formRefs: { id: string; at: string }[] = [
    ...c.formIds.map((id) => ({ id, at: 'config' })),
    ...(c.flow?.nodes.filter((n) => n.data.formId).map((n) => ({ id: n.data.formId!, at: `node:${n.id}` })) ?? []),
    ...(c.incoming?.routes.filter((r) => r.formId).map((r) => ({ id: r.formId!, at: `route:${r.id}` })) ?? []),
  ];
  const fs = formRefs.length ? await db.select({ id: forms.id, name: forms.name }).from(forms).where(and(eq(forms.tenantId, tenantId), inArray(forms.id, [...new Set(formRefs.map((f) => f.id))]))) : [];
  const formName = new Map(fs.map((f) => [f.id, f.name]));
  let sipTrunk: { name: string } | null = null;
  if (c.telephony.provider === 'sip' && c.telephony.sipTrunkId) {
    const [t] = await db.select({ name: sipTrunks.name }).from(sipTrunks).where(and(eq(sipTrunks.id, c.telephony.sipTrunkId), or(eq(sipTrunks.tenantId, tenantId), isNull(sipTrunks.tenantId))));
    sipTrunk = t ? { name: t.name } : null;
  }
  return {
    knowledgeSources: ks.map((k) => ({ name: k.name, type: k.type })),
    forms: formRefs.filter((f) => formName.has(f.id)).map((f) => ({ name: formName.get(f.id)!, at: f.at })),
    sipTrunk,
  };
}

/** Re-link exported references by (case-insensitive) name in this workspace. */
async function resolveReferences(tenantId: string, refs: AgentExportReferences | undefined, config: AgentConfig) {
  const c = structuredClone(config);
  const resolved: { kind: string; name: string; id: string; at?: string }[] = [];
  const unresolved: { kind: string; name: string; at?: string }[] = [];
  if (!refs) return { config: c, resolved, unresolved, hasSip: false };
  const lc = (s: string) => s.trim().toLowerCase();
  if (refs.knowledgeSources.length) {
    const rows = await db.select({ id: knowledgeSources.id, name: knowledgeSources.name }).from(knowledgeSources).where(eq(knowledgeSources.tenantId, tenantId));
    for (const k of refs.knowledgeSources) {
      const hit = rows.find((r) => lc(r.name) === lc(k.name));
      if (hit) {
        if (!c.knowledgeSourceIds.includes(hit.id)) c.knowledgeSourceIds.push(hit.id);
        resolved.push({ kind: 'knowledgeSource', name: k.name, id: hit.id });
      } else unresolved.push({ kind: 'knowledgeSource', name: k.name });
    }
  }
  if (refs.forms.length) {
    const rows = await db.select({ id: forms.id, name: forms.name }).from(forms).where(eq(forms.tenantId, tenantId));
    for (const f of refs.forms) {
      const hit = rows.find((r) => lc(r.name) === lc(f.name));
      if (!hit) {
        unresolved.push({ kind: 'form', name: f.name, at: f.at });
        continue;
      }
      resolved.push({ kind: 'form', name: f.name, id: hit.id, at: f.at });
      if (f.at === 'config') {
        if (!c.formIds.includes(hit.id)) c.formIds.push(hit.id);
      } else if (f.at.startsWith('node:') && c.flow) {
        const nodeId = f.at.slice(5);
        c.flow.nodes = c.flow.nodes.map((n) => (n.id === nodeId ? { ...n, data: { ...n.data, formId: hit.id } } : n));
      } else if (f.at.startsWith('route:') && c.incoming) {
        const routeId = f.at.slice(6);
        c.incoming.routes = c.incoming.routes.map((r) => (r.id === routeId ? { ...r, formId: hit.id } : r));
      }
    }
  }
  if (refs.sipTrunk) {
    const rows = await db.select({ id: sipTrunks.id, name: sipTrunks.name }).from(sipTrunks).where(or(eq(sipTrunks.tenantId, tenantId), isNull(sipTrunks.tenantId)));
    const hit = rows.find((r) => lc(r.name) === lc(refs.sipTrunk!.name));
    if (hit) {
      c.telephony = { ...c.telephony, provider: 'sip', sipTrunkId: hit.id };
      resolved.push({ kind: 'sipTrunk', name: refs.sipTrunk.name, id: hit.id });
    } else unresolved.push({ kind: 'sipTrunk', name: refs.sipTrunk.name });
  }
  return { config: c, resolved, unresolved, hasSip: !!refs.sipTrunk };
}

const AGENT_FIELDS = ['name', 'description', 'language', 'timezone', 'direction', 'agentType'] as const;

/** Field-level diff for dry runs (scalars show from/to; objects are flagged as changed). */
function diffAgent(prev: Record<string, unknown>, prevConfig: AgentConfig, next: Record<string, unknown>, nextConfig: AgentConfig) {
  const changes: { field: string; from?: unknown; to?: unknown }[] = [];
  for (const f of AGENT_FIELDS) if (prev[f] !== next[f]) changes.push({ field: f, from: prev[f], to: next[f] });
  const keys = new Set([...Object.keys(prevConfig), ...Object.keys(nextConfig)]);
  for (const k of keys) {
    const a = (prevConfig as any)[k];
    const b = (nextConfig as any)[k];
    if (JSON.stringify(a) === JSON.stringify(b)) continue;
    const scalar = (v: unknown) => v === null || ['string', 'number', 'boolean'].includes(typeof v);
    changes.push(scalar(a) && scalar(b) ? { field: `config.${k}`, from: a, to: b } : { field: `config.${k}` });
  }
  return changes;
}

/** Blank secret header values in an import mean "keep what the target agent already stores". */
function keepBlankSecrets(c: AgentConfig): AgentConfig {
  return { ...c, flow: mapApiHeaders(c.flow, (h) => (h.secret && !h.value ? { ...h, value: FLOW_SECRET_MASK } : h)) };
}

const boolish = (v: unknown) => (v === undefined ? undefined : v === true || v === 'true' || v === '1');

/**
 * Import a portable agent export (same plan limits and moderation as create).
 * Options (body fields or query): mode=create|update, targetAgentId (update), dryRun. Supports Idempotency-Key.
 */
agentsRouter.post('/agents/import', requirePermission('agents.manage'), flowPluginGuard, async (req, res) => {
  const { mode, targetAgentId, dryRun, ...docBody } = (req.body ?? {}) as Record<string, unknown>;
  const opts = parse(agentImportOptionsSchema, {
    mode: mode ?? req.query.mode,
    targetAgentId: targetAgentId ?? req.query.targetAgentId,
    dryRun: boolish(dryRun ?? req.query.dryRun) ?? false,
  });
  if (opts.mode === 'update' && !opts.targetAgentId) throw badRequest('targetAgentId is required when mode is "update"');
  const doc = parse(agentExportDocSchema, docBody);
  const tenantId = tid(req);
  await withIdempotency(req, res, 'agents.import', async () => {
    const problems: string[] = [];
    const refs = await resolveReferences(tenantId, doc.references, portableConfig(agentConfigSchema.parse(doc.agent.config ?? {})));
    const type = doc.agent.agentType as AgentType;
    const target = opts.mode === 'update' ? await loadAgent(tenantId, opts.targetAgentId!) : null;
    if (target?.status === 'archived') problems.push('The target agent is archived. Restore it or import as a new agent.');
    const prevConfig = target ? resolveAgentConfig(target.config) : null;
    let next = refs.config;
    if (prevConfig) {
      // Keep workspace-specific settings the export cannot carry.
      if (!refs.hasSip) next.telephony = prevConfig.telephony;
      if (!next.realtime.elevenlabsAgentId) next.realtime = { ...next.realtime, elevenlabsAgentId: prevConfig.realtime.elevenlabsAgentId };
      next = keepBlankSecrets(next);
    }
    next = normalizeForType(type, agentConfigSchema.parse(next));
    next = await filterOwnedRefs(tenantId, sealSecrets(next, prevConfig));
    try {
      assertFlowStructure(next.flow);
    } catch (e) {
      problems.push((e as Error).message);
    }
    try {
      await moderate(doc.agent.name, doc.agent.description, next);
    } catch (e) {
      problems.push((e as Error).message);
    }
    if (!target) {
      try {
        await assertWithinLimit(tenantId, 'agents');
      } catch (e) {
        problems.push((e as Error).message);
      }
    }
    if (type === 'flow' && !(await isPluginOn('flow_builder'))) problems.push('Flow agents are disabled by the platform administrator.');
    const summary = {
      mode: opts.mode,
      action: target ? 'update' : 'create',
      formatVersion: doc.version,
      agent: { id: target?.id ?? null, name: doc.agent.name, agentType: type },
      references: { resolved: refs.resolved, unresolved: refs.unresolved },
      flowValidation: flowValidationFor(type, next),
    };
    if (opts.dryRun) {
      const changes = target
        ? diffAgent(target as unknown as Record<string, unknown>, prevConfig!, { ...doc.agent }, next)
        : [{ field: 'agent', to: 'new draft agent' }];
      return { status: 200, body: { dryRun: true, valid: problems.length === 0, problems, changes, ...summary } };
    }
    if (problems.length) throw badRequest(`Cannot import: ${problems.join('; ')}`, problems);
    if (!target) {
      const a = await insertAgent(req, { ...doc.agent, config: next }, 'agents.imported');
      return { status: 201, body: { ...publicAgent(a), import: summary } };
    }
    const [updated] = await db
      .update(agents)
      .set({ name: doc.agent.name, description: doc.agent.description, language: doc.agent.language, timezone: doc.agent.timezone, direction: doc.agent.direction, agentType: type, config: next, hasUnpublishedChanges: true, updatedAt: new Date() })
      .where(and(eq(agents.id, target.id), eq(agents.tenantId, tenantId)))
      .returning();
    await audit(req, 'agents.imported', { type: 'agent', id: target.id }, { mode: 'update', agentType: type, unresolved: refs.unresolved.length });
    return { status: 200, body: { ...publicAgent(updated!), import: summary } };
  });
});

agentsRouter.get('/agents/:id', requirePermission('agents.view'), async (req, res) => {
  const a = await loadAgent(tid(req), String(req.params.id));
  const sources = await db.select({ id: knowledgeSources.id, name: knowledgeSources.name, status: knowledgeSources.status, type: knowledgeSources.type }).from(knowledgeSources).where(eq(knowledgeSources.tenantId, tid(req)));
  const config = resolveAgentConfig(a.config);
  res.json({ ...a, config: sanitizeConfig(config), flowValidation: flowValidationFor(a.agentType, config), knowledgeSources: sources, llmAvailable: await llmAvailable(tid(req)) });
});

agentsRouter.get('/agents/:id/export', requirePermission('agents.view'), async (req, res) => {
  const a = await loadAgent(tid(req), String(req.params.id));
  const resolved = resolveAgentConfig(a.config);
  // Stable, versioned document: workspace ids are stripped and re-linked on import by name via `references`.
  const doc = {
    format: AGENT_EXPORT_FORMAT,
    version: AGENT_EXPORT_VERSION,
    exportedAt: new Date().toISOString(),
    agent: { name: a.name, description: a.description, language: a.language, timezone: a.timezone, direction: a.direction, agentType: a.agentType, config: portableConfig(resolved) },
    references: await exportReferences(tid(req), resolved),
  };
  const slug = a.name.toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, '').slice(0, 60) || 'agent';
  await audit(req, 'agents.exported', { type: 'agent', id: a.id });
  res.setHeader('content-disposition', `attachment; filename="${slug}.voxpilot-agent.json"`);
  res.setHeader('cache-control', 'no-store');
  res.json(doc);
});

agentsRouter.patch('/agents/:id', requirePermission('agents.manage'), flowPluginGuard, async (req, res) => {
  const a = await loadAgent(tid(req), String(req.params.id));
  const input = parse(updateAgentSchema, req.body);
  const prev = resolveAgentConfig(a.config);
  const type = (input.agentType ?? a.agentType) as AgentType;
  let config: AgentConfig | undefined;
  if (input.config || input.agentType) {
    config = normalizeForType(type, input.config ? merge(a.config, input.config, (req.body as { config?: unknown } | undefined)?.config) : prev);
    config = await filterOwnedRefs(tid(req), sealSecrets(config, prev));
    assertFlowStructure(config.flow);
  }
  await moderate(input.name, input.description, config ?? prev);
  const [updated] = await db
    .update(agents)
    .set({
      ...(input.name ? { name: input.name } : {}),
      ...(input.description !== undefined ? { description: input.description } : {}),
      ...(input.language ? { language: input.language } : {}),
      ...(input.timezone ? { timezone: input.timezone } : {}),
      ...(input.direction ? { direction: input.direction } : {}),
      ...(input.agentType ? { agentType: input.agentType } : {}),
      ...(input.status === 'archived' ? { status: 'archived' } : {}),
      ...(config ? { config } : {}),
      hasUnpublishedChanges: true,
      updatedAt: new Date(),
    })
    .where(and(eq(agents.id, a.id), eq(agents.tenantId, tid(req))))
    .returning();
  await audit(req, 'agents.updated', { type: 'agent', id: a.id }, { fields: Object.keys(input) });
  const resolved = resolveAgentConfig(updated!.config);
  res.json({ ...updated, config: sanitizeConfig(resolved), flowValidation: flowValidationFor(updated!.agentType, resolved) });
});

agentsRouter.delete('/agents/:id', requirePermission('agents.manage'), async (req, res) => {
  const a = await loadAgent(tid(req), String(req.params.id));
  const [inUse] = await db.select({ id: campaigns.id }).from(campaigns).where(and(eq(campaigns.agentId, a.id), sql`${campaigns.status} in ('running','scheduled','queued','paused')`)).limit(1);
  if (inUse) throw badRequest('This agent is used by an active campaign. Pause or finish the campaign first.');
  await db.update(agents).set({ status: 'archived', updatedAt: new Date() }).where(eq(agents.id, a.id));
  await audit(req, 'agents.archived', { type: 'agent', id: a.id });
  res.json({ ok: true });
});

agentsRouter.post('/agents/:id/duplicate', requirePermission('agents.manage'), async (req, res) => {
  const a = await loadAgent(tid(req), String(req.params.id));
  await assertWithinLimit(tid(req), 'agents');
  const [copy] = await db
    .insert(agents)
    .values({ tenantId: a.tenantId, name: `${a.name} (copy)`.slice(0, 80), description: a.description, language: a.language, timezone: a.timezone, direction: a.direction, agentType: a.agentType, config: a.config, createdBy: req.auth!.userId })
    .returning();
  await audit(req, 'agents.duplicated', { type: 'agent', id: copy!.id }, { from: a.id });
  res.status(201).json(publicAgent(copy!));
});

/** Everything that must be true before a version can go live, per agent type. */
async function publishProblems(tenantId: string, a: AgentRow, config: AgentConfig): Promise<string[]> {
  const problems: string[] = [];
  const type = a.agentType as AgentType;
  if (type === 'flow') {
    const v = validateFlow(config.flow, { greeting: config.greeting });
    problems.push(...v.errors.map((e) => `Flow: ${e.message}`));
  } else if (type === 'incoming') {
    const inc = config.incoming;
    if (!inc?.routes.length && !config.systemPrompt.trim() && !config.objective.trim()) problems.push('Add at least one route or a system prompt');
    for (const r of inc?.routes ?? []) {
      if (!r.keywords.filter((k) => k.trim()).length) problems.push(`Route "${r.label}" needs at least one keyword`);
      if (r.action === 'transfer' && !r.number.trim() && !inc!.takeMessageWhenUnavailable) problems.push(`Route "${r.label}" needs a transfer number`);
      if (r.action === 'transfer' && r.number.trim() && !/^\+?[0-9]{6,15}$/.test(r.number.replace(/[\s().-]/g, ''))) problems.push(`Route "${r.label}": "${r.number}" is not a valid phone number`);
      if (r.action === 'form' && !r.formId) problems.push(`Route "${r.label}" needs a form`);
    }
  } else {
    if (!config.systemPrompt.trim() && !config.objective.trim()) problems.push('Add a system prompt or objective');
    if (!config.greeting.trim()) problems.push('Add a greeting message');
  }
  if (config.engine === 'elevenlabs_convai' && !config.realtime.elevenlabsAgentId.trim()) problems.push('Enter the ElevenLabs agent id for the Conversational AI engine');
  if (config.telephony.provider === 'sip' && !config.telephony.sipTrunkId) problems.push('Choose a SIP trunk for the SIP telephony route');
  const borrowed = type === 'flow' && config.voiceAgentId ? await loadVoiceProfile(tenantId, config.voiceAgentId, a.id) : null;
  if (borrowed) {
    // The flow speaks with its Voice Agent's (already validated) voice.
  } else if (!config.voice.voiceId) problems.push('Select a voice');
  else {
    const { voices } = await listVoices(tenantId);
    const err = validateVoiceSelection(voices.find((v) => v.voiceId === config.voice.voiceId), config.voice.model, a.language);
    if (err) problems.push(err);
  }
  return problems;
}

/** Publishing freezes an immutable version snapshot that campaigns pin to. */
agentsRouter.post('/agents/:id/publish', requirePermission('agents.manage'), async (req, res) => {
  const a = await loadAgent(tid(req), String(req.params.id));
  const { notes } = parse(publishAgentSchema, req.body ?? {});
  const version = await publishAgent(req, a, notes);
  res.json({ ok: true, version });
});

/** Validate, snapshot and go live (status "published"). Throws 400 with the problem list. */
export async function publishAgent(req: Request, a: AgentRow, notes: string): Promise<number> {
  const config = resolveAgentConfig(a.config);
  const problems = await publishProblems(tid(req), a, config);
  if (problems.length) throw badRequest(`Cannot publish yet: ${problems.join('; ')}`, problems);
  await moderate(a.name, a.description, config);
  const version = await db.transaction(async (tx) => {
    const [last] = await tx.select({ v: sql<number>`coalesce(max(${agentVersions.version}), 0)::int` }).from(agentVersions).where(eq(agentVersions.agentId, a.id));
    const v = (last?.v ?? 0) + 1;
    await tx.insert(agentVersions).values({ agentId: a.id, tenantId: a.tenantId, version: v, snapshot: { name: a.name, language: a.language, timezone: a.timezone, direction: a.direction, agentType: a.agentType, config }, notes, publishedBy: req.auth!.userId });
    await tx.update(agents).set({ status: 'published', publishedVersion: v, hasUnpublishedChanges: false, updatedAt: new Date() }).where(eq(agents.id, a.id));
    return v;
  });
  await audit(req, 'agents.published', { type: 'agent', id: a.id }, { version, agentType: a.agentType });
  return version;
}

agentsRouter.get('/agents/:id/versions', requirePermission('agents.view'), async (req, res) => {
  const a = await loadAgent(tid(req), String(req.params.id));
  const rows = await db
    .select({ id: agentVersions.id, version: agentVersions.version, notes: agentVersions.notes, publishedAt: agentVersions.publishedAt, publishedBy: users.name, snapshot: agentVersions.snapshot })
    .from(agentVersions)
    .leftJoin(users, eq(users.id, agentVersions.publishedBy))
    .where(and(eq(agentVersions.agentId, a.id), eq(agentVersions.tenantId, tid(req))))
    .orderBy(desc(agentVersions.version));
  res.json({
    items: rows.map((r) => {
      const snap = (r.snapshot ?? {}) as Record<string, any>;
      return { ...r, snapshot: { ...snap, agentType: snap.agentType ?? 'prompt', config: sanitizeConfig(resolveAgentConfig(snap.config)) } };
    }),
  });
});

agentsRouter.post('/agents/:id/versions/:version/restore', requirePermission('agents.manage'), async (req, res) => {
  const a = await loadAgent(tid(req), String(req.params.id));
  const [v] = await db.select().from(agentVersions).where(and(eq(agentVersions.agentId, a.id), eq(agentVersions.tenantId, tid(req)), eq(agentVersions.version, Number(req.params.version))));
  if (!v) throw notFound('Version');
  const snap = v.snapshot as Record<string, any>;
  await db
    .update(agents)
    .set({ config: snap.config, agentType: (AGENT_TYPES as readonly string[]).includes(snap.agentType) ? snap.agentType : 'prompt', hasUnpublishedChanges: true, updatedAt: new Date() })
    .where(eq(agents.id, a.id));
  await audit(req, 'agents.version_restored', { type: 'agent', id: a.id }, { version: v.version });
  res.json({ ok: true });
});

/** Text simulation console — uses the exact runtime (prompt, flow engine, safety rules, RAG) as live calls. */
agentsRouter.post('/agents/:id/test', requirePermission('agents.view'), async (req, res) => {
  const a = await loadAgent(tid(req), String(req.params.id));
  const input = parse(testAgentSchema, req.body);
  const [t] = await db.select().from(tenants).where(eq(tenants.id, tid(req)));
  const runtime = await applyVoiceAgent(runtimeOf(a));
  const ctx = { companyName: t?.name ?? (await tenantName(tid(req))), contact: { firstName: 'Alex', lastName: 'Morgan' } };
  if (input.messages.length === 1 && input.messages[0]!.content === '__start__') {
    const c = complianceSettingsSchema.parse(t?.compliance ?? {});
    return res.json(withBrowserCues(await startConversation(runtime, ctx, { ai: c.aiDisclosureEnabled ? c.aiDisclosureMessage : null }), tid(req)));
  }
  const turn = await agentTurn(runtime, ctx, input.messages, { flowState: input.flowState ?? null });
  res.json(withBrowserCues(turn, tid(req)));
});

agentsRouter.post('/agents/:id/test-call', requirePermission('agents.manage'), async (req, res) => {
  const a = await loadAgent(tid(req), String(req.params.id));
  const input = parse(testCallSchema, { ...req.body, agentId: a.id });
  const [t] = await db.select().from(tenants).where(eq(tenants.id, tid(req)));
  const phone = normalizePhone(input.phone, t?.country ?? 'US');
  if (!phone.ok) throw badRequest(phone.reason);
  const callId = await startTestCall(tid(req), a.id, phone.e164, null, resolveAgentConfig(a.config).behavior.maxDurationSec);
  const telephony = await getTelephony(tid(req));
  await audit(req, 'agents.test_call', { type: 'call', id: callId }, { to: phone.e164 });
  res.status(201).json({ callId, simulated: telephony.isSimulated });
});

/** Test console: audio keys → short-lived signed URLs the browser can play. */
function withBrowserCues<T extends { cues?: import('@voxpilot/shared').FlowCue[] }>(turn: T, tenantId: string): T {
  return turn.cues ? { ...turn, cues: resolveCueMedia(turn.cues, tenantId, { absolute: false, ttlSec: 3600 }) } : turn;
}

// ---- Flow execution log
agentsRouter.get('/agents/:id/executions', requirePermission('agents.view'), async (req, res) => {
  const a = await loadAgent(tid(req), String(req.params.id));
  const { page, pageSize, offset } = pagination(req.query as Record<string, unknown>);
  const status = String(req.query.status ?? '');
  const source = String(req.query.source ?? '');
  const where = and(
    eq(flowExecutions.tenantId, tid(req)),
    eq(flowExecutions.agentId, a.id),
    ['running', 'completed', 'transferred', 'failed', 'abandoned'].includes(status) ? eq(flowExecutions.status, status) : undefined,
    source === 'test' ? eq(flowExecutions.isTest, true) : source === 'live' ? eq(flowExecutions.isTest, false) : undefined,
  );
  const [rows, [count]] = await Promise.all([
    db
      .select({
        id: flowExecutions.id,
        status: flowExecutions.status,
        isTest: flowExecutions.isTest,
        callId: flowExecutions.callId,
        agentVersion: flowExecutions.agentVersion,
        currentNodeId: flowExecutions.currentNodeId,
        error: flowExecutions.error,
        startedAt: flowExecutions.startedAt,
        endedAt: flowExecutions.endedAt,
        stepCount: sql<number>`jsonb_array_length(${flowExecutions.steps})::int`,
        variables: flowExecutions.variables,
      })
      .from(flowExecutions)
      .where(where)
      .orderBy(desc(flowExecutions.startedAt))
      .limit(pageSize)
      .offset(offset),
    db.select({ n: sql<number>`count(*)::int` }).from(flowExecutions).where(where),
  ]);
  res.json(paged(rows, count?.n ?? 0, page, pageSize));
});

/**
 * Tenant-wide flow execution log (Flow Builder → Execution Logs).
 * Filters: agentId (flow), status, channel = call | test | widget, from / to (ISO dates, startedAt).
 */
agentsRouter.get('/flow-executions', requirePermission('agents.view'), async (req, res) => {
  const { page, pageSize, offset } = pagination(req.query as Record<string, unknown>);
  const q = req.query as Record<string, string | undefined>;
  const status = String(q.status ?? '');
  const channel = String(q.channel ?? '');
  const agentId = String(q.agentId ?? q.flowId ?? '');
  const date = (v: string | undefined, endOfDay = false) => {
    if (!v) return null;
    const d = new Date(/^\d{4}-\d{2}-\d{2}$/.test(v) ? `${v}T${endOfDay ? '23:59:59.999' : '00:00:00.000'}Z` : v);
    return Number.isNaN(d.getTime()) ? null : d;
  };
  const from = date(q.from);
  const to = date(q.to, true);
  if (agentId && !/^[0-9a-f-]{36}$/i.test(agentId)) throw badRequest('agentId must be a flow id');
  const where = and(
    eq(flowExecutions.tenantId, tid(req)),
    eq(agents.tenantId, tid(req)),
    eq(agents.agentType, 'flow'),
    agentId ? eq(flowExecutions.agentId, agentId) : undefined,
    ['running', 'completed', 'transferred', 'failed', 'abandoned'].includes(status) ? eq(flowExecutions.status, status) : undefined,
    channel === 'test' ? isNull(flowExecutions.callId) : channel === 'widget' ? eq(calls.channel, 'widget') : channel === 'call' ? and(sql`${flowExecutions.callId} is not null`, ne(calls.channel, 'widget')) : undefined,
    from ? sql`${flowExecutions.startedAt} >= ${from.toISOString()}` : undefined,
    to ? sql`${flowExecutions.startedAt} <= ${to.toISOString()}` : undefined,
  );
  const [rows, [count]] = await Promise.all([
    db
      .select({
        id: flowExecutions.id,
        agentId: flowExecutions.agentId,
        flowName: agents.name,
        status: flowExecutions.status,
        isTest: flowExecutions.isTest,
        callId: flowExecutions.callId,
        callChannel: calls.channel,
        agentVersion: flowExecutions.agentVersion,
        currentNodeId: flowExecutions.currentNodeId,
        lastNodeLabel: sql<string | null>`${flowExecutions.steps} -> -1 ->> 'label'`,
        error: flowExecutions.error,
        startedAt: flowExecutions.startedAt,
        endedAt: flowExecutions.endedAt,
        stepCount: sql<number>`jsonb_array_length(${flowExecutions.steps})::int`,
      })
      .from(flowExecutions)
      .innerJoin(agents, eq(agents.id, flowExecutions.agentId))
      .leftJoin(calls, and(eq(calls.id, flowExecutions.callId), eq(calls.tenantId, flowExecutions.tenantId)))
      .where(where)
      .orderBy(desc(flowExecutions.startedAt))
      .limit(pageSize)
      .offset(offset),
    db
      .select({ n: sql<number>`count(*)::int` })
      .from(flowExecutions)
      .innerJoin(agents, eq(agents.id, flowExecutions.agentId))
      .leftJoin(calls, and(eq(calls.id, flowExecutions.callId), eq(calls.tenantId, flowExecutions.tenantId)))
      .where(where),
  ]);
  const items = rows.map(({ callChannel, ...r }) => ({
    ...r,
    channel: !r.callId ? 'test' : callChannel === 'widget' ? 'widget' : 'call',
    durationSec: r.endedAt ? Math.max(0, Math.round((new Date(r.endedAt).getTime() - new Date(r.startedAt).getTime()) / 1000)) : null,
  }));
  res.json(paged(items, count?.n ?? 0, page, pageSize));
});

agentsRouter.get('/flow-executions/:id',requirePermission('agents.view'), async (req, res) => {
  const [row] = await db
    .select({ execution: flowExecutions, agentName: agents.name })
    .from(flowExecutions)
    .innerJoin(agents, eq(agents.id, flowExecutions.agentId))
    .where(and(eq(flowExecutions.id, String(req.params.id)), eq(flowExecutions.tenantId, tid(req))));
  if (!row) throw notFound('Execution');
  res.json({ ...row.execution, agentName: row.agentName });
});

// ---- Voices
agentsRouter.get('/providers/voices', requirePermission('agents.view'), async (req, res) => {
  const { voices, source, error } = await listVoices(tid(req));
  const q = String(req.query.q ?? '').toLowerCase();
  const filter = (v: (typeof voices)[number]) =>
    (!q || `${v.name} ${v.description} ${v.accent} ${v.useCase}`.toLowerCase().includes(q)) &&
    (!req.query.gender || v.gender === req.query.gender) &&
    (!req.query.accent || (v.accent ?? '').toLowerCase() === String(req.query.accent).toLowerCase()) &&
    (!req.query.language || v.languages.includes(String(req.query.language)) || !v.languages.length);
  res.json({ items: voices.filter(filter), source, error, models: ELEVENLABS_MODELS });
});

// ---- Cloned voices (ElevenLabs IVC, tenant-private) — see modules/voice-clones.ts
registerVoiceCloneRoutes(agentsRouter);

/** Voice preview: provider audio when available; otherwise 204 so the browser uses local speech synthesis. */
agentsRouter.post('/providers/voices/preview', requirePermission('agents.view'), async (req, res) => {
  const body = req.body as { voiceId?: string; text?: string; settings?: any };
  if (!body.voiceId) throw badRequest('voiceId is required');
  const text = String(body.text ?? 'Hi there! This is a quick preview of how I sound on your calls.').slice(0, 300);
  const s = { model: 'eleven_turbo_v2_5', stability: 0.5, similarityBoost: 0.75, style: 0.2, speed: 1, ...(body.settings ?? {}) };
  const audio = await synthesize(tid(req), body.voiceId, text, s).catch(() => null);
  if (!audio) return res.status(204).end();
  res.setHeader('content-type', audio.mimeType);
  res.setHeader('cache-control', 'no-store');
  res.send(audio.audio);
});
