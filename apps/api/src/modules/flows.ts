import crypto from 'node:crypto';
import { Router } from 'express';
import multer from 'multer';
import { and, desc, eq, ilike, inArray, ne, or, sql } from 'drizzle-orm';
import {
  FLOW_AUDIO_MAX_BYTES,
  FLOW_AUDIO_MIME_TYPES,
  FLOW_TEMPLATES,
  agentConfigSchema,
  createFlowSchema,
  flowActiveSchema,
  starterFlow,
  validateFlow,
  type AgentConfig,
  type Flow,
} from '@voxpilot/shared';
import { db } from '../db/client';
import { agents, campaigns, phoneNumbers, widgets } from '../db/schema';
import { AppError, badRequest, notFound } from '../lib/errors';
import { requirePermission, requireTenant, tid } from '../middleware/auth';
import { paged, pagination, parse } from '../middleware/http';
import { audit } from '../services/audit';
import { isPluginEnabled } from '../services/plugins';
import { putObject, signedObjectUrl } from '../services/storage';
import { flowAudioPrefix } from '../engine/flow-runtime';
import { insertAgent, publishAgent } from './agents';
import { resolveAgentConfig } from '../engine/agent-runtime';
import { listVoices } from '../providers/voice';

/**
 * Flow Builder. A "flow" is a flow agent (agents.agent_type = 'flow'), so versions, publishing, the
 * runtime, the test console and execution logs are shared with the agent editor.
 *   Active   = status "published" (live version takes calls, chats and campaigns)
 *   Inactive = status "draft" (never published) or "paused" (switched off)
 */
export const flowsRouter = Router();
flowsRouter.use(requireTenant);

const ACTIVE_CAMPAIGN = sql`${campaigns.status} in ('running','scheduled','queued','paused')`;

async function loadFlow(tenantId: string, id: string) {
  const [a] = await db.select().from(agents).where(and(eq(agents.id, id), eq(agents.tenantId, tenantId), eq(agents.agentType, 'flow'), ne(agents.status, 'archived')));
  if (!a) throw notFound('Flow');
  return a;
}

async function pluginGuard() {
  if (!(await isPluginEnabled('flow_builder'))) throw new AppError(403, 'plugin_disabled', 'The Flow Builder is disabled by the platform administrator.');
}

function summarize(a: typeof agents.$inferSelect, voiceAgents: Map<string, string>) {
  const config = resolveAgentConfig(a.config);
  const flow = config.flow ?? { nodes: [], edges: [], variables: [] };
  const v = validateFlow(flow, { greeting: config.greeting });
  return {
    id: a.id,
    name: a.name,
    description: a.description,
    status: a.status,
    active: a.status === 'published' && !!a.publishedVersion,
    publishedVersion: a.publishedVersion,
    hasUnpublishedChanges: a.hasUnpublishedChanges,
    direction: a.direction,
    language: a.language,
    nodeCount: flow.nodes.length,
    connectionCount: flow.edges.length,
    errorCount: v.errors.length,
    warningCount: v.warnings.length,
    voiceAgent: config.voiceAgentId ? { id: config.voiceAgentId, name: voiceAgents.get(config.voiceAgentId) ?? null } : null,
    createdAt: a.createdAt,
    updatedAt: a.updatedAt,
  };
}

/** Flow cards (My Flows tab). ?q= &status=active|inactive &page &pageSize */
flowsRouter.get('/flows', requirePermission('agents.view'), async (req, res) => {
  const { page, pageSize, offset } = pagination(req.query as Record<string, unknown>);
  const q = String(req.query.q ?? '').trim();
  const status = String(req.query.status ?? '');
  const where = and(
    eq(agents.tenantId, tid(req)),
    eq(agents.agentType, 'flow'),
    ne(agents.status, 'archived'),
    q ? or(ilike(agents.name, `%${q}%`), ilike(agents.description, `%${q}%`)) : undefined,
    status === 'active' ? eq(agents.status, 'published') : status === 'inactive' ? ne(agents.status, 'published') : undefined,
  );
  const [rows, [count]] = await Promise.all([
    db.select().from(agents).where(where).orderBy(desc(agents.updatedAt)).limit(pageSize).offset(offset),
    db.select({ n: sql<number>`count(*)::int` }).from(agents).where(where),
  ]);
  const refs = [...new Set(rows.map((r) => (r.config as AgentConfig).voiceAgentId).filter((x): x is string => !!x))];
  const named = refs.length ? await db.select({ id: agents.id, name: agents.name }).from(agents).where(and(eq(agents.tenantId, tid(req)), inArray(agents.id, refs))) : [];
  const map = new Map(named.map((n) => [n.id, n.name]));
  res.json(paged(rows.map((r) => summarize(r, map)), count?.n ?? 0, page, pageSize));
});

/** Agents a flow can borrow its voice from (prompt / incoming, not archived). */
flowsRouter.get('/flows/voice-agents', requirePermission('agents.view'), async (req, res) => {
  const rows = await db
    .select({ id: agents.id, name: agents.name, agentType: agents.agentType, language: agents.language, status: agents.status, config: agents.config })
    .from(agents)
    .where(and(eq(agents.tenantId, tid(req)), ne(agents.agentType, 'flow'), ne(agents.status, 'archived')))
    .orderBy(agents.name);
  res.json({
    items: rows.map(({ config, ...r }) => {
      const c = resolveAgentConfig(config);
      return { ...r, voiceName: c.voice.voiceName || c.voice.voiceId, engine: c.engine };
    }),
  });
});

flowsRouter.get('/flows/templates', requirePermission('agents.view'), (_req, res) => {
  res.json({ items: FLOW_TEMPLATES.map((t) => ({ ...t, nodeCount: t.flow.nodes.length, connectionCount: t.flow.edges.length })) });
});

/** Create Flow: a draft flow agent (blank starter or a template). */
flowsRouter.post('/flows', requirePermission('agents.manage'), async (req, res) => {
  await pluginGuard();
  const input = parse(createFlowSchema, req.body);
  let flow: Flow = starterFlow();
  let direction = input.direction;
  if (input.templateId) {
    const t = FLOW_TEMPLATES.find((x) => x.id === input.templateId);
    if (!t) throw badRequest('Unknown template');
    flow = structuredClone(t.flow);
    direction ??= t.direction;
  }
  const [tenantVoice] = await db.select({ config: agents.config }).from(agents).where(and(eq(agents.tenantId, tid(req)), ne(agents.status, 'archived'))).orderBy(desc(agents.updatedAt)).limit(1);
  const base = agentConfigSchema.parse({});
  // New flows reuse the workspace's most recent agent voice so they can be published right away.
  let voice = tenantVoice ? resolveAgentConfig(tenantVoice.config).voice : base.voice;
  if (!voice.voiceId) {
    const lang = input.language ?? 'en-US';
    const { voices } = await listVoices(tid(req)).catch(() => ({ voices: [] as Awaited<ReturnType<typeof listVoices>>['voices'] }));
    const pick = voices.find((v) => v.languages.includes(lang)) ?? voices.find((v) => !v.languages.length) ?? voices[0];
    if (pick) voice = { ...voice, provider: pick.voiceId.startsWith('demo-') ? 'simulator' : 'elevenlabs', voiceId: pick.voiceId, voiceName: pick.name };
  }
  const a = await insertAgent(
    req,
    {
      name: input.name,
      description: input.description,
      language: input.language ?? 'en-US',
      timezone: input.timezone ?? 'UTC',
      direction: direction ?? 'both',
      agentType: 'flow',
      config: { flow, voice, voiceAgentId: input.voiceAgentId ?? null },
    },
    'flows.created',
  );
  res.status(201).json(summarize(a, new Map()));
});

/** What a flow is wired into (shown before delete / deactivate). */
async function usageOf(tenantId: string, agentId: string) {
  const [camps, numbers, wdg] = await Promise.all([
    db.select({ id: campaigns.id, name: campaigns.name, status: campaigns.status }).from(campaigns).where(and(eq(campaigns.tenantId, tenantId), eq(campaigns.agentId, agentId), ACTIVE_CAMPAIGN)),
    db.select({ id: phoneNumbers.id, number: phoneNumbers.numberE164 }).from(phoneNumbers).where(and(eq(phoneNumbers.tenantId, tenantId), eq(phoneNumbers.inboundAgentId, agentId))),
    db.select({ id: widgets.id, name: widgets.name }).from(widgets).where(and(eq(widgets.tenantId, tenantId), eq(widgets.agentId, agentId))),
  ]);
  return { campaigns: camps, phoneNumbers: numbers, widgets: wdg };
}

flowsRouter.get('/flows/:id/usage', requirePermission('agents.view'), async (req, res) => {
  const a = await loadFlow(tid(req), String(req.params.id));
  res.json(await usageOf(tid(req), a.id));
});

/** Active toggle. Activating publishes when needed (validation errors → 400 with the list). */
flowsRouter.post('/flows/:id/active', requirePermission('agents.manage'), async (req, res) => {
  const a = await loadFlow(tid(req), String(req.params.id));
  const { active, notes } = parse(flowActiveSchema, req.body ?? {});
  if (active) {
    await pluginGuard();
    let version = a.publishedVersion;
    if (!a.publishedVersion || a.hasUnpublishedChanges) version = await publishAgent(req, a, notes || 'Activated from the Flow Builder');
    else await db.update(agents).set({ status: 'published', updatedAt: new Date() }).where(and(eq(agents.id, a.id), eq(agents.tenantId, tid(req))));
    await audit(req, 'flows.activated', { type: 'agent', id: a.id }, { version });
  } else {
    const usage = await usageOf(tid(req), a.id);
    if (usage.campaigns.length) throw new AppError(409, 'flow_in_use', `This flow is used by ${usage.campaigns.length} active campaign(s): ${usage.campaigns.map((c) => c.name).join(', ')}. Pause or finish them first.`, usage);
    if (a.status === 'published') await db.update(agents).set({ status: 'paused', updatedAt: new Date() }).where(and(eq(agents.id, a.id), eq(agents.tenantId, tid(req))));
    await audit(req, 'flows.deactivated', { type: 'agent', id: a.id });
  }
  const [fresh] = await db.select().from(agents).where(eq(agents.id, a.id));
  res.json(summarize(fresh!, new Map()));
});

/** Delete (archive). Blocked while campaigns or phone numbers still use the flow. */
flowsRouter.delete('/flows/:id', requirePermission('agents.manage'), async (req, res) => {
  const a = await loadFlow(tid(req), String(req.params.id));
  const usage = await usageOf(tid(req), a.id);
  const blockers = [
    ...usage.campaigns.map((c) => `campaign "${c.name}" (${c.status})`),
    ...usage.phoneNumbers.map((n) => `phone number ${n.number}`),
  ];
  if (blockers.length) throw new AppError(409, 'flow_in_use', `This flow is still used by ${blockers.join(', ')}. Reassign or stop them first.`, usage);
  await db.update(agents).set({ status: 'archived', updatedAt: new Date() }).where(and(eq(agents.id, a.id), eq(agents.tenantId, tid(req))));
  await audit(req, 'flows.deleted', { type: 'agent', id: a.id }, { widgets: usage.widgets.length });
  res.json({ ok: true, affected: usage });
});

// ---------------------------------------------------------------- Play Audio uploads

const upload = multer({ storage: multer.memoryStorage(), limits: { fileSize: FLOW_AUDIO_MAX_BYTES, files: 1, fields: 5 } });
const AUDIO_EXT: Record<string, string> = { 'audio/mpeg': 'mp3', 'audio/mp3': 'mp3', 'audio/wav': 'wav', 'audio/x-wav': 'wav', 'audio/wave': 'wav' };

/** Accept only real MP3 / WAV bytes (the browser-provided type is not trusted). */
export function sniffAudio(buf: Buffer): 'audio/mpeg' | 'audio/wav' | null {
  if (buf.length >= 12 && buf.subarray(0, 4).toString('ascii') === 'RIFF' && buf.subarray(8, 12).toString('ascii') === 'WAVE') return 'audio/wav';
  if (buf.length >= 3 && buf.subarray(0, 3).toString('ascii') === 'ID3') return 'audio/mpeg';
  if (buf.length >= 2 && buf[0] === 0xff && (buf[1]! & 0xe0) === 0xe0) return 'audio/mpeg';
  return null;
}

flowsRouter.post(
  '/flows/:id/audio',
  requirePermission('agents.manage'),
  (req, res, next) =>
    upload.single('file')(req, res, (err: unknown) => {
      if (err && (err as { code?: string }).code === 'LIMIT_FILE_SIZE') return next(badRequest(`Audio files can be at most ${FLOW_AUDIO_MAX_BYTES / 1024 / 1024} MB`));
      next(err as Error | undefined);
    }),
  async (req, res) => {
    const a = await loadFlow(tid(req), String(req.params.id));
    const file = req.file;
    if (!file) throw badRequest('Attach an MP3 or WAV file as "file"');
    if (!(FLOW_AUDIO_MIME_TYPES as readonly string[]).includes(file.mimetype) && !/\.(mp3|wav)$/i.test(file.originalname)) throw badRequest('Only MP3 and WAV files are supported');
    const mime = sniffAudio(file.buffer);
    if (!mime) throw badRequest('This file is not a valid MP3 or WAV audio file');
    const key = `${flowAudioPrefix(tid(req))}${a.id}/${crypto.randomUUID()}.${AUDIO_EXT[mime]}`;
    const stored = await putObject(key, file.buffer, { contentType: mime });
    const name = file.originalname.replace(/[^\w .()-]+/g, '_').slice(0, 120) || `audio.${AUDIO_EXT[mime]}`;
    await audit(req, 'flows.audio_uploaded', { type: 'agent', id: a.id }, { sizeBytes: stored.sizeBytes, mime });
    res.status(201).json({ key, name, mimeType: mime, sizeBytes: stored.sizeBytes, previewUrl: signedObjectUrl(key, { ttlSec: 3600, mimeType: mime, tenantId: tid(req) }).url });
  },
);

/** Short-lived preview URL for an uploaded file of this flow (builder audio player). */
flowsRouter.get('/flows/:id/audio-url', requirePermission('agents.view'), async (req, res) => {
  const a = await loadFlow(tid(req), String(req.params.id));
  const key = String(req.query.key ?? '');
  if (!key.startsWith(`${flowAudioPrefix(tid(req))}${a.id}/`) || key.includes('..')) throw notFound('Audio file');
  const mime = key.endsWith('.wav') ? 'audio/wav' : 'audio/mpeg';
  res.json({ url: signedObjectUrl(key, { ttlSec: 3600, mimeType: mime, tenantId: tid(req) }).url });
});

