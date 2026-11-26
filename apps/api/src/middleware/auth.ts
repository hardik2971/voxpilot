import type { NextFunction, Request, Response } from 'express';
import jwt from 'jsonwebtoken';
import { and, eq, gt, isNull } from 'drizzle-orm';
import { PERMISSIONS, SCOPE_TO_PERMISSIONS, type ApiScope, type Permission, type TenantRole } from '@voxpilot/shared';
import { config } from '../config';
import { db } from '../db/client';
import { apiKeys, supportGrants, tenants, users } from '../db/schema';
import { sha256 } from '../lib/crypto';
import { AppError, forbidden, unauthorized } from '../lib/errors';
import { ipAllowed, normalizeIp } from '../lib/ip-allowlist';
import { loadMemberAccess } from '../services/permissions';

export interface AuthContext {
  userId: string | null;
  email: string | null;
  name: string | null;
  platformRole: 'super_admin' | 'support' | null;
  tenantId: string | null;
  tenantStatus: string | null;
  /** Built-in role key, or 'custom' for a workspace custom role (see customRoleId). */
  role: TenantRole | 'custom' | null;
  /** Effective permissions (role + grants − revokes), resolved once per request from the database. */
  permissions: Set<Permission>;
  memberId?: string;
  customRoleId?: string | null;
  roleName?: string;
  apiKeyId?: string;
  /** Requests per minute allowed for this API key (per-key limit, default 100). */
  apiKeyRateLimit?: number;
  scopes?: ApiScope[];
  supportGrantId?: string;
  readOnly?: boolean;
}

declare global {
  // eslint-disable-next-line @typescript-eslint/no-namespace
  namespace Express {
    interface Request {
      auth?: AuthContext;
      requestId?: string;
      rawBody?: Buffer;
    }
  }
}

export interface AccessTokenPayload {
  sub: string;
  tid: string | null;
  sid: string;
}

export function signAccessToken(p: AccessTokenPayload) {
  return jwt.sign(p, config.JWT_ACCESS_SECRET, { expiresIn: `${config.ACCESS_TOKEN_TTL_MIN}m`, issuer: 'voxpilot', audience: 'voxpilot-app' });
}

const SUPPORT_PERMISSIONS: Permission[] = PERMISSIONS.filter((p) => p.endsWith('.view') || p === 'calls.transcripts');

async function fromApiKey(raw: string, ip: string | undefined): Promise<AuthContext | null> {
  const [key] = await db.select().from(apiKeys).where(and(eq(apiKeys.keyHash, sha256(raw)), isNull(apiKeys.revokedAt)));
  if (!key || (key.expiresAt && key.expiresAt < new Date())) return null;
  const [tenant] = await db.select().from(tenants).where(eq(tenants.id, key.tenantId));
  if (!tenant) return null;
  // Optional per-key IP allowlist (exact IPv4/IPv6 or CIDR). req.ip honours the app's trust-proxy setting.
  if (!ipAllowed(ip, key.ipAllowlist ?? [])) throw new AppError(403, 'ip_not_allowed', `Requests from ${normalizeIp(ip) || 'this address'} are not allowed for this API key`);
  if (!key.lastUsedAt || Date.now() - key.lastUsedAt.getTime() > 60_000) {
    void db.update(apiKeys).set({ lastUsedAt: new Date() }).where(eq(apiKeys.id, key.id)).catch(() => undefined);
  }
  const scopes = key.scopes as ApiScope[];
  return {
    userId: null,
    email: null,
    name: `API key ${key.name}`,
    platformRole: null,
    tenantId: key.tenantId,
    tenantStatus: tenant.status,
    role: null,
    permissions: new Set(scopes.flatMap((s) => SCOPE_TO_PERMISSIONS[s] ?? [])),
    apiKeyId: key.id,
    apiKeyRateLimit: key.rateLimitPerMin,
    scopes,
  };
}

async function fromJwt(token: string, supportGrantId: string | undefined): Promise<AuthContext | null> {
  let payload: AccessTokenPayload;
  try {
    payload = jwt.verify(token, config.JWT_ACCESS_SECRET, { issuer: 'voxpilot', audience: 'voxpilot-app' }) as AccessTokenPayload;
  } catch {
    return null;
  }
  const [user] = await db.select().from(users).where(eq(users.id, payload.sub));
  if (!user || user.status !== 'active') return null;
  const ctx: AuthContext = {
    userId: user.id,
    email: user.email,
    name: user.name,
    platformRole: (user.platformRole as AuthContext['platformRole']) ?? null,
    tenantId: null,
    tenantStatus: null,
    role: null,
    permissions: new Set(),
  };
  if (supportGrantId && ctx.platformRole) {
    // Time-bound, reason-coded support access (spec §4.2). Read-only and audited.
    const [grant] = await db
      .select()
      .from(supportGrants)
      .where(and(eq(supportGrants.id, supportGrantId), eq(supportGrants.adminUserId, user.id), isNull(supportGrants.revokedAt), gt(supportGrants.expiresAt, new Date())));
    if (grant) {
      const [tenant] = await db.select().from(tenants).where(eq(tenants.id, grant.tenantId));
      ctx.tenantId = grant.tenantId;
      ctx.tenantStatus = tenant?.status ?? null;
      ctx.role = 'readonly';
      ctx.permissions = new Set(SUPPORT_PERMISSIONS);
      ctx.supportGrantId = grant.id;
      ctx.readOnly = true;
      return ctx;
    }
  }
  if (payload.tid) {
    // Effective permissions (custom roles + member overrides) come from the DB on every request, never from token claims.
    const m = await loadMemberAccess(payload.tid, user.id);
    if (m && m.status === 'active') {
      ctx.tenantId = payload.tid;
      ctx.tenantStatus = m.tenantStatus;
      ctx.role = m.role as TenantRole | 'custom';
      ctx.permissions = new Set(m.permissions);
      ctx.memberId = m.memberId;
      ctx.customRoleId = m.customRoleId;
      ctx.roleName = m.roleName;
    }
  }
  return ctx;
}

/**
 * Deny-by-default surface for API keys (paths relative to /api/v1). Scopes are checked by each
 * route's requirePermission guard; this list additionally keeps keys out of user-only areas
 * (members, billing checkout, API-key management, workflows, provider connections, admin, KYC)
 * even when a scope maps to a broad permission such as integrations.manage.
 */
const API_KEY_ROUTES: { methods: string[]; path: RegExp }[] = [
  { methods: ['GET', 'POST', 'PATCH', 'DELETE'], path: /^\/(contacts|suppression|leads|appointments|tasks|campaigns|calls|agents)(\/.*)?$/ },
  { methods: ['GET'], path: /^\/analytics(\/.*)?$/ },
  { methods: ['GET'], path: /^\/providers\/voices$/ },
  { methods: ['GET'], path: /^\/billing\/(summary|ledger)$/ },
  { methods: ['GET', 'POST', 'PATCH', 'DELETE'], path: /^\/(webhook-endpoints|webhook-deliveries)(\/.*)?$/ },
  { methods: ['GET'], path: /^\/forms(\/[^/]+(\/submissions(\/export\.csv)?)?)?$/ },
  { methods: ['GET'], path: /^\/form-submissions\/[^/]+$/ },
  { methods: ['GET', 'POST'], path: /^\/messages(\/[^/]+)?$/ },
  // Unauthenticated/public routes that tolerate an Authorization header.
  { methods: ['GET', 'POST', 'HEAD'], path: /^\/(openapi\.json|health|public\/.*|files\/.*|webhooks\/.*)$/ },
];

export function apiKeyRouteAllowed(method: string, path: string): boolean {
  const m = method === 'HEAD' ? 'GET' : method;
  return API_KEY_ROUTES.some((r) => r.methods.includes(m) && r.path.test(path));
}

/** Populates req.auth from a Bearer access token or API key. Never trusts client-supplied tenant ids. */
export async function authenticate(req: Request, _res: Response, next: NextFunction) {
  const header = req.get('authorization') ?? '';
  const token = header.startsWith('Bearer ') ? header.slice(7).trim() : '';
  if (token) {
    try {
      req.auth = (token.startsWith('vp_live_') ? await fromApiKey(token, req.ip) : await fromJwt(token, req.get('x-support-grant') ?? undefined)) ?? undefined;
    } catch (err) {
      return next(err);
    }
    if (req.auth?.apiKeyId && !apiKeyRouteAllowed(req.method, req.path)) {
      return next(new AppError(403, 'api_key_not_allowed', 'This endpoint is not available to API keys. Sign in to the dashboard instead.'));
    }
  }
  next();
}

export function requireAuth(req: Request, _res: Response, next: NextFunction) {
  if (!req.auth) return next(unauthorized());
  next();
}

const SUSPENDED_ALLOWED = [/^\/api\/v1\/billing/, /^\/api\/v1\/tenants\/current$/, /^\/api\/v1\/notifications/];

/** Requires an active tenant context; blocks writes for read-only support sessions and suspended workspaces. */
export function requireTenant(req: Request, _res: Response, next: NextFunction) {
  const a = req.auth;
  if (!a) return next(unauthorized());
  if (!a.tenantId) return next(forbidden('Select a workspace first'));
  if (a.readOnly && req.method !== 'GET') return next(forbidden('Support sessions are read-only'));
  if (['suspended', 'closed'].includes(a.tenantStatus ?? '') && !SUSPENDED_ALLOWED.some((r) => r.test(req.originalUrl.split('?')[0]!))) {
    return next(forbidden(`This workspace is ${a.tenantStatus}. Contact support or review billing.`));
  }
  next();
}

export function requirePermission(...perms: Permission[]) {
  return (req: Request, _res: Response, next: NextFunction) => {
    const a = req.auth;
    if (!a) return next(unauthorized());
    if (!perms.every((p) => a.permissions.has(p))) return next(forbidden(a.apiKeyId ? 'API key is missing the required scope' : 'Your role does not allow this action'));
    next();
  };
}

export function requirePlatform(...roles: ('super_admin' | 'support')[]) {
  return (req: Request, _res: Response, next: NextFunction) => {
    const a = req.auth;
    if (!a?.userId) return next(unauthorized());
    if (!a.platformRole || (roles.length && !roles.includes(a.platformRole))) return next(forbidden('Platform administrator access required'));
    next();
  };
}

/** Helper to read tenant id after requireTenant. */
export function tid(req: Request): string {
  return req.auth!.tenantId!;
}
