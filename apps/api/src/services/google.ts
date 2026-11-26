/**
 * Google Workspace integration (OAuth 2.0, Calendar two-way sync, Sheets append).
 *
 * CONTRACT: `appendSheetRow(tenantId, opts)` is called by other features (workflow action
 * `append_google_sheet`); keep its signature stable.
 *
 * Modes
 *  - live:    OAuth tokens (AES-GCM encrypted) are used to call Google REST APIs.
 *  - sandbox: offered when no OAuth client is configured. Nothing is sent to Google; every sync
 *             writes an integration_sync_logs row describing what WOULD have been sent.
 */
import crypto from 'node:crypto';
import { and, eq } from 'drizzle-orm';
import { googleConfigSchema, parseSpreadsheetId, type GoogleConfig } from '@voxpilot/shared';
import { config } from '../config';
import { db } from '../db/client';
import { appointments, contacts, integrationConnections, integrationSyncLogs, tenants } from '../db/schema';
import { decryptJson, encryptJson, timingSafeEqualStr } from '../lib/crypto';
import { logger } from '../lib/logger';
import { resolveCredential } from '../providers/credentials';
import * as g from '../providers/google/client';
import { emitEvent } from './events';

export const GOOGLE = 'google';
export type GoogleConnection = typeof integrationConnections.$inferSelect;
type SyncStatus = 'success' | 'failed' | 'skipped';
type Mode = 'live' | 'sandbox';

interface StoredTokens {
  accessToken: string;
  refreshToken?: string | null;
}

// ---------------------------------------------------------------- OAuth client + state

export async function getOAuthClient(tenantId?: string | null): Promise<{ clientId: string; clientSecret: string; source: string } | null> {
  const cred = await resolveCredential(GOOGLE, tenantId ?? null).catch(() => null);
  const s = cred?.secrets ?? {};
  const clientId = s.clientId ?? s.client_id ?? '';
  const clientSecret = s.clientSecret ?? s.client_secret ?? '';
  if (clientId && clientSecret) return { clientId, clientSecret, source: cred!.source };
  if (config.GOOGLE_CLIENT_ID && config.GOOGLE_CLIENT_SECRET) return { clientId: config.GOOGLE_CLIENT_ID, clientSecret: config.GOOGLE_CLIENT_SECRET, source: 'env' };
  return null;
}

export function googleRedirectUri() {
  return process.env.GOOGLE_REDIRECT_URI || `${config.API_URL.replace(/\/$/, '')}/api/v1/oauth/google/callback`;
}

const STATE_TTL_MS = 10 * 60_000;
const stateKey = crypto.createHash('sha256').update(`google-oauth-state:${config.JWT_ACCESS_SECRET}`).digest();
const usedNonces = new Map<string, number>();

/** Signed, short-lived OAuth state bound to tenant + user + a browser nonce (also set as a cookie). */
export function signOAuthState(p: { tenantId: string; userId: string; nonce: string }, now = Date.now()): string {
  const body = Buffer.from(JSON.stringify({ t: p.tenantId, u: p.userId, n: p.nonce, exp: now + STATE_TTL_MS })).toString('base64url');
  const sig = crypto.createHmac('sha256', stateKey).update(body).digest('base64url');
  return `${body}.${sig}`;
}

export function verifyOAuthState(state: string, now = Date.now()): { tenantId: string; userId: string; nonce: string } | null {
  const [body, sig] = String(state ?? '').split('.');
  if (!body || !sig) return null;
  const expected = crypto.createHmac('sha256', stateKey).update(body).digest('base64url');
  if (!timingSafeEqualStr(sig, expected)) return null;
  try {
    const p = JSON.parse(Buffer.from(body, 'base64url').toString('utf8')) as { t: string; u: string; n: string; exp: number };
    if (!p.t || !p.u || !p.n || typeof p.exp !== 'number' || p.exp < now) return null;
    return { tenantId: p.t, userId: p.u, nonce: p.n };
  } catch {
    return null;
  }
}

/** One-time use of a state nonce (replay protection within the state lifetime). */
export function consumeNonce(nonce: string, now = Date.now()): boolean {
  for (const [k, exp] of usedNonces) if (exp < now) usedNonces.delete(k);
  if (usedNonces.has(nonce)) return false;
  usedNonces.set(nonce, now + STATE_TTL_MS);
  return true;
}

// ---------------------------------------------------------------- Connection helpers

export async function getGoogleConnection(tenantId: string): Promise<GoogleConnection | null> {
  const [row] = await db.select().from(integrationConnections).where(and(eq(integrationConnections.tenantId, tenantId), eq(integrationConnections.provider, GOOGLE)));
  return row ?? null;
}

export function googleConfigOf(conn: Pick<GoogleConnection, 'config'> | null): GoogleConfig & { calendarSync?: Record<string, { syncToken?: string | null; lastPullAt?: string }> } {
  const raw = (conn?.config ?? {}) as Record<string, any>;
  const parsed = googleConfigSchema.safeParse({ calendar: raw.calendar, sheets: raw.sheets });
  const base = parsed.success ? parsed.data : googleConfigSchema.parse({});
  return { ...base, calendarSync: raw.calendarSync ?? {} };
}

/** Safe view for the browser: never includes tokens or sync cursors. */
export function describeConnection(conn: GoogleConnection | null) {
  if (!conn) return null;
  const cfg = googleConfigOf(conn);
  return {
    id: conn.id,
    status: conn.status,
    mode: conn.mode as Mode,
    accountEmail: conn.accountLabel || null,
    scopes: conn.scopes,
    config: { calendar: cfg.calendar, sheets: cfg.sheets },
    lastSyncAt: conn.lastSyncAt,
    lastError: conn.lastError,
    connectedAt: conn.createdAt,
  };
}

export async function logSync(tenantId: string, operation: string, status: SyncStatus, opts: { mode: Mode | 'none'; targetRef?: string | null; message: string; payload?: Record<string, unknown> }) {
  try {
    await db.insert(integrationSyncLogs).values({ tenantId, provider: GOOGLE, operation, status, targetRef: opts.targetRef ?? null, message: opts.message.slice(0, 1000), payload: { mode: opts.mode, ...(opts.payload ?? {}) } });
  } catch (err) {
    logger.warn({ err, operation }, 'failed to write google sync log');
  }
}

async function markConnection(conn: GoogleConnection, patch: { lastError?: string | null; status?: string; lastSyncAt?: Date }) {
  await db
    .update(integrationConnections)
    .set({ ...patch, updatedAt: new Date() })
    .where(eq(integrationConnections.id, conn.id))
    .catch(() => undefined);
}

export class GoogleNotReadyError extends Error {}

/** Valid access token for a live connection; refreshes automatically 60s before expiry. */
export async function getAccessToken(conn: GoogleConnection, force = false): Promise<string> {
  if (conn.mode !== 'live' || !conn.encryptedTokens) throw new GoogleNotReadyError('Google connection has no OAuth tokens');
  const tokens = decryptJson<StoredTokens>(conn.encryptedTokens);
  if (!force && tokens.accessToken && conn.tokenExpiresAt && conn.tokenExpiresAt.getTime() - 60_000 > Date.now()) return tokens.accessToken;
  if (!tokens.refreshToken) {
    await markConnection(conn, { status: 'error', lastError: 'Google did not issue a refresh token. Disconnect and connect Google again.' });
    throw new GoogleNotReadyError('No refresh token');
  }
  const client = await getOAuthClient(conn.tenantId);
  if (!client) throw new GoogleNotReadyError('Google OAuth client is not configured');
  try {
    const t = await g.refreshAccessToken({ clientId: client.clientId, clientSecret: client.clientSecret, refreshToken: tokens.refreshToken });
    const next: StoredTokens = { accessToken: t.access_token, refreshToken: t.refresh_token ?? tokens.refreshToken };
    const expiresAt = new Date(Date.now() + (t.expires_in ?? 3600) * 1000);
    const enc = encryptJson(next);
    await db.update(integrationConnections).set({ encryptedTokens: enc, tokenExpiresAt: expiresAt, status: 'connected', lastError: null, updatedAt: new Date() }).where(eq(integrationConnections.id, conn.id));
    conn.encryptedTokens = enc;
    conn.tokenExpiresAt = expiresAt;
    return next.accessToken;
  } catch (err) {
    if (err instanceof g.GoogleApiError && (err.status === 400 || err.status === 401)) {
      await markConnection(conn, { status: 'error', lastError: 'Google access was revoked or expired. Reconnect Google to resume syncing.' });
      throw new GoogleNotReadyError('Refresh token rejected');
    }
    throw err;
  }
}

/** Runs fn with a token; on a 401 refreshes once and retries. */
async function withToken<T>(conn: GoogleConnection, fn: (token: string) => Promise<T>): Promise<T> {
  const token = await getAccessToken(conn);
  try {
    return await fn(token);
  } catch (err) {
    if (err instanceof g.GoogleApiError && err.status === 401) return fn(await getAccessToken(conn, true));
    throw err;
  }
}

const isRetryable = (err: unknown) => !(err instanceof GoogleNotReadyError) && (!(err instanceof g.GoogleApiError) || err.status === 429 || err.status >= 500);
const errText = (err: unknown) => (err instanceof Error ? err.message : String(err)).slice(0, 500);

export async function storeOAuthTokens(p: { tenantId: string; userId: string; tokens: g.GoogleTokens; email: string | null }) {
  const existing = await getGoogleConnection(p.tenantId);
  let refreshToken = p.tokens.refresh_token ?? null;
  if (!refreshToken && existing?.mode === 'live' && existing.encryptedTokens) {
    try {
      refreshToken = decryptJson<StoredTokens>(existing.encryptedTokens).refreshToken ?? null;
    } catch {
      refreshToken = null;
    }
  }
  const values = {
    status: 'connected',
    mode: 'live',
    accountLabel: p.email ?? '',
    encryptedTokens: encryptJson({ accessToken: p.tokens.access_token, refreshToken } satisfies StoredTokens),
    tokenExpiresAt: new Date(Date.now() + (p.tokens.expires_in ?? 3600) * 1000),
    scopes: (p.tokens.scope ?? '').split(/\s+/).filter(Boolean),
    lastError: null,
    updatedAt: new Date(),
  };
  // A sandbox → live switch keeps the calendar and sheet mappings but drops sync cursors.
  const cfg = googleConfigOf(existing);
  const nextConfig = { calendar: cfg.calendar, sheets: cfg.sheets, calendarSync: existing?.mode === 'live' ? cfg.calendarSync : {} };
  if (existing) {
    await db.update(integrationConnections).set({ ...values, config: nextConfig }).where(eq(integrationConnections.id, existing.id));
  } else {
    await db.insert(integrationConnections).values({ tenantId: p.tenantId, provider: GOOGLE, createdBy: p.userId, config: nextConfig, ...values });
  }
  return getGoogleConnection(p.tenantId);
}

export async function createSandboxConnection(tenantId: string, userId: string | null) {
  const existing = await getGoogleConnection(tenantId);
  if (existing) return existing;
  const [row] = await db
    .insert(integrationConnections)
    .values({ tenantId, provider: GOOGLE, status: 'connected', mode: 'sandbox', accountLabel: 'Sandbox (no Google account)', scopes: [], config: googleConfigSchema.parse({}), createdBy: userId })
    .returning();
  await logSync(tenantId, 'connection.sandbox', 'success', { mode: 'sandbox', message: 'Sandbox connection created. Syncs are recorded here but nothing is sent to Google.' });
  return row!;
}

export async function disconnectGoogle(tenantId: string): Promise<{ revoked: boolean }> {
  const conn = await getGoogleConnection(tenantId);
  if (!conn) return { revoked: false };
  let revoked = false;
  if (conn.mode === 'live' && conn.encryptedTokens) {
    try {
      const t = decryptJson<StoredTokens>(conn.encryptedTokens);
      await g.revokeToken(t.refreshToken ?? t.accessToken);
      revoked = true;
    } catch (err) {
      logger.warn({ err: errText(err), tenantId }, 'google token revoke failed (connection removed anyway)');
    }
  }
  await db.delete(integrationConnections).where(eq(integrationConnections.id, conn.id));
  return { revoked };
}

export async function updateGoogleConfig(tenantId: string, patch: Partial<GoogleConfig>) {
  const conn = await getGoogleConnection(tenantId);
  if (!conn) return null;
  const cur = googleConfigOf(conn);
  const next = { calendar: patch.calendar ?? cur.calendar, sheets: patch.sheets ?? cur.sheets };
  for (const k of ['calls', 'appointments'] as const) {
    const t = next.sheets[k];
    if (t) {
      const id = parseSpreadsheetId(t.spreadsheetId);
      if (!id) throw new Error(`Invalid spreadsheet for ${k}`);
      next.sheets[k] = { ...t, spreadsheetId: id };
    }
  }
  const calendarSync = cur.calendar.calendarId === next.calendar.calendarId ? cur.calendarSync : {};
  const [row] = await db
    .update(integrationConnections)
    .set({ config: { ...next, calendarSync }, updatedAt: new Date() })
    .where(eq(integrationConnections.id, conn.id))
    .returning();
  return row!;
}

// ---------------------------------------------------------------- Pickers

export async function listGoogleCalendars(conn: GoogleConnection) {
  if (conn.mode === 'sandbox') return [{ id: 'primary', summary: 'Primary calendar (sandbox)', primary: true, accessRole: 'owner' }];
  return withToken(conn, (t) => g.listCalendars(t));
}

export async function listGoogleSpreadsheets(conn: GoogleConnection, search: string) {
  if (conn.mode === 'sandbox') return [];
  return withToken(conn, (t) => g.listSpreadsheets(t, search));
}

export async function listSheetTabs(conn: GoogleConnection, spreadsheetId: string) {
  if (conn.mode === 'sandbox') return { title: '', sheets: [{ sheetId: 0, title: 'Sheet1' }] };
  return withToken(conn, (t) => g.getSpreadsheetMeta(t, spreadsheetId));
}

// ---------------------------------------------------------------- Sheets

/** Spreadsheet-safe cell: text starting with = + - @ (or tab/CR) is prefixed with ' so it is never evaluated. */
export function sanitizeCell(v: unknown): string | number | boolean {
  if (v === null || v === undefined) return '';
  if (typeof v === 'number') return Number.isFinite(v) ? v : '';
  if (typeof v === 'boolean') return v;
  let s = v instanceof Date ? v.toISOString() : typeof v === 'object' ? JSON.stringify(v) : String(v);
  if (s.length > 5000) s = s.slice(0, 5000);
  return /^[=+\-@\t\r]/.test(s) ? `'${s}` : s;
}

const headerChecked = new Set<string>();
/** Test helper: forget which sheets already have a header row. */
export function resetSheetHeaderCache() {
  headerChecked.clear();
}

export interface AppendResult {
  ok: boolean;
  mode: 'live' | 'sandbox' | 'skipped';
  message: string;
  retryable?: boolean;
}

export async function appendSheetRowDetailed(
  tenantId: string,
  opts: { spreadsheetId: string; sheetName: string; header?: string[]; values: (string | number | boolean | null)[]; operation?: string; targetRef?: string | null },
): Promise<AppendResult> {
  const operation = opts.operation ?? 'sheets.append';
  const conn = await getGoogleConnection(tenantId);
  const sheetName = (opts.sheetName || 'Sheet1').trim().slice(0, 100);
  const spreadsheetId = parseSpreadsheetId(opts.spreadsheetId);
  const values = opts.values.map(sanitizeCell);
  const header = opts.header?.map(sanitizeCell);
  const target = `${spreadsheetId ?? opts.spreadsheetId}#${sheetName}`;
  if (!conn || conn.status === 'disconnected') {
    const message = 'Google Workspace is not connected; row not appended.';
    await logSync(tenantId, operation, 'skipped', { mode: 'none', targetRef: target, message, payload: { ref: opts.targetRef ?? null } });
    return { ok: false, mode: 'skipped', message };
  }
  if (!spreadsheetId) {
    const message = 'Invalid spreadsheet id or URL.';
    await logSync(tenantId, operation, 'failed', { mode: conn.mode as Mode, targetRef: target, message });
    return { ok: false, mode: conn.mode === 'sandbox' ? 'sandbox' : 'live', message };
  }
  if (conn.mode === 'sandbox') {
    const message = `Sandbox: would append 1 row to "${sheetName}". Nothing was sent to Google.`;
    await logSync(tenantId, operation, 'success', { mode: 'sandbox', targetRef: target, message, payload: { spreadsheetId, sheetName, header: header ?? null, values, ref: opts.targetRef ?? null } });
    return { ok: true, mode: 'sandbox', message };
  }
  try {
    const res = await withToken(conn, async (token) => {
      const key = `${conn.id}:${spreadsheetId}:${sheetName}`;
      if (header?.length && !headerChecked.has(key)) {
        let first: unknown[] = [];
        try {
          first = await g.getFirstRow(token, spreadsheetId, sheetName);
        } catch (err) {
          // Missing tab → create it, then write the header.
          if (err instanceof g.GoogleApiError && err.status === 400) await g.addSheetTab(token, spreadsheetId, sheetName);
          else throw err;
        }
        if (!first.length) await g.appendRows(token, spreadsheetId, sheetName, [header]);
        headerChecked.add(key);
      }
      return g.appendRows(token, spreadsheetId, sheetName, [values]);
    });
    const message = `Appended 1 row to "${sheetName}"${res.updates?.updatedRange ? ` (${res.updates.updatedRange})` : ''}.`;
    await logSync(tenantId, operation, 'success', { mode: 'live', targetRef: target, message, payload: { spreadsheetId, sheetName, ref: opts.targetRef ?? null } });
    await markConnection(conn, { lastSyncAt: new Date(), lastError: null });
    return { ok: true, mode: 'live', message };
  } catch (err) {
    const message = errText(err);
    await logSync(tenantId, operation, 'failed', { mode: 'live', targetRef: target, message, payload: { spreadsheetId, sheetName, ref: opts.targetRef ?? null } });
    await markConnection(conn, { lastError: `Sheets: ${message}` });
    return { ok: false, mode: 'live', message, retryable: isRetryable(err) };
  }
}

/** CONTRACT — appends one row (and a header row first when the sheet is empty). */
export async function appendSheetRow(
  tenantId: string,
  opts: { spreadsheetId: string; sheetName: string; header?: string[]; values: (string | number | boolean | null)[]; operation?: string },
): Promise<{ ok: boolean; mode: 'live' | 'sandbox' | 'skipped'; message: string }> {
  const r = await appendSheetRowDetailed(tenantId, opts);
  return { ok: r.ok, mode: r.mode, message: r.message };
}

// ---------------------------------------------------------------- Calendar push

export const CALENDAR_EVENT_SOURCE = 'google_calendar';

function eventBody(a: typeof appointments.$inferSelect, c: typeof contacts.$inferSelect | undefined, timeZone: string): Partial<g.GoogleCalendarEvent> {
  const app = config.APP_URL.replace(/\/$/, '');
  const name = c ? `${c.firstName} ${c.lastName}`.trim() || c.phoneE164 : 'Contact';
  const lines = [
    `Contact: ${name}`,
    c ? `Phone: ${c.phoneE164}` : null,
    c?.email ? `Email: ${c.email}` : null,
    c?.company ? `Company: ${c.company}` : null,
    a.notes ? `\nNotes: ${a.notes}` : null,
    a.callId ? `\nCall: ${app}/app/calls/${a.callId}` : null,
    c ? `Contact record: ${app}/app/contacts/${c.id}` : null,
    '\nBooked with VoxPilot.',
  ].filter(Boolean);
  const end = new Date(a.startsAt.getTime() + a.durationMin * 60_000);
  return {
    summary: a.title,
    description: lines.join('\n').slice(0, 8000),
    start: { dateTime: a.startsAt.toISOString(), timeZone },
    end: { dateTime: end.toISOString(), timeZone },
    extendedProperties: { private: { voxpilotAppointmentId: a.id } },
  };
}

/**
 * Pushes an appointment to Google Calendar (create, update or delete).
 * Throws only for retryable failures so the hook job retries.
 */
export async function syncAppointmentToCalendar(tenantId: string, appointmentId: string, opts: { cancelled?: boolean } = {}): Promise<{ status: SyncStatus | 'none'; operation?: string; message?: string }> {
  const conn = await getGoogleConnection(tenantId);
  if (!conn || conn.status === 'disconnected') return { status: 'none' };
  const cfg = googleConfigOf(conn);
  if (!cfg.calendar.enabled) return { status: 'none' };
  const [row] = await db.select({ a: appointments, c: contacts }).from(appointments).leftJoin(contacts, eq(contacts.id, appointments.contactId)).where(and(eq(appointments.id, appointmentId), eq(appointments.tenantId, tenantId)));
  if (!row) return { status: 'none' };
  const { a } = row;
  const c = row.c ?? undefined;
  const cancel = opts.cancelled || a.status === 'cancelled';
  const operation = cancel ? 'calendar.delete' : a.googleEventId && a.googleCalendarId === cfg.calendar.calendarId ? 'calendar.update' : 'calendar.create';
  const calendarId = cancel ? (a.googleCalendarId ?? cfg.calendar.calendarId) : cfg.calendar.calendarId;
  // Echo guard: a pull stamps updatedAt === externalUpdatedAt, i.e. the latest change came from Google itself (clock-skew safe).
  if (!cancel && a.googleEventId && a.externalUpdatedAt && a.updatedAt.getTime() === a.externalUpdatedAt.getTime() && a.googleCalendarId === calendarId) return { status: 'none' };
  if (cancel && !a.googleEventId && conn.mode === 'live') return { status: 'none' };

  if (conn.mode === 'sandbox') {
    const verb = operation === 'calendar.create' ? 'create' : operation === 'calendar.update' ? 'update' : 'delete';
    const message = `Sandbox: would ${verb} Google Calendar event "${a.title}" (${a.startsAt.toISOString()}). Nothing was sent to Google.`;
    await logSync(tenantId, operation, 'success', { mode: 'sandbox', targetRef: a.id, message, payload: { appointmentId: a.id, calendarId, startsAt: a.startsAt.toISOString(), durationMin: a.durationMin } });
    return { status: 'success', operation, message };
  }

  const [tenant] = await db.select({ timezone: tenants.timezone }).from(tenants).where(eq(tenants.id, tenantId));
  try {
    const message = await withToken(conn, async (token) => {
      if (cancel) {
        try {
          await g.deleteEvent(token, calendarId, a.googleEventId!);
        } catch (err) {
          if (!(err instanceof g.GoogleApiError && (err.status === 404 || err.status === 410))) throw err;
        }
        await db.update(appointments).set({ googleEventId: null, externalUpdatedAt: new Date() }).where(eq(appointments.id, a.id));
        return `Deleted Google Calendar event for "${a.title}".`;
      }
      const body = eventBody(a, c, tenant?.timezone ?? 'UTC');
      let ev: g.GoogleCalendarEvent | null = null;
      if (operation === 'calendar.update') {
        try {
          ev = await g.patchEvent(token, calendarId, a.googleEventId!, body);
        } catch (err) {
          if (!(err instanceof g.GoogleApiError && [403, 404, 410].includes(err.status))) throw err;
        }
      } else if (a.googleEventId && a.googleCalendarId && a.googleCalendarId !== calendarId) {
        // Calendar changed: remove the old copy (best effort) before creating it in the new calendar.
        await g.deleteEvent(token, a.googleCalendarId, a.googleEventId).catch(() => undefined);
      }
      ev ??= await g.insertEvent(token, calendarId, body);
      await db
        .update(appointments)
        .set({ googleEventId: ev.id, googleCalendarId: calendarId, externalUpdatedAt: ev.updated ? new Date(ev.updated) : new Date() })
        .where(eq(appointments.id, a.id));
      return `${operation === 'calendar.update' ? 'Updated' : 'Created'} Google Calendar event for "${a.title}".`;
    });
    await logSync(tenantId, operation, 'success', { mode: 'live', targetRef: a.id, message, payload: { appointmentId: a.id, calendarId } });
    await markConnection(conn, { lastSyncAt: new Date(), lastError: null });
    return { status: 'success', operation, message };
  } catch (err) {
    const message = errText(err);
    await logSync(tenantId, operation, 'failed', { mode: 'live', targetRef: a.id, message, payload: { appointmentId: a.id, calendarId } });
    await markConnection(conn, { lastError: `Calendar: ${message}` });
    if (isRetryable(err)) throw err;
    return { status: 'failed', operation, message };
  }
}

// ---------------------------------------------------------------- Calendar pull (Google → VoxPilot)

async function applyRemoteEvent(tenantId: string, ev: g.GoogleCalendarEvent, calendarId: string): Promise<'cancelled' | 'updated' | null> {
  const [a] = await db
    .select()
    .from(appointments)
    .where(and(eq(appointments.tenantId, tenantId), eq(appointments.googleEventId, ev.id), eq(appointments.googleCalendarId, calendarId)));
  if (!a) return null;
  const remoteUpdated = ev.updated ? new Date(ev.updated) : new Date();
  if (a.externalUpdatedAt && remoteUpdated.getTime() <= a.externalUpdatedAt.getTime()) return null; // already seen (incl. our own pushes)
  if (a.updatedAt.getTime() > remoteUpdated.getTime()) return null; // newer local edit wins; it is pushed by the hook
  const stamp = { externalUpdatedAt: remoteUpdated, updatedAt: remoteUpdated };
  const contactInfo = async () => {
    const [c] = await db.select().from(contacts).where(eq(contacts.id, a.contactId));
    return c ? { id: c.id, firstName: c.firstName, lastName: c.lastName, phone: c.phoneE164, email: c.email } : null;
  };
  if (ev.status === 'cancelled') {
    if (a.status === 'cancelled') {
      await db.update(appointments).set(stamp).where(eq(appointments.id, a.id));
      return null;
    }
    const [u] = await db.update(appointments).set({ status: 'cancelled', ...stamp }).where(eq(appointments.id, a.id)).returning();
    await emitEvent(tenantId, 'appointment.cancelled', { appointmentId: a.id, contactId: a.contactId, source: CALENDAR_EVENT_SOURCE, appointment: apptPayload(u!), contact: await contactInfo() });
    return 'cancelled';
  }
  const startIso = ev.start?.dateTime;
  if (!startIso) {
    await db.update(appointments).set(stamp).where(eq(appointments.id, a.id));
    return null; // all-day events are not mapped onto timed appointments
  }
  const start = new Date(startIso);
  const end = ev.end?.dateTime ? new Date(ev.end.dateTime) : new Date(start.getTime() + a.durationMin * 60_000);
  const duration = Math.min(1440, Math.max(5, Math.round((end.getTime() - start.getTime()) / 60_000)));
  if (Number.isNaN(start.getTime())) return null;
  const changed = Math.abs(start.getTime() - a.startsAt.getTime()) >= 60_000 || duration !== a.durationMin;
  if (!changed) {
    await db.update(appointments).set(stamp).where(eq(appointments.id, a.id));
    return null;
  }
  const [u] = await db.update(appointments).set({ startsAt: start, durationMin: duration, ...stamp }).where(eq(appointments.id, a.id)).returning();
  await emitEvent(tenantId, 'appointment.updated', {
    appointmentId: a.id,
    contactId: a.contactId,
    source: CALENDAR_EVENT_SOURCE,
    changes: { startsAt: { from: a.startsAt.toISOString(), to: start.toISOString() }, durationMin: { from: a.durationMin, to: duration } },
    appointment: apptPayload(u!),
    contact: await contactInfo(),
  });
  return 'updated';
}

export function apptPayload(a: typeof appointments.$inferSelect) {
  return { id: a.id, title: a.title, startsAt: a.startsAt.toISOString(), durationMin: a.durationMin, status: a.status, notes: a.notes, callId: a.callId, campaignId: a.campaignId, contactId: a.contactId };
}

/** Incremental pull with events.list syncToken; full resync on 410 Gone. */
export async function pullCalendarChanges(tenantId: string, opts: { manual?: boolean } = {}): Promise<{ mode: Mode | 'none'; scanned: number; updated: number; cancelled: number; message: string }> {
  const conn = await getGoogleConnection(tenantId);
  if (!conn || conn.status === 'disconnected') return { mode: 'none', scanned: 0, updated: 0, cancelled: 0, message: 'Google is not connected.' };
  const cfg = googleConfigOf(conn);
  if (!cfg.calendar.enabled || !cfg.calendar.twoWay) return { mode: conn.mode as Mode, scanned: 0, updated: 0, cancelled: 0, message: 'Two-way calendar sync is turned off.' };
  if (conn.mode === 'sandbox') {
    const message = 'Sandbox: calendar pull simulated. No request was sent to Google and no appointments changed.';
    if (opts.manual) await logSync(tenantId, 'calendar.pull', 'skipped', { mode: 'sandbox', message });
    return { mode: 'sandbox', scanned: 0, updated: 0, cancelled: 0, message };
  }
  const calendarId = cfg.calendar.calendarId;
  let syncToken = cfg.calendarSync?.[calendarId]?.syncToken ?? null;
  let scanned = 0;
  let updated = 0;
  let cancelled = 0;
  let fullResync = false;
  try {
    const nextSyncToken = await withToken(conn, async (token) => {
      for (let attempt = 0; attempt < 2; attempt++) {
        let pageToken: string | null = null;
        let next: string | undefined;
        try {
          for (let page = 0; page < 40; page++) {
            const res = await g.listEvents(token, calendarId, { syncToken, pageToken });
            for (const ev of res.items ?? []) {
              scanned++;
              const r = await applyRemoteEvent(tenantId, ev, calendarId);
              if (r === 'updated') updated++;
              if (r === 'cancelled') cancelled++;
            }
            if (res.nextPageToken) pageToken = res.nextPageToken;
            else {
              next = res.nextSyncToken;
              break;
            }
          }
          return next ?? null;
        } catch (err) {
          if (err instanceof g.GoogleApiError && err.status === 410 && attempt === 0) {
            syncToken = null; // sync token expired → full resync
            fullResync = true;
            continue;
          }
          throw err;
        }
      }
      return null;
    });
    const fresh = await getGoogleConnection(tenantId);
    if (fresh) {
      const raw = (fresh.config ?? {}) as Record<string, any>;
      await db
        .update(integrationConnections)
        .set({ config: { ...raw, calendarSync: { ...(raw.calendarSync ?? {}), [calendarId]: { syncToken: nextSyncToken, lastPullAt: new Date().toISOString() } } }, lastSyncAt: new Date(), lastError: null, updatedAt: new Date() })
        .where(eq(integrationConnections.id, fresh.id));
    }
    const message = `Checked ${scanned} calendar change${scanned === 1 ? '' : 's'}${fullResync ? ' (full resync)' : ''}: ${updated} rescheduled, ${cancelled} cancelled.`;
    if (opts.manual || updated || cancelled || fullResync) await logSync(tenantId, 'calendar.pull', 'success', { mode: 'live', targetRef: calendarId, message, payload: { scanned, updated, cancelled, fullResync } });
    return { mode: 'live', scanned, updated, cancelled, message };
  } catch (err) {
    const message = errText(err);
    await logSync(tenantId, 'calendar.pull', 'failed', { mode: 'live', targetRef: calendarId, message });
    await markConnection(conn, { lastError: `Calendar pull: ${message}` });
    return { mode: 'live', scanned, updated, cancelled, message };
  }
}

// ---------------------------------------------------------------- Calendar availability (FreeBusy)

export interface CalendarBusy {
  mode: Mode | 'none';
  busy: { start: Date; end: Date }[];
  error?: string;
}
const busyCache = new Map<string, { at: number; value: CalendarBusy }>();
const BUSY_TTL_MS = 60_000;
/** Test helper. */
export function resetCalendarBusyCache() {
  busyCache.clear();
}

/**
 * Busy intervals on the tenant's synced Google Calendar (used by the scheduling service).
 *  - live: FreeBusy API (cached 60 s per tenant + window); failures are reported but never block booking.
 *  - sandbox: nothing is fetched from Google; busy blocks can be modelled with `config.sandboxBusy`
 *    ([{start, end}] ISO strings) for demos and tests.
 */
export async function calendarBusy(tenantId: string, from: Date, to: Date): Promise<CalendarBusy> {
  const conn = await getGoogleConnection(tenantId);
  if (!conn || conn.status === 'disconnected') return { mode: 'none', busy: [] };
  const cfg = googleConfigOf(conn);
  if (!cfg.calendar.enabled) return { mode: 'none', busy: [] };
  if (conn.mode === 'sandbox') {
    const raw = ((conn.config ?? {}) as Record<string, any>).sandboxBusy;
    const busy = (Array.isArray(raw) ? raw : [])
      .map((b: any) => ({ start: new Date(String(b?.start)), end: new Date(String(b?.end)) }))
      .filter((b) => !Number.isNaN(b.start.getTime()) && !Number.isNaN(b.end.getTime()) && b.end > from && b.start < to);
    return { mode: 'sandbox', busy };
  }
  const key = `${tenantId}:${cfg.calendar.calendarId}:${Math.floor(from.getTime() / 60_000)}:${Math.ceil(to.getTime() / 60_000)}`;
  const hit = busyCache.get(key);
  if (hit && Date.now() - hit.at < BUSY_TTL_MS) return hit.value;
  try {
    const rows = await withToken(conn, (t) => g.freeBusy(t, cfg.calendar.calendarId, from, to));
    const value: CalendarBusy = { mode: 'live', busy: rows.map((r) => ({ start: new Date(r.start), end: new Date(r.end) })).filter((b) => !Number.isNaN(b.start.getTime())) };
    if (busyCache.size > 500) busyCache.clear();
    busyCache.set(key, { at: Date.now(), value });
    return value;
  } catch (err) {
    logger.warn({ tenantId, err: errText(err) }, 'google freebusy failed — booking without calendar busy times');
    return { mode: 'live', busy: [], error: errText(err) };
  }
}

/** Live connections with two-way calendar sync on (for the periodic pull). */
export async function liveCalendarTenants(): Promise<string[]> {
  const rows = await db
    .select({ tenantId: integrationConnections.tenantId, config: integrationConnections.config })
    .from(integrationConnections)
    .where(and(eq(integrationConnections.provider, GOOGLE), eq(integrationConnections.mode, 'live'), eq(integrationConnections.status, 'connected')));
  return rows.filter((r) => googleConfigOf(r).calendar.enabled && googleConfigOf(r).calendar.twoWay).map((r) => r.tenantId);
}
