import { Router, type Response } from 'express';
import { and, desc, eq, sql } from 'drizzle-orm';
import { z } from 'zod';
import { GOOGLE_OAUTH_SCOPES, googleConfigSchema } from '@voxpilot/shared';
import { config } from '../config';
import { db } from '../db/client';
import { integrationSyncLogs, tenantMembers, users } from '../db/schema';
import { randomToken } from '../lib/crypto';
import { badRequest, conflict, notFound } from '../lib/errors';
import { logger } from '../lib/logger';
import { requirePermission, requireTenant, tid } from '../middleware/auth';
import { paged, pagination, parse } from '../middleware/http';
import { audit } from '../services/audit';
import { loadMemberAccess } from '../services/permissions';
import * as gs from '../services/google';
import { requirePlugin } from '../services/plugins';
import { buildAuthUrl, exchangeCode, fetchUserEmail, GoogleApiError } from '../providers/google/client';
import { syncNow } from '../engine/google-sync';

export const googleRouter = Router(); // tenant: /integrations/google/*
export const googlePublicRouter = Router(); // public: /oauth/google/callback

const NONCE_COOKIE = config.cookieName('vp_google_oauth');
const COOKIE_PATH = '/api/v1/oauth/google';

googleRouter.use(requireTenant, requirePlugin('google_workspace'));

async function requireConnection(tenantId: string) {
  const conn = await gs.getGoogleConnection(tenantId);
  if (!conn) throw notFound('Google connection');
  return conn;
}

function googleError(err: unknown): never {
  if (err instanceof GoogleApiError) throw badRequest(err.status === 403 ? 'Google denied access. Reconnect Google and grant the requested permissions.' : err.message);
  if (err instanceof gs.GoogleNotReadyError) throw conflict('Google needs to be reconnected before this works.');
  throw err;
}

googleRouter.get('/integrations/google', requirePermission('integrations.view'), async (req, res) => {
  const [oauth, conn] = await Promise.all([gs.getOAuthClient(tid(req)), gs.getGoogleConnection(tid(req))]);
  const [stats] = await db
    .select({
      success: sql<number>`count(*) filter (where ${integrationSyncLogs.status} = 'success')::int`,
      failed: sql<number>`count(*) filter (where ${integrationSyncLogs.status} = 'failed')::int`,
      skipped: sql<number>`count(*) filter (where ${integrationSyncLogs.status} = 'skipped')::int`,
    })
    .from(integrationSyncLogs)
    .where(and(eq(integrationSyncLogs.tenantId, tid(req)), eq(integrationSyncLogs.provider, gs.GOOGLE), sql`${integrationSyncLogs.createdAt} > now() - interval '24 hours'`));
  res.json({
    oauthConfigured: !!oauth,
    redirectUri: gs.googleRedirectUri(),
    scopes: GOOGLE_OAUTH_SCOPES,
    connection: gs.describeConnection(conn),
    stats24h: stats ?? { success: 0, failed: 0, skipped: 0 },
  });
});

googleRouter.post('/integrations/google/connect', requirePermission('integrations.manage'), async (req, res) => {
  const client = await gs.getOAuthClient(tid(req));
  if (!client) throw conflict('Google OAuth is not configured on this platform. Use a sandbox connection or ask your administrator to add Google credentials.');
  if (!req.auth?.userId) throw badRequest('Connecting Google requires a signed-in user.');
  const nonce = randomToken(18);
  const state = gs.signOAuthState({ tenantId: tid(req), userId: req.auth.userId, nonce });
  res.cookie(NONCE_COOKIE, nonce, { httpOnly: true, sameSite: 'lax', secure: config.isProd, path: COOKIE_PATH, maxAge: 10 * 60_000 });
  await audit(req, 'integrations.google_connect_started', { type: 'integration', id: null });
  res.json({ authUrl: buildAuthUrl({ clientId: client.clientId, redirectUri: gs.googleRedirectUri(), scopes: GOOGLE_OAUTH_SCOPES, state }) });
});

googleRouter.post('/integrations/google/sandbox', requirePermission('integrations.manage'), async (req, res) => {
  if (await gs.getOAuthClient(tid(req))) throw conflict('Google OAuth is configured. Connect your Google account instead of a sandbox.');
  const existing = await gs.getGoogleConnection(tid(req));
  if (existing) throw conflict('Google Workspace is already connected.');
  const conn = await gs.createSandboxConnection(tid(req), req.auth!.userId);
  await audit(req, 'integrations.google_sandbox_connected', { type: 'integration', id: conn.id });
  res.status(201).json({ connection: gs.describeConnection(conn) });
});

googleRouter.delete('/integrations/google', requirePermission('integrations.manage'), async (req, res) => {
  const conn = await requireConnection(tid(req));
  const r = await gs.disconnectGoogle(tid(req));
  await audit(req, 'integrations.google_disconnected', { type: 'integration', id: conn.id }, { mode: conn.mode, revoked: r.revoked });
  res.json({ ok: true, revoked: r.revoked });
});

const configPatchSchema = z.object({ calendar: googleConfigSchema.shape.calendar.optional(), sheets: googleConfigSchema.shape.sheets.optional() });

googleRouter.patch('/integrations/google/config', requirePermission('integrations.manage'), async (req, res) => {
  await requireConnection(tid(req));
  const input = parse(configPatchSchema, req.body);
  let row;
  try {
    row = await gs.updateGoogleConfig(tid(req), { ...(req.body?.calendar !== undefined ? { calendar: input.calendar } : {}), ...(req.body?.sheets !== undefined ? { sheets: input.sheets } : {}) });
  } catch (err) {
    throw badRequest((err as Error).message);
  }
  await audit(req, 'integrations.google_config_updated', { type: 'integration', id: row?.id ?? null }, { keys: Object.keys(req.body ?? {}) });
  res.json({ connection: gs.describeConnection(row ?? null) });
});

googleRouter.get('/integrations/google/calendars', requirePermission('integrations.view'), async (req, res) => {
  const conn = await requireConnection(tid(req));
  try {
    res.json({ items: await gs.listGoogleCalendars(conn), sandbox: conn.mode === 'sandbox' });
  } catch (err) {
    googleError(err);
  }
});

googleRouter.get('/integrations/google/spreadsheets', requirePermission('integrations.view'), async (req, res) => {
  const conn = await requireConnection(tid(req));
  const q = String(req.query.q ?? '').slice(0, 100);
  try {
    res.json({ items: await gs.listGoogleSpreadsheets(conn, q), sandbox: conn.mode === 'sandbox' });
  } catch (err) {
    googleError(err);
  }
});

googleRouter.get('/integrations/google/spreadsheets/:spreadsheetId/sheets', requirePermission('integrations.view'), async (req, res) => {
  const conn = await requireConnection(tid(req));
  const id = String(req.params.spreadsheetId);
  if (!/^[A-Za-z0-9_-]{10,200}$/.test(id)) throw badRequest('Invalid spreadsheet id');
  try {
    const meta = await gs.listSheetTabs(conn, id);
    res.json({ spreadsheetId: id, title: meta.title, items: meta.sheets, sandbox: conn.mode === 'sandbox' });
  } catch (err) {
    googleError(err);
  }
});

googleRouter.post('/integrations/google/sync', requirePermission('integrations.manage'), async (req, res) => {
  await requireConnection(tid(req));
  const result = await syncNow(tid(req));
  await audit(req, 'integrations.google_sync_now', { type: 'integration', id: null }, { mode: result.mode });
  res.json(result);
});

googleRouter.get('/integrations/google/logs', requirePermission('integrations.view'), async (req, res) => {
  const { page, pageSize, offset } = pagination(req.query as Record<string, unknown>);
  const status = req.query.status ? String(req.query.status) : null;
  const where = and(eq(integrationSyncLogs.tenantId, tid(req)), eq(integrationSyncLogs.provider, gs.GOOGLE), status ? eq(integrationSyncLogs.status, status) : undefined);
  const [count] = await db.select({ n: sql<number>`count(*)::int` }).from(integrationSyncLogs).where(where);
  const rows = await db.select().from(integrationSyncLogs).where(where).orderBy(desc(integrationSyncLogs.createdAt)).limit(pageSize).offset(offset);
  res.json(paged(rows.map((r) => ({ ...r, mode: (r.payload as Record<string, unknown>)?.mode ?? null })), count?.n ?? 0, page, pageSize));
});

// ---------------------------------------------------------------- OAuth callback (public)

function finish(res: Response, params: Record<string, string>) {
  res.clearCookie(NONCE_COOKIE, { path: COOKIE_PATH });
  const q = new URLSearchParams({ tab: 'google', ...params });
  res.redirect(302, `${config.APP_URL.replace(/\/$/, '')}/app/integrations?${q.toString()}`);
}

googlePublicRouter.get('/oauth/google/callback', async (req, res) => {
  const q = req.query as Record<string, string | undefined>;
  const state = gs.verifyOAuthState(String(q.state ?? ''));
  if (!state) return finish(res, { error: 'invalid_state' });
  const cookieNonce = (req.cookies as Record<string, string> | undefined)?.[NONCE_COOKIE];
  if (!cookieNonce || cookieNonce !== state.nonce) return finish(res, { error: 'session_mismatch' });
  if (!gs.consumeNonce(state.nonce)) return finish(res, { error: 'state_reused' });
  if (q.error) return finish(res, { error: q.error === 'access_denied' ? 'access_denied' : 'google_error' });
  if (!q.code) return finish(res, { error: 'missing_code' });

  // The user who started the flow must still be an active member allowed to manage integrations.
  const [m] = await db
    .select({ role: tenantMembers.role, status: tenantMembers.status, email: users.email, userStatus: users.status })
    .from(tenantMembers)
    .innerJoin(users, eq(users.id, tenantMembers.userId))
    .where(and(eq(tenantMembers.tenantId, state.tenantId), eq(tenantMembers.userId, state.userId)));
  // Effective permissions (custom roles + member overrides), not just the built-in role matrix.
  const access = m ? await loadMemberAccess(state.tenantId, state.userId) : null;
  if (!m || m.status !== 'active' || m.userStatus !== 'active' || !access?.permissions.includes('integrations.manage')) return finish(res, { error: 'forbidden' });

  const client = await gs.getOAuthClient(state.tenantId);
  if (!client) return finish(res, { error: 'not_configured' });
  try {
    const tokens = await exchangeCode({ clientId: client.clientId, clientSecret: client.clientSecret, redirectUri: gs.googleRedirectUri(), code: q.code });
    const email = await fetchUserEmail(tokens.access_token).catch(() => null);
    const conn = await gs.storeOAuthTokens({ tenantId: state.tenantId, userId: state.userId, tokens, email });
    await audit({ userId: state.userId, email: m.email, tenantId: state.tenantId, ip: req.ip ?? null, userAgent: req.get('user-agent') ?? null }, 'integrations.google_connected', { type: 'integration', id: conn?.id ?? null }, { account: email, scopes: conn?.scopes ?? [] });
    await gs.logSync(state.tenantId, 'connection.oauth', 'success', { mode: 'live', message: `Connected Google account ${email ?? ''}`.trim() });
    return finish(res, { connected: '1' });
  } catch (err) {
    logger.warn({ err: (err as Error).message, tenantId: state.tenantId }, 'google oauth exchange failed');
    await gs.logSync(state.tenantId, 'connection.oauth', 'failed', { mode: 'live', message: (err as Error).message.slice(0, 300) });
    return finish(res, { error: 'exchange_failed' });
  }
});
