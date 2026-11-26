import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import express, { Router, type Express, type NextFunction, type Request, type Response } from 'express';
import rateLimit, { ipKeyGenerator } from 'express-rate-limit';
import { and, desc, eq, ilike, sql } from 'drizzle-orm';
import { z } from 'zod';
import { complianceSettingsSchema, TERMINAL_CALL_STATUSES, widgetAppearanceSchema, widgetSchema } from '@voxpilot/shared';
import { API_DIR, config } from '../config';
import { db } from '../db/client';
import { agents, callEvents, callInsights, calls, contacts, tenants, widgets } from '../db/schema';
import { randomToken } from '../lib/crypto';
import { AppError, badRequest, notFound } from '../lib/errors';
import { logger } from '../lib/logger';
import { normalizePhone } from '../lib/phone';
import { requirePermission, requireTenant, tid } from '../middleware/auth';
import { paged, pagination, parse } from '../middleware/http';
import { llmAvailable } from '../providers/llm';
import { audit } from '../services/audit';
import { reserveForCall } from '../services/credits';
import { assertWithinLimit, getPlanForTenant } from '../services/limits';
import { maskBannedWords } from '../services/moderation';
import { isPluginEnabled, requirePlugin } from '../services/plugins';
import { getSettings } from '../services/settings';
import { hasObject, objectStream, verifyObjectAccess } from '../services/storage';
import { agentTurn, openingLine, type RuntimeContext } from '../engine/agent-runtime';
import { compactScheduling } from '../engine/scheduling-tools';
import { loadRuntimeAgent } from '../engine/agents';
import { estimateReserve } from '../engine/dialer';
import { finalizeWidgetSession, signWidgetSession, verifyWidgetSession, widgetReplyAudio, widgetSettings } from '../engine/widget-engine';
import type { ConversationEntry } from '../engine/insights';

// =====================================================================================
// Shared helpers
// =====================================================================================

/** True when `origin` (scheme://host[:port]) matches an allowlist entry (`example.com`, `*.example.com`, `example.com:8080`). */
export function originAllowed(origin: string | undefined | null, allowed: string[]): boolean {
  if (!origin) return false;
  let u: URL;
  try {
    u = new URL(origin);
  } catch {
    return false;
  }
  if (u.protocol !== 'https:' && u.protocol !== 'http:') return false;
  const host = u.hostname.toLowerCase();
  const port = u.port || (u.protocol === 'https:' ? '443' : '80');
  return allowed.some((raw) => {
    const [h, p] = raw.trim().toLowerCase().split(':') as [string, string | undefined];
    if (!h) return false;
    if (p && p !== port) return false;
    if (h.startsWith('*.')) {
      const base = h.slice(2);
      return !!base && host.endsWith(`.${base}`);
    }
    return host === h;
  });
}

/** The VoxPilot web app itself (in-app "Try it live" preview) is always allowed. */
function isAppOrigin(origin: string | undefined | null) {
  return !!origin && config.corsOrigins.includes(origin);
}

const KEY_RX = /^pk_[A-Za-z0-9_-]{16,64}$/;
const UUID_RX = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const newPublicKey = () => `pk_${randomToken(18)}`;
const ACTIVE_STATUSES = sql`${calls.status} NOT IN (${sql.join(TERMINAL_CALL_STATUSES.map((s) => sql`${s}`), sql`, `)})`;
const MAX_TURNS = 40;
const MAX_WIDGETS_PER_TENANT = 25;

type WidgetRow = typeof widgets.$inferSelect;

function publicError(res: Response, status: number, code: string, message: string) {
  return res.status(status).json({ error: { code, message } });
}

// =====================================================================================
// Public API (mounted before the global CORS policy)
// =====================================================================================

interface WidgetLocals {
  widget: WidgetRow;
  origin: string;
  appOrigin: boolean;
}
const locals = (res: Response) => res.locals as WidgetLocals;

/** Resolves the widget for the request path, enforces its origin allowlist and answers preflight. */
async function widgetCors(req: Request, res: Response, next: NextFunction) {
  try {
    const parts = req.path.split('/').filter(Boolean);
    let widget: WidgetRow | undefined;
    if (parts[0] === 'sessions' && parts[1] && UUID_RX.test(parts[1])) {
      const [call] = await db.select({ widgetId: calls.widgetId }).from(calls).where(and(eq(calls.id, parts[1]), eq(calls.channel, 'widget')));
      if (call?.widgetId) [widget] = await db.select().from(widgets).where(eq(widgets.id, call.widgetId));
    } else if (parts[0] && KEY_RX.test(parts[0])) {
      [widget] = await db.select().from(widgets).where(eq(widgets.publicKey, parts[0]));
    } else {
      return publicError(res, 404, 'not_found', 'Unknown widget endpoint');
    }
    if (!widget) return publicError(res, 404, 'not_found', 'Widget not found');
    const origin = req.get('origin') ?? '';
    const appOrigin = isAppOrigin(origin);
    const allowed = appOrigin || (widget.allowedDomains.length === 0 ? true : originAllowed(origin, widget.allowedDomains));
    if (!allowed) {
      logger.info({ widgetId: widget.id, origin }, 'widget request from a non-allowlisted origin');
      return publicError(res, 403, 'origin_not_allowed', 'This website is not allowed to use this widget.');
    }
    res.setHeader('vary', 'Origin');
    res.setHeader('cross-origin-resource-policy', 'cross-origin');
    if (origin) {
      res.setHeader('access-control-allow-origin', origin);
      res.setHeader('access-control-allow-methods', 'GET, POST, OPTIONS');
      res.setHeader('access-control-allow-headers', 'content-type, authorization');
      res.setHeader('access-control-max-age', '600');
    }
    if (req.method === 'OPTIONS') return res.status(204).end();
    if (!(await isPluginEnabled('website_widget'))) return publicError(res, 403, 'plugin_disabled', 'The website widget is currently unavailable.');
    res.locals.widget = widget;
    res.locals.origin = origin;
    res.locals.appOrigin = appOrigin;
    next();
  } catch (err) {
    next(err);
  }
}

const limiterBase = { standardHeaders: 'draft-7' as const, legacyHeaders: false, message: { error: { code: 'rate_limited', message: 'Too many requests. Please wait a moment.' } } };
const ipKey = (req: Request) => ipKeyGenerator(req.ip ?? '0.0.0.0');
const scopeKey = (req: Request) => req.path.split('/').filter(Boolean).slice(0, 2).join('/');
const generalLimiter = rateLimit({ ...limiterBase, windowMs: 60_000, limit: 120, keyGenerator: (req) => `${ipKey(req)}|${scopeKey(req)}` });
const sessionLimiter = rateLimit({ ...limiterBase, windowMs: 10 * 60_000, limit: 20, keyGenerator: (req) => `${ipKey(req)}|new|${scopeKey(req)}` });
const turnLimiter = rateLimit({ ...limiterBase, windowMs: 60_000, limit: 40, keyGenerator: (req) => `${ipKey(req)}|turn|${scopeKey(req)}` });

const sessionSchema = z.object({
  consent: z.boolean().optional().default(false),
  name: z.string().trim().max(80).optional(),
  email: z.union([z.string().trim().max(160).email(), z.literal('')]).optional(),
  phone: z.string().trim().max(32).optional(),
  pageUrl: z.string().trim().max(500).optional(),
});
const turnSchema = z.object({ text: z.string().trim().min(1, 'Say something first').max(1000) });

async function loadTenantForWidget(w: WidgetRow) {
  const [t] = await db.select().from(tenants).where(eq(tenants.id, w.tenantId));
  return t;
}

function bearer(req: Request): string | null {
  const h = req.get('authorization') ?? '';
  if (h.startsWith('Bearer ')) return h.slice(7).trim();
  const b = req.body as any;
  if (b && typeof b === 'object' && typeof b.token === 'string') return b.token;
  return null;
}

/** Token must be valid, unexpired and scoped to this exact session, widget and origin. */
function requireSession(req: Request, res: Response) {
  const claims = verifyWidgetSession(bearer(req));
  const { widget, origin } = locals(res);
  const id = String(req.params.id);
  if (!claims) throw new AppError(401, 'invalid_session', 'Your session has expired. Please start a new conversation.');
  if (claims.s !== id || claims.w !== widget.id || claims.t !== widget.tenantId) throw new AppError(403, 'session_mismatch', 'This token does not belong to this session.');
  if (claims.o !== origin) throw new AppError(403, 'session_mismatch', 'This session was started on a different website.');
  return claims;
}

function runtimeContext(companyName: string, contact: { firstName?: string | null; lastName?: string | null; company?: string | null } | null): RuntimeContext {
  return { companyName, contact };
}

/** Visitor-facing config (no internal ids beyond what the embed needs). */
async function publicConfig(w: WidgetRow) {
  const [agent] = await db.select({ name: agents.name, language: agents.language, publishedVersion: agents.publishedVersion, status: agents.status }).from(agents).where(eq(agents.id, w.agentId));
  const tenant = await loadTenantForWidget(w);
  const s = widgetSettings(w.settings);
  let available = true;
  let reason: string | undefined;
  if (!w.isActive) [available, reason] = [false, 'This assistant is currently offline.'];
  else if (!agent || !agent.publishedVersion || agent.status === 'archived' || agent.status === 'paused') [available, reason] = [false, 'This assistant is not available right now.'];
  else if (!tenant || ['suspended', 'closed'].includes(tenant.status)) [available, reason] = [false, 'This assistant is not available right now.'];
  return {
    name: w.name,
    agentName: agent?.name.split(/\s+[—-]\s+/)[0] ?? 'Assistant',
    companyName: tenant?.name ?? '',
    language: agent?.language ?? 'en-US',
    appearance: widgetAppearanceSchema.parse(w.appearance ?? {}),
    settings: { requireConsent: s.requireConsent, consentText: s.consentText, collectContact: s.collectContact, allowTextInput: s.allowTextInput, voiceReplies: s.voiceReplies, maxSessionSec: s.maxSessionSec },
    available,
    reason,
  };
}

const pub = Router();
pub.use(generalLimiter);
pub.use(widgetCors);
pub.use(express.json({ limit: '32kb' }));
pub.use(express.text({ type: 'text/plain', limit: '4kb' }));
// sendBeacon posts text/plain JSON (no preflight); parse it.
pub.use((req, _res, next) => {
  if (typeof req.body === 'string' && req.body.trim().startsWith('{')) {
    try {
      req.body = JSON.parse(req.body);
    } catch {
      req.body = {};
    }
  }
  next();
});

pub.get('/:publicKey/config', async (_req, res) => {
  res.setHeader('cache-control', 'no-cache');
  res.json(await publicConfig(locals(res).widget));
});

pub.post('/:publicKey/sessions', sessionLimiter, async (req, res) => {
  const { widget, origin, appOrigin } = locals(res);
  const settings = widgetSettings(widget.settings);
  const input = parse(sessionSchema, req.body ?? {});
  const platform = await getSettings();
  if (platform.maintenance.enabled) throw new AppError(503, 'maintenance', 'This assistant is temporarily unavailable. Please try again later.');
  const cfg = await publicConfig(widget);
  if (!cfg.available) throw new AppError(409, 'unavailable', cfg.reason ?? 'This assistant is not available right now.');
  if (settings.requireConsent && !input.consent) throw new AppError(400, 'consent_required', 'Please accept the consent notice to start the conversation.');
  const phoneInput = input.phone?.trim() || '';
  const emailInput = input.email?.trim().toLowerCase() || '';
  if (settings.collectContact && !(input.name?.trim() && (phoneInput || emailInput))) throw badRequest('Please share your name and an email or phone number so we can follow up.');

  const tenant = (await loadTenantForWidget(widget))!;
  const [agentRow] = await db.select().from(agents).where(and(eq(agents.id, widget.agentId), eq(agents.tenantId, widget.tenantId)));
  if (!agentRow?.publishedVersion || agentRow.status === 'paused') throw new AppError(409, 'unavailable', 'This assistant is not available right now.');
  const runtime = await loadRuntimeAgent(agentRow.id, agentRow.publishedVersion);
  if (!runtime) throw new AppError(409, 'unavailable', 'This assistant is not available right now.');

  // Concurrency follows the workspace plan, same as phone calls.
  const plan = await getPlanForTenant(widget.tenantId);
  const maxConcurrent = Math.max(1, plan?.limits?.concurrentCalls ?? 2);
  const [active] = await db.select({ n: sql<number>`count(*)::int` }).from(calls).where(and(eq(calls.tenantId, widget.tenantId), ACTIVE_STATUSES));
  if ((active?.n ?? 0) >= maxConcurrent) throw new AppError(429, 'lines_busy', 'All of our assistants are busy right now. Please try again in a minute.');

  // Optional visitor details → find or create the CRM contact.
  let phoneE164: string | null = null;
  if (phoneInput) {
    const p = normalizePhone(phoneInput, tenant.country ?? 'US');
    if (!p.ok) throw badRequest(`Phone: ${p.reason}`);
    phoneE164 = p.e164;
  }
  const [firstName = '', ...rest] = (input.name ?? '').trim().split(/\s+/);
  const lastName = rest.join(' ');
  let contact: typeof contacts.$inferSelect | undefined;
  if (phoneE164) [contact] = await db.select().from(contacts).where(and(eq(contacts.tenantId, widget.tenantId), eq(contacts.phoneE164, phoneE164)));
  if (!contact && emailInput) [contact] = await db.select().from(contacts).where(and(eq(contacts.tenantId, widget.tenantId), ilike(contacts.email, emailInput))).limit(1);
  if (!contact && phoneE164) {
    const canCreate = await assertWithinLimit(widget.tenantId, 'contacts').then(
      () => true,
      () => false,
    );
    if (canCreate) {
      [contact] = await db
        .insert(contacts)
        .values({ tenantId: widget.tenantId, firstName: firstName.slice(0, 60), lastName: lastName.slice(0, 60), phoneE164, email: emailInput || null, tags: ['website-widget'], consentStatus: 'unknown', consentSource: 'website_widget', consentEvidence: input.consent ? `Accepted widget notice on ${origin || 'unknown origin'}` : null })
        .onConflictDoNothing()
        .returning();
      if (!contact) [contact] = await db.select().from(contacts).where(and(eq(contacts.tenantId, widget.tenantId), eq(contacts.phoneE164, phoneE164)));
    }
  }

  const compliance = complianceSettingsSchema.parse(tenant.compliance ?? {});
  const ctx = runtimeContext(tenant.name, contact ? { firstName: contact.firstName, lastName: contact.lastName, company: contact.company } : firstName ? { firstName: firstName.slice(0, 60) } : null);
  const opening = await maskBannedWords(openingLine(runtime, ctx, { ai: compliance.aiDisclosureEnabled ? compliance.aiDisclosureMessage : null }));
  const now = new Date();
  const reserve = await estimateReserve(settings.maxSessionSec);
  const visitor = { name: input.name?.trim() || null, email: emailInput || null, phone: phoneE164 };
  const first: ConversationEntry = { speaker: 'agent', text: opening, at: 0, meta: { session: { origin: origin || null, pageUrl: input.pageUrl?.slice(0, 500) || null, visitor, consent: !!input.consent, consentText: settings.requireConsent ? settings.consentText : null } } };
  const callId = await db.transaction(async (tx) => {
    const [row] = await tx
      .insert(calls)
      .values({
        tenantId: widget.tenantId,
        agentId: agentRow.id,
        agentVersion: agentRow.publishedVersion,
        contactId: contact?.id ?? null,
        direction: 'inbound',
        channel: 'widget',
        engine: 'pipeline',
        widgetId: widget.id,
        isTest: appOrigin,
        provider: 'widget',
        fromNumber: phoneE164,
        status: 'in_progress',
        startedAt: now,
        answeredAt: now,
        creditsReserved: reserve,
        recordingEnabled: false,
        recordingConsent: !!input.consent,
        conversation: [first] as any,
        idempotencyKey: `widget:${widget.id}:${crypto.randomUUID()}`,
      })
      .returning({ id: calls.id });
    await reserveForCall(widget.tenantId, row!.id, reserve, tx);
    return row!.id;
  });
  await db.insert(callEvents).values({ callId, tenantId: widget.tenantId, eventType: 'status.in_progress', dedupeKey: `widget:${callId}:started`, payload: { origin: origin || null } }).onConflictDoNothing();

  const audioUrl = settings.voiceReplies ? await widgetReplyAudio(widget.tenantId, runtime, opening) : null;
  const { token, expiresAt } = signWidgetSession({ s: callId, w: widget.id, t: widget.tenantId, o: origin }, settings.maxSessionSec + 300);
  const offline = !(await llmAvailable(widget.tenantId));
  res.status(201).json({
    sessionId: callId,
    token,
    expiresAt,
    maxSessionSec: settings.maxSessionSec,
    reply: { text: opening, audioUrl },
    voice: audioUrl ? 'provider' : 'browser',
    offline,
    preview: appOrigin,
  });
});

pub.post('/sessions/:id/turns', turnLimiter, async (req, res) => {
  requireSession(req, res);
  const { widget } = locals(res);
  const settings = widgetSettings(widget.settings);
  const callId = String(req.params.id);
  const [call] = await db.select().from(calls).where(and(eq(calls.id, callId), eq(calls.tenantId, widget.tenantId)));
  if (!call) throw notFound('Session');
  if (call.status !== 'in_progress') throw new AppError(409, 'session_ended', 'This conversation has ended. Start a new one to keep chatting.');
  const { text } = parse(turnSchema, req.body ?? {});
  const startedMs = (call.answeredAt ?? call.createdAt).getTime();
  const elapsed = (Date.now() - startedMs) / 1000;
  const conv = (call.conversation ?? []) as ConversationEntry[];
  if (elapsed > settings.maxSessionSec || conv.filter((c) => c.speaker === 'caller').length >= MAX_TURNS) {
    await finalizeWidgetSession(callId, 'max_duration');
    return res.json({ ended: true, reason: 'max_duration', action: 'end', reply: { text: 'We have reached the time limit for this conversation. Thanks for chatting with us — a team member can follow up if you need anything else.', audioUrl: null } });
  }
  const runtime = await loadRuntimeAgent(call.agentId!, call.agentVersion);
  if (!runtime) throw new AppError(409, 'unavailable', 'This assistant is not available right now.');
  const [tenant] = await db.select({ name: tenants.name }).from(tenants).where(eq(tenants.id, call.tenantId));
  const [contact] = call.contactId ? await db.select().from(contacts).where(eq(contacts.id, call.contactId)) : [];
  const visitorName = (conv[0]?.meta as any)?.session?.visitor?.name as string | undefined;
  const ctx = runtimeContext(tenant?.name ?? '', contact ? { firstName: contact.firstName, lastName: contact.lastName, company: contact.company } : visitorName ? { firstName: visitorName.split(/\s+/)[0] } : null);
  const history = conv.map((c) => ({ role: c.speaker === 'agent' ? ('assistant' as const) : ('user' as const), content: c.text }));
  history.push({ role: 'user', content: text });
  const turn = await agentTurn(runtime, ctx, history, { callId });
  const reply = await maskBannedWords(turn.reply);
  const callerAt = Number(Math.max(0.1, elapsed).toFixed(1));
  const agentAt = Number(((Date.now() - startedMs) / 1000).toFixed(1));
  const appended = await db.transaction(async (tx) => {
    const [locked] = await tx.select({ conversation: calls.conversation, status: calls.status }).from(calls).where(eq(calls.id, callId)).for('update');
    if (!locked || locked.status !== 'in_progress') return false;
    const next = [
      ...(locked.conversation ?? []),
      { speaker: 'caller', text, at: callerAt },
      {
        speaker: 'agent',
        text: reply,
        at: Math.max(agentAt, callerAt + 0.1),
        ...(turn.action !== 'continue' ? { action: turn.action } : {}),
        meta: { ...(turn.appointmentHint ? { when: turn.appointmentHint } : {}), ...(turn.scheduling ? { scheduling: compactScheduling(turn.scheduling) } : {}), ...(turn.sources.length ? { sources: turn.sources.slice(0, 2) } : {}), model: turn.model },
      },
    ];
    await tx.update(calls).set({ conversation: next as any, updatedAt: new Date() }).where(eq(calls.id, callId));
    return true;
  });
  if (!appended) throw new AppError(409, 'session_ended', 'This conversation has ended. Start a new one to keep chatting.');
  const ending = ['end', 'dnc', 'escalate'].includes(turn.action);
  const audioUrl = settings.voiceReplies ? await widgetReplyAudio(call.tenantId, runtime, reply) : null;
  if (ending) await finalizeWidgetSession(callId, 'agent_ended');
  res.json({
    reply: { text: reply, audioUrl },
    action: turn.action,
    ended: ending,
    ...(turn.action === 'escalate' ? { transferMessage: 'A member of our team will follow up with you personally. If you shared your contact details, expect to hear from us soon.' } : {}),
    offline: turn.offline,
  });
});

pub.post('/sessions/:id/end', async (req, res) => {
  requireSession(req, res);
  const { widget } = locals(res);
  const [call] = await db.select({ id: calls.id, status: calls.status }).from(calls).where(and(eq(calls.id, String(req.params.id)), eq(calls.tenantId, widget.tenantId)));
  if (!call) throw notFound('Session');
  if (call.status === 'in_progress') await finalizeWidgetSession(call.id, 'visitor_ended');
  res.json({ ended: true });
});

// ---- Embed script

const EMBED_PATH = path.join(API_DIR, 'src', 'widget', 'embed.js');
let embedCache: { body: string; etag: string; mtimeMs: number } | null = null;
function loadEmbed() {
  const stat = fs.statSync(EMBED_PATH);
  if (!embedCache || embedCache.mtimeMs !== stat.mtimeMs) {
    const body = fs.readFileSync(EMBED_PATH, 'utf8');
    embedCache = { body, etag: `"${crypto.createHash('sha256').update(body).digest('base64url').slice(0, 27)}"`, mtimeMs: stat.mtimeMs };
  }
  return embedCache;
}

/** Public widget endpoints + the embeddable script. Called by app.ts before the global CORS middleware. */
export function mountWidget(app: Express) {
  app.get('/widget.js', (req, res) => {
    let e: ReturnType<typeof loadEmbed>;
    try {
      e = loadEmbed();
    } catch (err) {
      logger.error({ err }, 'widget embed script missing');
      return res.status(503).type('text/plain').send('// widget unavailable');
    }
    res.setHeader('content-type', 'application/javascript; charset=utf-8');
    res.setHeader('cache-control', 'public, max-age=300, stale-while-revalidate=86400');
    res.setHeader('etag', e.etag);
    res.setHeader('access-control-allow-origin', '*');
    res.setHeader('cross-origin-resource-policy', 'cross-origin');
    res.setHeader('x-content-type-options', 'nosniff');
    if (req.get('if-none-match') === e.etag) return res.status(304).end();
    res.send(e.body);
  });

  // Agent voice audio: token-gated, cacheable by the visitor's browser, embeddable cross-site.
  app.get('/api/v1/widget/audio/:token', async (req, res) => {
    const access = verifyObjectAccess(String(req.params.token));
    if (!access || !/^tenants\/[0-9a-f-]{36}\/tts-cache\/[0-9a-f]{40}\.mp3$/.test(access.key) || !(await hasObject(access.key))) {
      return publicError(res, 404, 'not_found', 'Audio not found or expired');
    }
    res.setHeader('content-type', access.mimeType);
    res.setHeader('cache-control', 'private, max-age=600');
    res.setHeader('cross-origin-resource-policy', 'cross-origin');
    res.setHeader('access-control-allow-origin', '*');
    res.setHeader('x-content-type-options', 'nosniff');
    objectStream(access.key).on('error', () => res.destroy()).pipe(res);
  });

  app.use('/api/v1/widget', pub);
}

// =====================================================================================
// Tenant API: /widgets
// =====================================================================================

export const widgetsRouter = Router(); // tenant: /widgets/*
widgetsRouter.use(requireTenant);
widgetsRouter.use(requirePlugin('website_widget'));

async function loadWidget(tenantId: string, id: string) {
  const [w] = await db.select().from(widgets).where(and(eq(widgets.id, id), eq(widgets.tenantId, tenantId)));
  if (!w) throw notFound('Widget');
  return w;
}

async function assertAgent(tenantId: string, agentId: string) {
  const [a] = await db.select({ id: agents.id, status: agents.status, publishedVersion: agents.publishedVersion }).from(agents).where(and(eq(agents.id, agentId), eq(agents.tenantId, tenantId)));
  if (!a || a.status === 'archived') throw badRequest('Choose an active agent from this workspace');
  if (!a.publishedVersion) throw badRequest('Publish the agent before attaching it to a widget');
}

function present(w: WidgetRow, agent?: { name: string | null; publishedVersion: number | null } | null) {
  return {
    ...w,
    appearance: widgetAppearanceSchema.parse(w.appearance ?? {}),
    settings: widgetSettings(w.settings),
    agentName: agent?.name ?? null,
    agentPublished: !!agent?.publishedVersion,
    warnings: [...(w.allowedDomains.length ? [] : ['any_origin']), ...(agent && !agent.publishedVersion ? ['agent_unpublished'] : [])],
  };
}

widgetsRouter.get('/widgets', requirePermission('agents.view'), async (req, res) => {
  const rows = await db
    .select({ w: widgets, agentName: agents.name, publishedVersion: agents.publishedVersion })
    .from(widgets)
    .leftJoin(agents, eq(agents.id, widgets.agentId))
    .where(eq(widgets.tenantId, tid(req)))
    .orderBy(desc(widgets.createdAt));
  const since = new Date(Date.now() - 30 * 86_400_000);
  const stats = await db
    .select({ widgetId: calls.widgetId, last30: sql<number>`count(*)::int`, qualified: sql<number>`count(*) filter (where ${callInsights.qualified})::int` })
    .from(calls)
    .leftJoin(callInsights, eq(callInsights.callId, calls.id))
    .where(and(eq(calls.tenantId, tid(req)), eq(calls.channel, 'widget'), eq(calls.isTest, false), sql`${calls.createdAt} >= ${since}`))
    .groupBy(calls.widgetId);
  const byId = new Map(stats.map((s) => [s.widgetId, s]));
  res.json({ items: rows.map((r) => ({ ...present(r.w, { name: r.agentName, publishedVersion: r.publishedVersion }), stats: { last30: byId.get(r.w.id)?.last30 ?? 0, qualified30: byId.get(r.w.id)?.qualified ?? 0 } })) });
});

widgetsRouter.get('/widgets/:id', requirePermission('agents.view'), async (req, res) => {
  const w = await loadWidget(tid(req), String(req.params.id));
  const [a] = await db.select({ name: agents.name, publishedVersion: agents.publishedVersion }).from(agents).where(eq(agents.id, w.agentId));
  const [s] = await db
    .select({
      total: sql<number>`count(*)::int`,
      avgDuration: sql<number>`coalesce(avg(${calls.durationSec}), 0)::int`,
      qualified: sql<number>`count(*) filter (where ${callInsights.qualified})::int`,
      active: sql<number>`count(*) filter (where ${calls.status} = 'in_progress')::int`,
    })
    .from(calls)
    .leftJoin(callInsights, eq(callInsights.callId, calls.id))
    .where(and(eq(calls.tenantId, tid(req)), eq(calls.widgetId, w.id), eq(calls.channel, 'widget'), eq(calls.isTest, false)));
  res.json({ ...present(w, a), stats: s ?? { total: 0, avgDuration: 0, qualified: 0, active: 0 } });
});

widgetsRouter.post('/widgets', requirePermission('widgets.manage'), async (req, res) => {
  const input = parse(widgetSchema, req.body);
  await assertAgent(tid(req), input.agentId);
  const [count] = await db.select({ n: sql<number>`count(*)::int` }).from(widgets).where(eq(widgets.tenantId, tid(req)));
  if ((count?.n ?? 0) >= MAX_WIDGETS_PER_TENANT) throw new AppError(403, 'plan_limit', `A workspace can have up to ${MAX_WIDGETS_PER_TENANT} widgets.`);
  const [w] = await db
    .insert(widgets)
    .values({ tenantId: tid(req), agentId: input.agentId, name: input.name, publicKey: newPublicKey(), allowedDomains: [...new Set(input.allowedDomains)], appearance: input.appearance, settings: input.settings, isActive: input.isActive, createdBy: req.auth!.userId })
    .returning();
  await audit(req, 'widgets.created', { type: 'widget', id: w!.id }, { name: w!.name, allowedDomains: w!.allowedDomains });
  res.status(201).json(present(w!));
});

widgetsRouter.patch('/widgets/:id', requirePermission('widgets.manage'), async (req, res) => {
  const cur = await loadWidget(tid(req), String(req.params.id));
  const body = (req.body ?? {}) as Record<string, any>;
  if (typeof body !== 'object' || Array.isArray(body)) throw badRequest('Invalid body');
  const merged = parse(widgetSchema, {
    name: body.name ?? cur.name,
    agentId: body.agentId ?? cur.agentId,
    allowedDomains: body.allowedDomains ?? cur.allowedDomains,
    appearance: { ...(cur.appearance ?? {}), ...(body.appearance && typeof body.appearance === 'object' ? body.appearance : {}) },
    settings: { ...(cur.settings ?? {}), ...(body.settings && typeof body.settings === 'object' ? body.settings : {}) },
    isActive: body.isActive ?? cur.isActive,
  });
  if (merged.agentId !== cur.agentId) await assertAgent(tid(req), merged.agentId);
  const [w] = await db
    .update(widgets)
    .set({ name: merged.name, agentId: merged.agentId, allowedDomains: [...new Set(merged.allowedDomains)], appearance: merged.appearance, settings: merged.settings, isActive: merged.isActive, updatedAt: new Date() })
    .where(and(eq(widgets.id, cur.id), eq(widgets.tenantId, tid(req))))
    .returning();
  await audit(req, 'widgets.updated', { type: 'widget', id: cur.id }, { fields: Object.keys(body) });
  res.json(present(w!));
});

widgetsRouter.delete('/widgets/:id', requirePermission('widgets.manage'), async (req, res) => {
  const w = await loadWidget(tid(req), String(req.params.id));
  await db.delete(widgets).where(and(eq(widgets.id, w.id), eq(widgets.tenantId, tid(req))));
  await audit(req, 'widgets.deleted', { type: 'widget', id: w.id }, { name: w.name });
  res.json({ ok: true });
});

widgetsRouter.post('/widgets/:id/regenerate-key', requirePermission('widgets.manage'), async (req, res) => {
  const w = await loadWidget(tid(req), String(req.params.id));
  const [u] = await db.update(widgets).set({ publicKey: newPublicKey(), updatedAt: new Date() }).where(and(eq(widgets.id, w.id), eq(widgets.tenantId, tid(req)))).returning();
  await audit(req, 'widgets.key_regenerated', { type: 'widget', id: w.id });
  res.json(present(u!));
});

widgetsRouter.get('/widgets/:id/conversations', requirePermission('calls.view'), async (req, res) => {
  const w = await loadWidget(tid(req), String(req.params.id));
  const { page, pageSize, offset } = pagination(req.query);
  const where = and(eq(calls.tenantId, tid(req)), eq(calls.channel, 'widget'), eq(calls.widgetId, w.id));
  const [total] = await db.select({ n: sql<number>`count(*)::int` }).from(calls).where(where);
  const rows = await db
    .select({
      id: calls.id,
      status: calls.status,
      disposition: calls.disposition,
      durationSec: calls.durationSec,
      isTest: calls.isTest,
      createdAt: calls.createdAt,
      contactId: calls.contactId,
      firstName: contacts.firstName,
      lastName: contacts.lastName,
      summary: callInsights.summary,
      sentiment: callInsights.sentiment,
      leadScore: callInsights.leadScore,
      leadTemperature: callInsights.leadTemperature,
      keywords: callInsights.keywords,
      turns: sql<number>`(select count(*) from jsonb_array_elements(${calls.conversation}) e where e->>'speaker' = 'caller')::int`,
    })
    .from(calls)
    .leftJoin(contacts, eq(contacts.id, calls.contactId))
    .leftJoin(callInsights, eq(callInsights.callId, calls.id))
    .where(where)
    .orderBy(desc(calls.createdAt))
    .limit(pageSize)
    .offset(offset);
  const canSee = req.auth!.permissions.has('calls.transcripts');
  res.json(paged(canSee ? rows : rows.map((r) => ({ ...r, summary: null, keywords: [] })), total?.n ?? 0, page, pageSize));
});
