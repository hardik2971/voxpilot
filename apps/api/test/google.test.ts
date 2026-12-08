import { afterEach, beforeAll, describe, expect, it } from 'vitest';
import request from 'supertest';
import { and, desc, eq } from 'drizzle-orm';
import type { Express } from 'express';
import { runMigrations } from '../src/db/migrate';
import { ensureBaseData } from '../src/db/seed/base';
import { db } from '../src/db/client';
import * as s from '../src/db/schema';
import { createApp } from '../src/app';
import '../src/engine';
import { drainQueue } from '../src/queue/queue';
import { decryptJson, encryptJson } from '../src/lib/crypto';
import { appendSheetRow, getGoogleConnection, pullCalendarChanges, resetSheetHeaderCache } from '../src/services/google';

let app: Express;
const PW = 'Str0ngPassw0rd!';
interface Ctx {
  token: string;
  tenantId: string;
  userId: string;
}
async function register(email: string, company: string): Promise<Ctx> {
  const res = await request(app).post('/api/v1/auth/register').send({ name: 'Test Owner', email, password: PW, companyName: company, acceptTerms: true, country: 'US', timezone: 'UTC' });
  expect(res.status).toBe(201);
  return { token: res.body.accessToken, tenantId: res.body.tenant.id, userId: res.body.user.id };
}
const auth = (c: Ctx) => ({ authorization: `Bearer ${c.token}` });

// ---------------------------------------------------------------- fetch stub
type Call = { method: string; url: string; body: any };
let calls: Call[] = [];
type Handler = (c: Call) => { status?: number; json?: unknown } | undefined;
let handler: Handler = () => undefined;
const realFetch = globalThis.fetch;

function installFetch() {
  globalThis.fetch = (async (input: any, init?: any) => {
    const url = typeof input === 'string' ? input : input.url;
    if (!/googleapis\.com|google\.com/.test(url)) return realFetch(input, init);
    let body: any = init?.body;
    if (typeof body === 'string') {
      try {
        body = JSON.parse(body);
      } catch {
        body = Object.fromEntries(new URLSearchParams(body));
      }
    }
    const c = { method: init?.method ?? 'GET', url, body };
    calls.push(c);
    const r = handler(c) ?? { status: 404, json: { error: { message: 'unhandled in test' } } };
    return new Response(r.json === undefined || r.status === 204 ? null : JSON.stringify(r.json), { status: r.status ?? 200, headers: { 'content-type': 'application/json' } });
  }) as typeof fetch;
}

async function settle(rounds = 6) {
  for (let i = 0; i < rounds; i++) await drainQueue(20);
}

let A: Ctx; // live OAuth tenant
let B: Ctx; // sandbox tenant (no OAuth client)

beforeAll(async () => {
  await runMigrations();
  await ensureBaseData();
  app = createApp();
  A = await register('google-a@example.com', 'Google Alpha');
  B = await register('google-b@example.com', 'Google Beta');
  // Tenant-scoped OAuth client for A only (Super Admin → Providers style row).
  await db.insert(s.providerAccounts).values({ tenantId: A.tenantId, provider: 'google', label: 'Google OAuth', mode: 'live', encryptedSecret: encryptJson({ clientId: 'test-client.apps.googleusercontent.com', clientSecret: 'test-secret' }) });
  installFetch();
});

afterEach(() => {
  handler = () => undefined;
  calls = [];
});

function stateFrom(authUrl: string) {
  return new URL(authUrl).searchParams.get('state')!;
}

describe('Google OAuth', () => {
  let state: string;
  let cookie: string;

  it('builds an offline consent URL with signed state and a nonce cookie', async () => {
    const status = await request(app).get('/api/v1/integrations/google').set(auth(A));
    expect(status.body.oauthConfigured).toBe(true);
    expect(status.body.connection).toBeNull();
    const r = await request(app).post('/api/v1/integrations/google/connect').set(auth(A));
    expect(r.status).toBe(200);
    const u = new URL(r.body.authUrl);
    expect(u.searchParams.get('access_type')).toBe('offline');
    expect(u.searchParams.get('prompt')).toBe('consent');
    expect(u.searchParams.get('scope')).toContain('https://www.googleapis.com/auth/calendar.events');
    expect(u.searchParams.get('scope')).toContain('https://www.googleapis.com/auth/spreadsheets');
    state = stateFrom(r.body.authUrl);
    cookie = r.headers['set-cookie']![0]!.split(';')[0]!;
    expect(cookie).toMatch(/^vp_google_oauth=/);
  });

  it('rejects tampered state and missing browser binding', async () => {
    const [body, sig] = state.split('.');
    const forged = Buffer.from(JSON.stringify({ ...JSON.parse(Buffer.from(body!, 'base64url').toString()), t: B.tenantId })).toString('base64url');
    const r1 = await request(app).get('/api/v1/oauth/google/callback').query({ code: 'abc', state: `${forged}.${sig}` }).set('cookie', cookie);
    expect(r1.status).toBe(302);
    expect(r1.headers.location).toContain('error=invalid_state');
    const r2 = await request(app).get('/api/v1/oauth/google/callback').query({ code: 'abc', state });
    expect(r2.headers.location).toContain('error=session_mismatch');
    expect(calls).toHaveLength(0);
  });

  it('exchanges the code and stores encrypted tokens', async () => {
    handler = (c) => {
      if (c.url.startsWith('https://oauth2.googleapis.com/token')) {
        expect(c.body.code).toBe('good-code');
        expect(c.body.grant_type).toBe('authorization_code');
        return { json: { access_token: 'ya29.access-SECRET', refresh_token: '1//refresh-SECRET', expires_in: 3600, scope: 'openid email https://www.googleapis.com/auth/calendar.events https://www.googleapis.com/auth/spreadsheets' } };
      }
      if (c.url.startsWith('https://openidconnect.googleapis.com/v1/userinfo')) return { json: { email: 'owner@alpha.example' } };
      return undefined;
    };
    const r = await request(app).get('/api/v1/oauth/google/callback').query({ code: 'good-code', state }).set('cookie', cookie);
    expect(r.status).toBe(302);
    expect(r.headers.location).toMatch(/\/app\/integrations\?tab=google&connected=1$/);
    const conn = await getGoogleConnection(A.tenantId);
    expect(conn!.mode).toBe('live');
    expect(conn!.accountLabel).toBe('owner@alpha.example');
    expect(conn!.encryptedTokens).not.toContain('SECRET');
    expect(decryptJson<any>(conn!.encryptedTokens!)).toEqual({ accessToken: 'ya29.access-SECRET', refreshToken: '1//refresh-SECRET' });
    const status = await request(app).get('/api/v1/integrations/google').set(auth(A));
    expect(status.body.connection.accountEmail).toBe('owner@alpha.example');
    expect(JSON.stringify(status.body)).not.toContain('SECRET');
    // State is single-use.
    const replay = await request(app).get('/api/v1/oauth/google/callback').query({ code: 'good-code', state }).set('cookie', cookie);
    expect(replay.headers.location).toContain('error=state_reused');
  });

  it('refreshes an expired access token automatically', async () => {
    await db.update(s.integrationConnections).set({ tokenExpiresAt: new Date(Date.now() - 1000) }).where(eq(s.integrationConnections.tenantId, A.tenantId));
    handler = (c) => {
      if (c.url.startsWith('https://oauth2.googleapis.com/token')) {
        expect(c.body.grant_type).toBe('refresh_token');
        expect(c.body.refresh_token).toBe('1//refresh-SECRET');
        return { json: { access_token: 'ya29.fresh', expires_in: 3600 } };
      }
      if (c.url.includes('/calendarList')) return { json: { items: [{ id: 'primary', summary: 'Alpha', primary: true, accessRole: 'owner' }] } };
      return undefined;
    };
    const r = await request(app).get('/api/v1/integrations/google/calendars').set(auth(A));
    expect(r.status).toBe(200);
    expect(r.body.items[0].id).toBe('primary');
    const conn = await getGoogleConnection(A.tenantId);
    expect(decryptJson<any>(conn!.encryptedTokens!)).toEqual({ accessToken: 'ya29.fresh', refreshToken: '1//refresh-SECRET' });
    expect(conn!.tokenExpiresAt!.getTime()).toBeGreaterThan(Date.now());
  });

  it('only allows a sandbox connection when OAuth is not configured', async () => {
    expect((await request(app).post('/api/v1/integrations/google/sandbox').set(auth(A))).status).toBe(409);
    expect((await request(app).post('/api/v1/integrations/google/connect').set(auth(B))).status).toBe(409);
  });
});

describe('Google Calendar two-way sync', () => {
  let contactId: string;
  let apptId: string;

  beforeAll(async () => {
    const c = await request(app).post('/api/v1/contacts').set(auth(A)).send({ firstName: 'Maya', lastName: 'Chen', phone: '+14155550142', consentStatus: 'granted' });
    contactId = c.body.id;
    const cfg = await request(app).patch('/api/v1/integrations/google/config').set(auth(A)).send({ calendar: { enabled: true, calendarId: 'primary', twoWay: true } });
    expect(cfg.status).toBe(200);
  });

  it('creates, updates and deletes the Google event on appointment events', async () => {
    let n = 0;
    handler = (c) => {
      if (c.method === 'POST' && c.url.endsWith('/calendars/primary/events')) return { json: { id: 'evt-1', updated: new Date(Date.now() + 1000).toISOString(), status: 'confirmed' } };
      if (c.method === 'PATCH' && c.url.includes('/calendars/primary/events/evt-1')) return { json: { id: 'evt-1', updated: new Date(Date.now() + 2000 + n++).toISOString(), status: 'confirmed' } };
      if (c.method === 'DELETE' && c.url.includes('/calendars/primary/events/evt-1')) return { status: 204 };
      return undefined;
    };
    const startsAt = new Date(Date.now() + 3 * 86_400_000).toISOString();
    const created = await request(app).post('/api/v1/appointments').set(auth(A)).send({ contactId, title: 'Site survey — Maya Chen', startsAt, durationMin: 45, notes: 'South-facing roof' });
    expect(created.status).toBe(201);
    apptId = created.body.id;
    await settle();
    const insert = calls.find((c) => c.method === 'POST' && c.url.endsWith('/events'));
    expect(insert).toBeTruthy();
    expect(insert!.body.summary).toBe('Site survey — Maya Chen');
    expect(insert!.body.description).toContain('+14155550142');
    expect(insert!.body.description).toContain('South-facing roof');
    expect(insert!.body.extendedProperties.private.voxpilotAppointmentId).toBe(apptId);
    expect(new Date(insert!.body.end.dateTime).getTime() - new Date(insert!.body.start.dateTime).getTime()).toBe(45 * 60_000);
    let [a] = await db.select().from(s.appointments).where(eq(s.appointments.id, apptId));
    expect(a!.googleEventId).toBe('evt-1');
    expect(a!.googleCalendarId).toBe('primary');

    calls = [];
    const moved = new Date(Date.now() + 4 * 86_400_000).toISOString();
    expect((await request(app).patch(`/api/v1/appointments/${apptId}`).set(auth(A)).send({ startsAt: moved })).status).toBe(200);
    await settle();
    const patch = calls.find((c) => c.method === 'PATCH');
    expect(patch).toBeTruthy();
    expect(new Date(patch!.body.start.dateTime).toISOString()).toBe(moved);

    calls = [];
    expect((await request(app).patch(`/api/v1/appointments/${apptId}`).set(auth(A)).send({ status: 'cancelled' })).status).toBe(200);
    await settle();
    expect(calls.some((c) => c.method === 'DELETE' && c.url.includes('/events/evt-1'))).toBe(true);
    [a] = await db.select().from(s.appointments).where(eq(s.appointments.id, apptId));
    expect(a!.googleEventId).toBeNull();
    const logs = await db.select().from(s.integrationSyncLogs).where(and(eq(s.integrationSyncLogs.tenantId, A.tenantId), eq(s.integrationSyncLogs.status, 'success')));
    expect(logs.map((l) => l.operation)).toEqual(expect.arrayContaining(['calendar.create', 'calendar.update', 'calendar.delete']));
  });

  it('pulls remote changes with syncToken, resyncs on 410 and never echoes them back', async () => {
    const t0 = new Date(Date.now() - 3_600_000);
    const [a] = await db
      .insert(s.appointments)
      .values({ tenantId: A.tenantId, contactId, title: 'Consultation', startsAt: new Date(Date.now() + 86_400_000), durationMin: 30, googleEventId: 'evt-2', googleCalendarId: 'primary', externalUpdatedAt: t0, updatedAt: t0, createdAt: t0 })
      .returning();
    const newStart = new Date(Date.now() + 2 * 86_400_000);
    newStart.setUTCSeconds(0, 0);
    const remoteUpdated = new Date(Date.now() - 60_000).toISOString();
    handler = (c) => {
      if (c.method === 'GET' && c.url.includes('/calendars/primary/events?')) {
        const sync = new URL(c.url).searchParams.get('syncToken');
        if (!sync) return { json: { items: [{ id: 'evt-2', status: 'confirmed', updated: remoteUpdated, start: { dateTime: newStart.toISOString() }, end: { dateTime: new Date(newStart.getTime() + 60 * 60_000).toISOString() } }, { id: 'someone-elses-event', status: 'confirmed', updated: remoteUpdated, start: { dateTime: newStart.toISOString() } }], nextSyncToken: 'sync-1' } };
        return undefined;
      }
      return undefined;
    };
    const r1 = await pullCalendarChanges(A.tenantId, { manual: true });
    expect(r1.updated).toBe(1);
    let [row] = await db.select().from(s.appointments).where(eq(s.appointments.id, a!.id));
    expect(row!.startsAt.toISOString()).toBe(newStart.toISOString());
    expect(row!.durationMin).toBe(60);
    expect(row!.externalUpdatedAt!.toISOString()).toBe(remoteUpdated);
    const conn = await getGoogleConnection(A.tenantId);
    expect((conn!.config as any).calendarSync.primary.syncToken).toBe('sync-1');

    // The appointment.updated event from the pull must not push back to Google.
    calls = [];
    await settle();
    expect(calls.filter((c) => c.method !== 'GET')).toHaveLength(0);
    const [ev] = await db.select().from(s.domainEvents).where(and(eq(s.domainEvents.tenantId, A.tenantId), eq(s.domainEvents.type, 'appointment.updated'))).orderBy(desc(s.domainEvents.createdAt)).limit(1);
    expect((ev!.payload as any).data.source).toBe('google_calendar');

    // Expired sync token → 410 → full resync that sees a cancellation.
    const cancelledAt = new Date(Date.now() - 1000).toISOString();
    handler = (c) => {
      if (c.method === 'GET' && c.url.includes('/calendars/primary/events?')) {
        const sync = new URL(c.url).searchParams.get('syncToken');
        if (sync === 'sync-1') return { status: 410, json: { error: { code: 410, message: 'Sync token is no longer valid', errors: [{ reason: 'fullSyncRequired' }] } } };
        return { json: { items: [{ id: 'evt-2', status: 'cancelled', updated: cancelledAt }], nextSyncToken: 'sync-2' } };
      }
      return undefined;
    };
    const r2 = await pullCalendarChanges(A.tenantId, { manual: true });
    expect(r2.cancelled).toBe(1);
    [row] = await db.select().from(s.appointments).where(eq(s.appointments.id, a!.id));
    expect(row!.status).toBe('cancelled');
    expect(((await getGoogleConnection(A.tenantId))!.config as any).calendarSync.primary.syncToken).toBe('sync-2');
    calls = [];
    await settle();
    expect(calls.filter((c) => c.method === 'DELETE')).toHaveLength(0);
  });
});

describe('Google Sheets', () => {
  it('writes a header once, then rows, and sanitises formulas', async () => {
    resetSheetHeaderCache();
    let firstRow: unknown[][] = [];
    handler = (c) => {
      if (c.method === 'GET' && c.url.includes('/values/')) return { json: firstRow.length ? { values: firstRow } : {} };
      if (c.method === 'POST' && c.url.includes(':append')) {
        if (!firstRow.length) firstRow = c.body.values;
        return { json: { updates: { updatedRange: 'Leads!A2:C2', updatedRows: 1 } } };
      }
      return undefined;
    };
    const SHEET = '1AbCdEfGhIjKlMnOpQrStUvWxYz0123456789';
    const r1 = await appendSheetRow(A.tenantId, { spreadsheetId: `https://docs.google.com/spreadsheets/d/${SHEET}/edit`, sheetName: 'Leads', header: ['Name', 'Note', 'Score'], values: ['Ada', '=IMPORTXML("http://x")', 5] });
    expect(r1).toMatchObject({ ok: true, mode: 'live' });
    const appends = calls.filter((c) => c.url.includes(':append'));
    expect(appends).toHaveLength(2);
    expect(appends[0]!.body.values).toEqual([['Name', 'Note', 'Score']]);
    expect(appends[1]!.body.values).toEqual([['Ada', `'=IMPORTXML("http://x")`, 5]]);
    expect(appends[1]!.url).toContain('valueInputOption=USER_ENTERED');
    expect(decodeURIComponent(appends[1]!.url)).toContain(`/spreadsheets/${SHEET}/values/'Leads':append`);

    calls = [];
    await appendSheetRow(A.tenantId, { spreadsheetId: SHEET, sheetName: 'Leads', header: ['Name', 'Note', 'Score'], values: ['+cmd', '@SUM(A1)', '-2+3'] });
    const second = calls.filter((c) => c.url.includes(':append'));
    expect(second).toHaveLength(1);
    expect(second[0]!.body.values).toEqual([["'+cmd", "'@SUM(A1)", "'-2+3"]]);
  });

  it('appends form submissions to the form sheet in real time', async () => {
    resetSheetHeaderCache();
    handler = (c) => {
      if (c.method === 'GET' && c.url.includes('/values/')) return { json: { values: [['existing header']] } };
      if (c.method === 'POST' && c.url.includes(':append')) return { json: { updates: { updatedRows: 1 } } };
      return undefined;
    };
    const form = await request(app)
      .post('/api/v1/forms')
      .set(auth(A))
      .send({ name: 'Feedback', fields: [{ key: 'rating', label: 'Rating', type: 'number', required: true }], googleSheet: { spreadsheetId: '1AbCdEfGhIjKlMnOpQrStUvWxYz0123456789', sheetName: 'Feedback' } });
    expect(form.status).toBe(201);
    expect((await request(app).post(`/api/v1/forms/${form.body.id}/submissions`).set(auth(A)).send({ data: { rating: 5 } })).status).toBe(201);
    await settle();
    const append = calls.find((c) => c.url.includes(':append'));
    expect(append).toBeTruthy();
    expect(append!.body.values[0]).toContain(5);
    const [log] = await db.select().from(s.integrationSyncLogs).where(and(eq(s.integrationSyncLogs.tenantId, A.tenantId), eq(s.integrationSyncLogs.operation, 'sheets.append.form')));
    expect(log!.status).toBe('success');
  });
});

describe('sandbox mode', () => {
  it('records what would be synced without any network call', async () => {
    const st = await request(app).get('/api/v1/integrations/google').set(auth(B));
    expect(st.body.oauthConfigured).toBe(false);
    const r = await request(app).post('/api/v1/integrations/google/sandbox').set(auth(B));
    expect(r.status).toBe(201);
    expect(r.body.connection.mode).toBe('sandbox');
    expect((await request(app).patch('/api/v1/integrations/google/config').set(auth(B)).send({ sheets: { calls: null, appointments: { spreadsheetId: '1AbCdEfGhIjKlMnOpQrStUvWxYz0123456789', sheetName: 'Appointments' } } })).status).toBe(200);

    const res = await appendSheetRow(B.tenantId, { spreadsheetId: '1AbCdEfGhIjKlMnOpQrStUvWxYz0123456789', sheetName: 'Sheet1', values: ['=bad'] });
    expect(res.mode).toBe('sandbox');
    expect(res.message).toContain('Nothing was sent to Google');

    const c = await request(app).post('/api/v1/contacts').set(auth(B)).send({ firstName: 'Ola', phone: '+14155550177', consentStatus: 'granted' });
    expect((await request(app).post('/api/v1/appointments').set(auth(B)).send({ contactId: c.body.id, title: 'Demo', startsAt: new Date(Date.now() + 86_400_000).toISOString(), durationMin: 30 })).status).toBe(201);
    await settle();
    const sync = await request(app).post('/api/v1/integrations/google/sync').set(auth(B));
    expect(sync.status).toBe(200);
    expect(sync.body.mode).toBe('sandbox');
    expect(calls).toHaveLength(0);

    const logs = await request(app).get('/api/v1/integrations/google/logs').set(auth(B));
    const ops = logs.body.items.map((l: any) => l.operation);
    expect(ops).toEqual(expect.arrayContaining(['sheets.append', 'calendar.create', 'sheets.append.appointment', 'calendar.pull']));
    expect(logs.body.items.every((l: any) => l.mode === 'sandbox')).toBe(true);
    const sheetLog = logs.body.items.find((l: any) => l.operation === 'sheets.append');
    expect(sheetLog.payload.values).toEqual(["'=bad"]);
    // Tenant A never sees B's logs.
    const aLogs = await request(app).get('/api/v1/integrations/google/logs').set(auth(A));
    expect(aLogs.body.items.some((l: any) => l.tenantId === B.tenantId)).toBe(false);

    const del = await request(app).delete('/api/v1/integrations/google').set(auth(B));
    expect(del.status).toBe(200);
    expect(await getGoogleConnection(B.tenantId)).toBeNull();
    expect(calls).toHaveLength(0);
  });

  it('disconnecting a live connection revokes the token', async () => {
    handler = (c) => (c.url.startsWith('https://oauth2.googleapis.com/revoke') ? { json: {} } : undefined);
    const del = await request(app).delete('/api/v1/integrations/google').set(auth(A));
    expect(del.status).toBe(200);
    expect(del.body.revoked).toBe(true);
    expect(calls.some((c) => c.url.startsWith('https://oauth2.googleapis.com/revoke'))).toBe(true);
    expect(await getGoogleConnection(A.tenantId)).toBeNull();
  });
});
