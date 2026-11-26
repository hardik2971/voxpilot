import dns from 'node:dns';
import net from 'node:net';
import tls from 'node:tls';
import { Router, type Request } from 'express';
import { z } from 'zod';
import { and, eq, isNull, sql } from 'drizzle-orm';
import { SIP_TRUNK_KINDS, sipTrunkSchema } from '@voxpilot/shared';
import { config } from '../config';
import { db } from '../db/client';
import { phoneNumbers, sipTrunks } from '../db/schema';
import { encrypt } from '../lib/crypto';
import { badRequest, notFound } from '../lib/errors';
import { isBlockedIp } from '../lib/ssrf';
import { requirePermission, requirePlatform, requireTenant, tid } from '../middleware/auth';
import { parse } from '../middleware/http';
import { audit } from '../services/audit';
import { requirePlugin } from '../services/plugins';

export const sipRouter = Router(); // tenant: /sip-trunks/*
export const sipAdminRouter = Router(); // admin: /admin/sip-trunks/*

type TrunkRow = typeof sipTrunks.$inferSelect;

const HOST_RX = /^(?=.{3,253}$)(?:[a-zA-Z0-9](?:[a-zA-Z0-9-]{0,61}[a-zA-Z0-9])?\.)+[a-zA-Z0-9-]{2,63}$|^\d{1,3}(?:\.\d{1,3}){3}$|^\[?[0-9a-fA-F:]{2,39}\]?$/;
const OPENAI_SIP_HOST = 'sip.api.openai.com';

const hostField = z
  .string()
  .trim()
  .toLowerCase()
  .refine((h) => HOST_RX.test(h), 'Enter a hostname or IP address without sip: or a port');

const createSchema = sipTrunkSchema.extend({ host: hostField.optional(), status: z.enum(['active', 'disabled']).default('active') });

/** Explicit PATCH schema (no defaults, so omitted fields are never reset). `password: null | ''` clears it. */
const updateSchema = z.object({
  name: z.string().trim().min(2).max(80).optional(),
  kind: z.enum(SIP_TRUNK_KINDS).optional(),
  host: hostField.optional(),
  port: z.number().int().min(1).max(65535).optional(),
  transport: z.enum(['udp', 'tcp', 'tls']).optional(),
  username: z.string().trim().max(120).nullable().optional(),
  password: z.string().max(200).nullable().optional(),
  callerId: z.string().max(32).nullable().optional(),
  settings: z.record(z.string(), z.any()).optional(),
  status: z.enum(['active', 'disabled']).optional(),
});

interface TrunkValues {
  kind: string;
  host?: string;
  port?: number;
  transport?: string;
  callerId?: string | null;
  settings?: Record<string, any>;
}

/** Kind-specific rules. OpenAI SIP trunks point at OpenAI's TLS edge and need the OpenAI project id. */
function normalize<T extends TrunkValues>(v: T, existing?: TrunkRow): T {
  const kind = v.kind ?? existing?.kind;
  if (v.callerId && !/^\+[1-9]\d{6,14}$/.test(v.callerId)) throw badRequest('Caller ID must be an E.164 number, e.g. +14155550123');
  if (v.settings) {
    const s = JSON.stringify(v.settings);
    if (s.length > 4000) throw badRequest('Settings are too large');
  }
  if (kind === 'openai_sip') {
    const projectId = String(v.settings?.projectId ?? existing?.settings?.projectId ?? config.OPENAI_PROJECT_ID ?? '').trim();
    if (!/^proj_[A-Za-z0-9]{6,64}$/.test(projectId)) throw badRequest('OpenAI SIP trunks need your OpenAI project ID (proj_…)');
    return { ...v, host: OPENAI_SIP_HOST, port: 5061, transport: 'tls', settings: { ...(existing?.settings ?? {}), ...(v.settings ?? {}), projectId, sipUri: `sip:${projectId}@${OPENAI_SIP_HOST};transport=tls` } };
  }
  if (!v.host && !existing?.host) throw badRequest('host: Enter the SIP gateway hostname');
  return v;
}

function parseTestResult(raw: string | null) {
  if (!raw) return null;
  try {
    return JSON.parse(raw);
  } catch {
    return { ok: false, message: raw };
  }
}

/** Public shape: the password is never returned, only whether one is stored. */
export function serializeTrunk(t: TrunkRow, extra: Record<string, unknown> = {}) {
  const { encryptedPassword, lastTestResult, ...rest } = t;
  return { ...rest, scope: t.tenantId ? 'tenant' : 'platform', hasPassword: !!encryptedPassword, lastTestResult: parseTestResult(lastTestResult), ...extra };
}

export interface TrunkTestStep {
  step: string;
  ok: boolean;
  detail: string;
  ms: number;
}
export interface TrunkTestResult {
  ok: boolean;
  message: string;
  addresses: string[];
  steps: TrunkTestStep[];
  testedAt: string;
}

function withTimeout<T>(p: Promise<T>, ms: number, label: string): Promise<T> {
  return Promise.race([p, new Promise<T>((_, rej) => setTimeout(() => rej(new Error(`${label} timed out after ${ms / 1000}s`)), ms).unref())]);
}

function connectProbe(transport: 'tcp' | 'tls', address: string, port: number, servername: string): Promise<string> {
  return new Promise((resolve, reject) => {
    const timeout = 5000;
    if (transport === 'tcp') {
      const s = net.connect({ host: address, port, timeout });
      s.once('connect', () => {
        s.destroy();
        resolve(`TCP connection to ${address}:${port} accepted`);
      });
      s.once('timeout', () => {
        s.destroy();
        reject(new Error(`TCP connection to ${address}:${port} timed out`));
      });
      s.once('error', (e) => reject(new Error(`TCP connection failed: ${e.message}`)));
      return;
    }
    // Certificate problems are reported, not fatal: many PBXs use private CAs that Twilio is configured to trust.
    const s = tls.connect({ host: address, port, servername: net.isIP(servername) ? undefined : servername, rejectUnauthorized: false, timeout });
    s.once('secureConnect', () => {
      const cert = s.getPeerCertificate();
      const detail = s.authorized ? 'certificate valid' : `certificate not trusted (${s.authorizationError ?? 'unknown'})`;
      const exp = cert?.valid_to ? `, expires ${cert.valid_to}` : '';
      s.destroy();
      resolve(`TLS handshake with ${address}:${port} succeeded — ${detail}${exp}`);
    });
    s.once('timeout', () => {
      s.destroy();
      reject(new Error(`TLS handshake with ${address}:${port} timed out`));
    });
    s.once('error', (e) => reject(new Error(`TLS handshake failed: ${e.message}`)));
  });
}

/**
 * Reachability test: DNS resolution, then a TCP connect or TLS handshake for tcp/tls transports.
 * UDP has no handshake, so only DNS is checked. Private/reserved addresses are refused (SSRF guard;
 * carriers cannot reach them either).
 */
export async function testSipTrunk(t: Pick<TrunkRow, 'host' | 'port' | 'transport'>): Promise<TrunkTestResult> {
  const steps: TrunkTestStep[] = [];
  const done = (ok: boolean, message: string, addresses: string[] = []): TrunkTestResult => ({ ok, message, addresses, steps, testedAt: new Date().toISOString() });
  const host = t.host.replace(/^\[|\]$/g, '');
  let addresses: string[] = [];
  let start = Date.now();
  try {
    addresses = net.isIP(host) ? [host] : (await withTimeout(dns.promises.lookup(host, { all: true }), 5000, 'DNS lookup')).map((a) => a.address);
    steps.push({ step: 'dns', ok: true, detail: `${host} → ${addresses.join(', ')}`, ms: Date.now() - start });
  } catch (err) {
    steps.push({ step: 'dns', ok: false, detail: (err as Error).message, ms: Date.now() - start });
    return done(false, `Could not resolve ${host}`);
  }
  const blocked = addresses.filter((a) => isBlockedIp(a));
  if (blocked.length) {
    steps.push({ step: 'address', ok: false, detail: `Private or reserved address (${blocked.join(', ')}) — SIP gateways must be publicly reachable`, ms: 0 });
    return done(false, 'Gateway resolves to a private or reserved address', addresses);
  }
  if (t.transport === 'udp') {
    steps.push({ step: 'udp', ok: true, detail: 'UDP has no handshake to probe; only DNS was verified. Place a test call to confirm signalling.', ms: 0 });
    return done(true, `Resolved ${host} (UDP: DNS check only)`, addresses);
  }
  start = Date.now();
  try {
    const detail = await connectProbe(t.transport as 'tcp' | 'tls', addresses[0]!, t.port, host);
    steps.push({ step: t.transport, ok: true, detail, ms: Date.now() - start });
    return done(true, detail, addresses);
  } catch (err) {
    steps.push({ step: t.transport, ok: false, detail: (err as Error).message, ms: Date.now() - start });
    return done(false, (err as Error).message, addresses);
  }
}

// ---------------------------------------------------------------- shared handlers

type Scope = { tenantId: string | null };
const scopeOf = (req: Request, platform: boolean): Scope => ({ tenantId: platform ? null : tid(req) });
const scopeWhere = (s: Scope) => (s.tenantId ? eq(sipTrunks.tenantId, s.tenantId) : isNull(sipTrunks.tenantId));

async function findTrunk(s: Scope, id: string) {
  const [t] = await db.select().from(sipTrunks).where(and(eq(sipTrunks.id, id), scopeWhere(s)));
  if (!t) throw notFound('SIP trunk');
  return t;
}

async function linkedCounts(s: Scope) {
  const rows = await db
    .select({ trunkId: phoneNumbers.sipTrunkId, n: sql<number>`count(*)::int` })
    .from(phoneNumbers)
    .where(s.tenantId ? and(eq(phoneNumbers.tenantId, s.tenantId), sql`${phoneNumbers.sipTrunkId} is not null`) : sql`${phoneNumbers.sipTrunkId} is not null`)
    .groupBy(phoneNumbers.sipTrunkId);
  return new Map(rows.map((r) => [r.trunkId, Number(r.n)]));
}

function mountTrunkRoutes(router: Router, base: string, platform: boolean, guards: { view: any[]; manage: any[] }) {
  router.get(base, ...guards.view, async (req, res) => {
    const s = scopeOf(req, platform);
    const rows = await db.select().from(sipTrunks).where(scopeWhere(s)).orderBy(sipTrunks.createdAt);
    const counts = await linkedCounts(s);
    const items = rows.map((t) => serializeTrunk(t, { linkedNumbers: counts.get(t.id) ?? 0 }));
    // Tenants also see platform-provided trunks they may link (read-only, connection details hidden).
    const shared = platform
      ? []
      : (await db.select().from(sipTrunks).where(and(isNull(sipTrunks.tenantId), eq(sipTrunks.status, 'active')))).filter((t) => t.settings?.shared !== false).map((t) => ({ id: t.id, name: t.name, kind: t.kind, transport: t.transport, status: t.status, scope: 'platform' as const }));
    res.json({ items, platform: shared, openaiProjectId: config.OPENAI_PROJECT_ID || null });
  });

  router.get(`${base}/:id`, ...guards.view, async (req, res) => {
    const s = scopeOf(req, platform);
    const t = await findTrunk(s, String(req.params.id));
    res.json(serializeTrunk(t, { linkedNumbers: (await linkedCounts(s)).get(t.id) ?? 0 }));
  });

  router.post(base, ...guards.manage, async (req, res) => {
    const s = scopeOf(req, platform);
    const input = normalize(parse(createSchema, req.body));
    const [count] = await db.select({ n: sql<number>`count(*)::int` }).from(sipTrunks).where(scopeWhere(s));
    if (Number(count?.n ?? 0) >= 50) throw badRequest('SIP trunk limit reached (50)');
    const [t] = await db
      .insert(sipTrunks)
      .values({
        tenantId: s.tenantId,
        name: input.name,
        kind: input.kind,
        host: input.host!,
        port: input.port,
        transport: input.transport,
        username: input.username || null,
        encryptedPassword: input.password ? encrypt(input.password) : null,
        callerId: input.callerId || null,
        settings: input.settings ?? {},
        status: input.status,
      })
      .returning();
    await audit(req, platform ? 'admin.sip_trunk.created' : 'sip_trunk.created', { type: 'sip_trunk', id: t!.id, tenantId: s.tenantId }, { name: t!.name, kind: t!.kind, host: t!.host });
    res.status(201).json(serializeTrunk(t!, { linkedNumbers: 0 }));
  });

  router.patch(`${base}/:id`, ...guards.manage, async (req, res) => {
    const s = scopeOf(req, platform);
    const existing = await findTrunk(s, String(req.params.id));
    const parsed = parse(updateSchema, req.body);
    const input = normalize({ ...parsed, kind: parsed.kind ?? existing.kind }, existing);
    const { password, ...rest } = input;
    const patch: Partial<typeof sipTrunks.$inferInsert> = { ...rest, updatedAt: new Date() };
    if (password !== undefined) patch.encryptedPassword = password ? encrypt(password) : null;
    if (rest.username === '') patch.username = null;
    if (rest.callerId === '') patch.callerId = null;
    const [t] = await db.update(sipTrunks).set(patch).where(and(eq(sipTrunks.id, existing.id), scopeWhere(s))).returning();
    const fields = Object.keys(req.body ?? {}).filter((k) => k in updateSchema.shape);
    await audit(req, platform ? 'admin.sip_trunk.updated' : 'sip_trunk.updated', { type: 'sip_trunk', id: t!.id, tenantId: s.tenantId }, { fields, passwordChanged: password !== undefined });
    res.json(serializeTrunk(t!));
  });

  router.delete(`${base}/:id`, ...guards.manage, async (req, res) => {
    const s = scopeOf(req, platform);
    const t = await findTrunk(s, String(req.params.id));
    await db.transaction(async (tx) => {
      // Unlink numbers first (a platform trunk may be linked by any tenant's numbers).
      await tx
        .update(phoneNumbers)
        .set({ sipTrunkId: null, updatedAt: new Date() })
        .where(s.tenantId ? and(eq(phoneNumbers.sipTrunkId, t.id), eq(phoneNumbers.tenantId, s.tenantId)) : eq(phoneNumbers.sipTrunkId, t.id));
      await tx.delete(sipTrunks).where(and(eq(sipTrunks.id, t.id), scopeWhere(s)));
    });
    await audit(req, platform ? 'admin.sip_trunk.deleted' : 'sip_trunk.deleted', { type: 'sip_trunk', id: t.id, tenantId: s.tenantId }, { name: t.name });
    res.json({ ok: true });
  });

  router.post(`${base}/:id/test`, ...guards.manage, async (req, res) => {
    const s = scopeOf(req, platform);
    const t = await findTrunk(s, String(req.params.id));
    const result = await testSipTrunk(t);
    const status = t.status === 'disabled' ? 'disabled' : result.ok ? 'active' : 'error';
    const [updated] = await db.update(sipTrunks).set({ lastTestAt: new Date(), lastTestResult: JSON.stringify(result), status, updatedAt: new Date() }).where(eq(sipTrunks.id, t.id)).returning();
    await audit(req, platform ? 'admin.sip_trunk.tested' : 'sip_trunk.tested', { type: 'sip_trunk', id: t.id, tenantId: s.tenantId }, { ok: result.ok });
    res.json({ result, trunk: serializeTrunk(updated!) });
  });
}

mountTrunkRoutes(sipRouter, '/sip-trunks', false, {
  view: [requireTenant, requirePermission('numbers.view')],
  manage: [requireTenant, requirePermission('numbers.manage'), requirePlugin('sip_trunking')],
});

mountTrunkRoutes(sipAdminRouter, '/admin/sip-trunks', true, {
  view: [requirePlatform('super_admin', 'support')],
  manage: [requirePlatform('super_admin'), requirePlugin('sip_trunking')],
});
