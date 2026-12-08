import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import request from 'supertest';
import { and, eq, inArray } from 'drizzle-orm';
import type { Express } from 'express';
import { agentConfigSchema, type AgentConfig, type Flow } from '@voxpilot/shared';
import { runMigrations } from '../src/db/migrate';
import { ensureBaseData } from '../src/db/seed/base';
import { db } from '../src/db/client';
import * as s from '../src/db/schema';
import { createApp } from '../src/app';
import '../src/engine';
import { drainQueue } from '../src/queue/queue';
import { encryptJson } from '../src/lib/crypto';
import { zonedTimeToUtc } from '../src/lib/natural-time';
import { zonedParts } from '../src/lib/time';
import { bookAppointment, checkSlot, formatSlot, parseWhen, resolveRules } from '../src/services/scheduling';
import { createSandboxConnection, resetCalendarBusyCache } from '../src/services/google';
import { runSchedulingTool, type SchedulingEnv } from '../src/engine/scheduling-tools';
import { agentTurn } from '../src/engine/agent-runtime';
import { loadRuntimeAgent } from '../src/engine/agents';
import { realtimeTools } from '../src/providers/realtime/openai-protocol';
import { personaFor } from '../src/engine/personas';

let app: Express;
const PW = 'Str0ngPassw0rd!';
const TZ = 'America/New_York';
const MIN = 60_000;
const DAY = 86_400_000;
const VOICE = { provider: 'simulator', voiceId: 'demo-aria', voiceName: 'Aria', model: 'eleven_turbo_v2_5' };

interface Ctx {
  token: string;
  tenantId: string;
  userId: string;
}
async function register(email: string, company: string): Promise<Ctx> {
  const res = await request(app).post('/api/v1/auth/register').send({ name: 'Sched Owner', email, password: PW, companyName: company, acceptTerms: true, country: 'US', timezone: TZ });
  expect(res.status).toBe(201);
  return { token: res.body.accessToken, tenantId: res.body.tenant.id, userId: res.body.user.id };
}
const auth = (c: Ctx) => ({ authorization: `Bearer ${c.token}` });

/** A Monday 2–3 weeks ahead (New York), so real-clock tests are always inside the booking window. */
const MON = (() => {
  const p = zonedParts(new Date(), TZ);
  const [y, m, d] = p.ymd.split('-').map(Number) as [number, number, number];
  const off = ((1 - p.weekday + 7) % 7 || 7) + 14;
  const t = new Date(Date.UTC(y, m - 1, d) + off * DAY);
  return [t.getUTCFullYear(), t.getUTCMonth() + 1, t.getUTCDate()] as const;
})();
/** Local New York wall time `dayOffset` days after MON. */
function at(dayOffset: number, h: number, m = 0): Date {
  const t = new Date(Date.UTC(MON[0], MON[1] - 1, MON[2]) + dayOffset * DAY);
  return zonedTimeToUtc(t.getUTCFullYear(), t.getUTCMonth() + 1, t.getUTCDate(), h, m, TZ);
}
const label = (d: Date) => formatSlot(d, TZ);

const BOOKING = { timezone: TZ, durationMin: 30, bufferMin: 15, slotStepMin: 30, minNoticeMin: 60, maxDaysAhead: 60, capacity: 1 };
const rules = (extra: Record<string, unknown> = {}) => resolveRules({ ...BOOKING, ...extra }, 'UTC');
const cfg = (booking: Record<string, unknown> = {}): AgentConfig => agentConfigSchema.parse({ tools: ['book_appointment'], booking: { ...BOOKING, ...booking } });

async function contact(tenantId: string, first: string, phone: string) {
  const [c] = await db.insert(s.contacts).values({ tenantId, firstName: first, lastName: 'Test', phoneE164: phone }).returning();
  return c!;
}
function env(tenantId: string, contactId: string | null, extra: Partial<SchedulingEnv> = {}): SchedulingEnv {
  return { tenantId, agentId: null, config: cfg(), timezone: 'UTC', callId: null, contactId, dryRun: false, ...extra };
}
async function events(tenantId: string, type: string) {
  const rows = await db.select().from(s.domainEvents).where(and(eq(s.domainEvents.tenantId, tenantId), eq(s.domainEvents.type, type)));
  return rows.map((r) => (r.payload as any).data);
}
async function settle(rounds = 6) {
  for (let i = 0; i < rounds; i++) await drainQueue(30);
}

// ---------------------------------------------------------------- Google fetch stub (no network)
type Call = { method: string; url: string; body: any };
let gcalls: Call[] = [];
let busyBlocks: { start: string; end: string }[] = [];
const realFetch = globalThis.fetch;
function installFetch() {
  globalThis.fetch = (async (input: any, init?: any) => {
    const url = typeof input === 'string' ? input : input.url;
    if (!/googleapis\.com|google\.com/.test(url)) return realFetch(input, init);
    const body = typeof init?.body === 'string' ? JSON.parse(init.body) : init?.body;
    const method = init?.method ?? 'GET';
    gcalls.push({ method, url, body });
    const json = (j: unknown, status = 200) => new Response(status === 204 ? null : JSON.stringify(j), { status, headers: { 'content-type': 'application/json' } });
    if (url.endsWith('/freeBusy')) return json({ calendars: { primary: { busy: busyBlocks } } });
    if (method === 'POST' && /\/events$/.test(url)) return json({ id: `ev_${gcalls.length}`, updated: new Date(Date.now() + 1000).toISOString(), status: 'confirmed' });
    if (method === 'PATCH') return json({ id: url.split('/events/')[1]!.split('?')[0], updated: new Date(Date.now() + 2000).toISOString(), status: 'confirmed' });
    if (method === 'DELETE') return json(null, 204);
    return json({ error: { message: 'unhandled in test' } }, 404);
  }) as typeof fetch;
}

let A: Ctx; // REST / runtime tenant
let B: Ctx; // other tenant (isolation)
let G: Ctx; // live Google tenant (FreeBusy + event sync mocked)
let SB: Ctx; // sandbox Google tenant

beforeAll(async () => {
  await runMigrations();
  await ensureBaseData();
  app = createApp();
  A = await register('sched-a@example.com', 'Sched Alpha');
  B = await register('sched-b@example.com', 'Sched Beta');
  G = await register('sched-g@example.com', 'Sched Google');
  SB = await register('sched-s@example.com', 'Sched Sandbox');
  const [scale] = await db.select().from(s.plans).where(eq(s.plans.slug, 'scale'));
  if (scale) await db.update(s.tenants).set({ planId: scale.id }).where(inArray(s.tenants.id, [A.tenantId, B.tenantId]));
  await db.insert(s.integrationConnections).values({
    tenantId: G.tenantId,
    provider: 'google',
    status: 'connected',
    mode: 'live',
    accountLabel: 'owner@example.com',
    encryptedTokens: encryptJson({ accessToken: 'test-access', refreshToken: 'test-refresh' }),
    tokenExpiresAt: new Date(Date.now() + 3600_000),
    scopes: [],
    config: { calendar: { enabled: true, calendarId: 'primary', twoWay: true } },
  });
  installFetch();
});
afterAll(async () => {
  globalThis.fetch = realFetch;
  await drainQueue(50).catch(() => undefined);
});

// ---------------------------------------------------------------- parsing

describe('time parsing', () => {
  const now = new Date('2026-11-25T15:00:00Z'); // Wednesday 10:00 in New York
  it('parses spoken days/times in the rules timezone', () => {
    expect(parseWhen('Thursday at 2:30pm', TZ, now)!.date.toISOString()).toBe('2026-11-26T19:30:00.000Z');
    expect(parseWhen('Thursday, November 26 at 10:00 AM works for me.', TZ, now)!.date.toISOString()).toBe('2026-11-26T15:00:00.000Z');
    expect(parseWhen('2026-11-30T09:00:00-05:00', TZ, now)!.date.toISOString()).toBe('2026-11-30T14:00:00.000Z');
    expect(parseWhen('2026-11-30T09:00', TZ, now)!.date.toISOString()).toBe('2026-11-30T14:00:00.000Z');
    const morning = parseWhen('tomorrow morning', TZ, now)!;
    expect(morning.explicitTime).toBe(false);
    expect(morning.window).toEqual({ startMin: 480, endMin: 720 });
    expect(morning.ymd).toEqual([2026, 11, 26]);
    expect(parseWhen('at 3', TZ, now)!.date.toISOString()).toBe('2026-11-25T20:00:00.000Z'); // "at 3" on a business line = 3pm today
    expect(parseWhen('hello there', TZ, now)).toBeNull();
    expect(formatSlot(new Date('2026-11-26T19:30:00Z'), TZ)).toBe('Thursday, November 26 at 2:30 PM');
  });
});

// ---------------------------------------------------------------- availability rules

describe('availability', () => {
  it('rejects a taken slot (with buffer) and offers the nearest free alternatives', async () => {
    const c = await contact(A.tenantId, 'Ava', '+15550001001');
    const r = rules();
    const booked = await bookAppointment({ tenantId: A.tenantId, contactId: c.id, startsAt: at(0, 10), title: 'Existing', rules: r, by: 'test', source: 'test' });
    expect(booked.ok).toBe(true);
    const taken = await checkSlot(A.tenantId, r, at(0, 10));
    expect(taken.ok).toBe(false);
    expect(taken.issue).toBe('taken');
    // 9:30 and 10:30 are blocked by the 15-minute buffer; nearest free: 9:00, 11:00, 11:30.
    expect(taken.alternatives.map((d) => d.toISOString())).toEqual([at(0, 9), at(0, 11), at(0, 11, 30)].map((d) => d.toISOString()));
    expect((await checkSlot(A.tenantId, r, at(0, 10, 30))).issue).toBe('taken');
    expect((await checkSlot(A.tenantId, r, at(0, 11))).ok).toBe(true);
  });

  it('enforces business hours per weekday, timezone, notice and horizon', async () => {
    const r = rules({ hours: [0, 1, 2, 3, 4, 5, 6].map((d) => ({ enabled: d >= 1 && d <= 5, start: '09:00', end: d === 5 ? '12:00' : '17:00' })) });
    const free = (d: Date, now?: Date) => checkSlot(B.tenantId, r, d, { now });
    expect((await free(at(5, 10))).issue).toBe('outside_hours'); // Saturday
    expect((await free(at(1, 8, 30))).issue).toBe('outside_hours'); // before opening (New York time)
    expect((await free(at(1, 16, 45))).issue).toBe('outside_hours'); // would end after 17:00
    expect((await free(at(4, 12))).issue).toBe('outside_hours'); // Friday closes at noon
    expect((await free(at(1, 16, 30))).ok).toBe(true);
    expect((await free(at(1, 10), new Date(at(1, 10).getTime() - 30 * MIN))).issue).toBe('too_soon');
    expect((await free(at(1, 10), new Date(at(1, 10).getTime() + MIN))).issue).toBe('past');
    expect((await free(at(1, 10), new Date(at(1, 10).getTime() - 90 * DAY))).issue).toBe('too_far');
    const sat = await free(at(5, 10));
    expect(sat.alternatives.length).toBe(3);
    for (const d of sat.alternatives) expect([1, 2, 3, 4, 5]).toContain(zonedParts(d, TZ).weekday);
  });

  it('blocks Google Calendar busy times (sandbox model)', async () => {
    const conn = await createSandboxConnection(SB.tenantId, SB.userId);
    await db.update(s.integrationConnections).set({ config: { ...(conn.config as object), sandboxBusy: [{ start: at(1, 13).toISOString(), end: at(1, 14).toISOString() }] } }).where(eq(s.integrationConnections.id, conn.id));
    const r = rules();
    const c = await checkSlot(SB.tenantId, r, at(1, 13, 30));
    expect(c.issue).toBe('google_busy');
    for (const d of c.alternatives) expect(d.getTime() + 45 * MIN <= at(1, 13).getTime() || d.getTime() - 15 * MIN >= at(1, 14).getTime()).toBe(true);
    expect((await checkSlot(SB.tenantId, rules({ checkGoogleCalendar: false }), at(1, 13, 30))).ok).toBe(true);
  });

  it('blocks Google Calendar busy times via FreeBusy (live, mocked) without double-counting our own events', async () => {
    resetCalendarBusyCache();
    busyBlocks = [{ start: at(2, 10).toISOString(), end: at(2, 11).toISOString() }];
    gcalls = [];
    const c = await checkSlot(G.tenantId, rules(), at(2, 10, 30));
    expect(c.issue).toBe('google_busy');
    const fb = gcalls.find((x) => x.url.endsWith('/freeBusy'));
    expect(fb?.method).toBe('POST');
    expect(fb?.body.items).toEqual([{ id: 'primary' }]);
    // An appointment already pushed to Google appears in FreeBusy too — it must count once, not twice.
    const ct = await contact(G.tenantId, 'Gus', '+15550002001');
    const [own] = await db.insert(s.appointments).values({ tenantId: G.tenantId, contactId: ct.id, title: 'Synced', startsAt: at(2, 15), durationMin: 30, googleEventId: 'ev_own', googleCalendarId: 'primary' }).returning();
    busyBlocks = [{ start: own!.startsAt.toISOString(), end: new Date(own!.startsAt.getTime() + 30 * MIN).toISOString() }];
    resetCalendarBusyCache();
    expect((await checkSlot(G.tenantId, rules({ capacity: 2 }), at(2, 15))).ok).toBe(true);
    expect((await checkSlot(G.tenantId, rules({ capacity: 1 }), at(2, 15))).issue).toBe('taken');
    busyBlocks = [];
    resetCalendarBusyCache();
  });
});

// ---------------------------------------------------------------- concurrency

describe('concurrent booking', () => {
  it('never double-books a slot when two calls book at the same time', async () => {
    const c1 = await contact(B.tenantId, 'Race1', '+15550003001');
    const c2 = await contact(B.tenantId, 'Race2', '+15550003002');
    const when = at(3, 10).toISOString();
    const [r1, r2] = await Promise.all([runSchedulingTool('book_appointment', { when }, env(B.tenantId, c1.id)), runSchedulingTool('book_appointment', { when }, env(B.tenantId, c2.id))]);
    expect([r1.status, r2.status].sort()).toEqual(['booked', 'unavailable']);
    const loser = r1.status === 'booked' ? r2 : r1;
    expect(loser.alternatives!.length).toBeGreaterThan(0);
    expect(loser.message).toMatch(/already booked/);
    const rows = await db.select().from(s.appointments).where(and(eq(s.appointments.tenantId, B.tenantId), eq(s.appointments.startsAt, at(3, 10))));
    expect(rows.length).toBe(1);
  });

  it('respects capacity per slot', async () => {
    const cs = await Promise.all(['Cap1', 'Cap2', 'Cap3'].map((n, i) => contact(B.tenantId, n, `+1555000400${i}`)));
    const when = at(3, 14).toISOString();
    const out = await Promise.all(cs.map((c) => runSchedulingTool('book_appointment', { when }, env(B.tenantId, c.id, { config: cfg({ capacity: 2 }) }))));
    expect(out.filter((r) => r.status === 'booked').length).toBe(2);
    expect(out.filter((r) => r.status === 'unavailable').length).toBe(1);
  });
});

// ---------------------------------------------------------------- reschedule / cancel / events / Google sync

describe('reschedule and cancel', () => {
  it('reschedules and cancels with an audit trail, events and Google event patch/delete', async () => {
    const c = await contact(G.tenantId, 'Rita', '+15550005001');
    const e = env(G.tenantId, c.id);
    gcalls = [];
    const b = await runSchedulingTool('book_appointment', { when: label(at(1, 9)) }, e);
    expect(b.status).toBe('booked');
    expect(b.slot!.label).toBe(label(at(1, 9)));
    await settle();
    const created = gcalls.find((x) => x.method === 'POST' && /\/events$/.test(x.url));
    expect(created).toBeTruthy();
    const id = b.appointment!.id;
    const [afterBook] = await db.select().from(s.appointments).where(eq(s.appointments.id, id));
    expect(afterBook!.googleEventId).toBeTruthy();

    // Requesting a taken time keeps the appointment where it is and offers alternatives.
    const other = await contact(G.tenantId, 'Otto', '+15550005002');
    await runSchedulingTool('book_appointment', { when: at(1, 11).toISOString() }, env(G.tenantId, other.id));
    const clash = await runSchedulingTool('reschedule_appointment', { when: at(1, 11).toISOString() }, e);
    expect(clash.status).toBe('unavailable');
    expect(clash.message).toMatch(/can't move your appointment there/);

    const need = await runSchedulingTool('reschedule_appointment', {}, e);
    expect(need.status).toBe('need_time');
    expect(need.message).toContain(label(at(1, 9)));

    const rs = await runSchedulingTool('reschedule_appointment', { when: at(1, 14).toISOString(), reason: 'Running late' }, e);
    expect(rs.status).toBe('rescheduled');
    expect(rs.previous!.label).toBe(label(at(1, 9)));
    const [moved] = await db.select().from(s.appointments).where(eq(s.appointments.id, id));
    expect(moved!.startsAt.toISOString()).toBe(at(1, 14).toISOString());
    expect(moved!.rescheduledFrom!.toISOString()).toBe(at(1, 9).toISOString());
    expect(moved!.rescheduleCount).toBe(1);
    expect(moved!.history.map((h) => h.type)).toEqual(['booked', 'rescheduled']);
    expect(moved!.history[1]!.reason).toBe('Running late');
    const upd = (await events(G.tenantId, 'appointment.updated')).find((d) => d.appointmentId === id);
    expect(upd.changes.startsAt).toEqual({ from: at(1, 9).toISOString(), to: at(1, 14).toISOString() });
    await settle();
    expect(gcalls.some((x) => x.method === 'PATCH' && x.url.includes(`/events/${afterBook!.googleEventId}`))).toBe(true);

    const found = await runSchedulingTool('find_appointments', {}, e);
    expect(found.appointments!.map((a) => a.id)).toEqual([id]);

    const cx = await runSchedulingTool('cancel_appointment', { reason: 'Found another installer' }, e);
    expect(cx.status).toBe('cancelled');
    const [gone] = await db.select().from(s.appointments).where(eq(s.appointments.id, id));
    expect(gone!.status).toBe('cancelled');
    expect(gone!.cancelReason).toBe('Found another installer');
    expect(gone!.cancelledAt).toBeTruthy();
    expect(gone!.cancelledBy).toBe('agent');
    expect(gone!.history.map((h) => h.type)).toEqual(['booked', 'rescheduled', 'cancelled']);
    expect((await events(G.tenantId, 'appointment.cancelled')).some((d) => d.appointmentId === id && d.reason === 'Found another installer')).toBe(true);
    await settle();
    expect(gcalls.some((x) => x.method === 'DELETE' && x.url.includes(`/events/${afterBook!.googleEventId}`))).toBe(true);
    // The freed slot is bookable again.
    expect((await checkSlot(G.tenantId, rules({ checkGoogleCalendar: false }), at(1, 14))).ok).toBe(true);
  });

  it('honours allowReschedule / allowCancel toggles', async () => {
    const c = await contact(B.tenantId, 'Tog', '+15550006001');
    const e = env(B.tenantId, c.id, { config: cfg({ allowReschedule: false, allowCancel: false }) });
    await runSchedulingTool('book_appointment', { when: at(2, 9).toISOString() }, e);
    expect((await runSchedulingTool('reschedule_appointment', { when: at(2, 11).toISOString() }, e)).status).toBe('disabled');
    expect((await runSchedulingTool('cancel_appointment', {}, e)).status).toBe('disabled');
    const names = realtimeTools(['book_appointment'], false, { allowReschedule: false, allowCancel: false }).map((t) => t.name);
    expect(names).toEqual(expect.arrayContaining(['check_availability', 'book_appointment', 'find_appointments']));
    expect(names).not.toContain('reschedule_appointment');
    expect(realtimeTools(['book_appointment'], false).map((t) => t.name)).toEqual(expect.arrayContaining(['reschedule_appointment', 'cancel_appointment']));
  });
});

// ---------------------------------------------------------------- isolation

describe('caller and tenant isolation', () => {
  it("never exposes or changes another contact's (or tenant's) appointment", async () => {
    const x = await contact(B.tenantId, 'Xena', '+15550007001');
    const y = await contact(B.tenantId, 'Yuri', '+15550007002');
    const yb = await runSchedulingTool('book_appointment', { when: at(4, 9).toISOString() }, env(B.tenantId, y.id));
    expect(yb.status).toBe('booked');
    const yid = yb.appointment!.id;
    const ex = env(B.tenantId, x.id);
    expect((await runSchedulingTool('find_appointments', {}, ex)).appointments).toEqual([]);
    expect((await runSchedulingTool('reschedule_appointment', { when: at(4, 11).toISOString(), appointmentId: yid }, ex)).status).toBe('not_found');
    expect((await runSchedulingTool('cancel_appointment', { appointmentId: yid }, ex)).status).toBe('not_found');
    // Another tenant cannot reach it even with the id.
    const a = await contact(A.tenantId, 'Alien', '+15550007003');
    expect((await runSchedulingTool('cancel_appointment', { appointmentId: yid }, env(A.tenantId, a.id))).status).toBe('not_found');
    const [still] = await db.select().from(s.appointments).where(eq(s.appointments.id, yid));
    expect(still!.status).toBe('scheduled');
    expect(still!.startsAt.toISOString()).toBe(at(4, 9).toISOString());
    expect((await request(app).get(`/api/v1/appointments/${yid}`).set(auth(A))).status).toBe(404);
    expect((await request(app).patch(`/api/v1/appointments/${yid}`).set(auth(A)).send({ status: 'cancelled' })).status).toBe(404);
  });
});

// ---------------------------------------------------------------- REST API

describe('appointments REST API', () => {
  it('enforces availability on create/update unless force is passed', async () => {
    const c = await contact(A.tenantId, 'Rex', '+15550008001');
    const start = at(7, 10);
    const ok = await request(app).post('/api/v1/appointments').set(auth(A)).send({ contactId: c.id, title: 'Demo', startsAt: start.toISOString(), durationMin: 30 });
    expect(ok.status).toBe(201);
    expect(ok.body.bookedBy).toBe(`user:${A.userId}`);
    const clash = await request(app).post('/api/v1/appointments').set(auth(A)).send({ contactId: c.id, title: 'Clash', startsAt: new Date(start.getTime() + 15 * MIN).toISOString(), durationMin: 30 });
    expect(clash.status).toBe(409);
    expect(clash.body.error.details.reason).toBe('taken');
    expect(clash.body.error.details.alternatives.length).toBeGreaterThan(0);
    expect(clash.body.error.message).toMatch(/already booked/);
    const forced = await request(app).post('/api/v1/appointments').set(auth(A)).send({ contactId: c.id, title: 'Forced', startsAt: new Date(start.getTime() + 15 * MIN).toISOString(), durationMin: 30, force: true });
    expect(forced.status).toBe(201);
    expect(forced.body.history[0].forced).toBe(true);

    const later = await request(app).post('/api/v1/appointments').set(auth(A)).send({ contactId: c.id, title: 'Later', startsAt: at(7, 15).toISOString(), durationMin: 30 });
    expect(later.status).toBe(201);
    const mv = await request(app).patch(`/api/v1/appointments/${later.body.id}`).set(auth(A)).send({ startsAt: start.toISOString() });
    expect(mv.status).toBe(409);
    const mv2 = await request(app).patch(`/api/v1/appointments/${later.body.id}`).set(auth(A)).send({ startsAt: at(7, 16).toISOString() });
    expect(mv2.status).toBe(200);
    expect(mv2.body.rescheduleCount).toBe(1);
    expect(new Date(mv2.body.rescheduledFrom).toISOString()).toBe(at(7, 15).toISOString());

    const cx = await request(app).patch(`/api/v1/appointments/${later.body.id}`).set(auth(A)).send({ status: 'cancelled', cancelReason: 'Customer emailed' });
    expect(cx.status).toBe(200);
    expect(cx.body.status).toBe('cancelled');
    expect(cx.body.cancelReason).toBe('Customer emailed');
    expect(cx.body.cancelledBy).toBe(`user:${A.userId}`);
    const detail = await request(app).get(`/api/v1/appointments/${later.body.id}`).set(auth(A));
    expect(detail.body.history.map((h: any) => h.type)).toEqual(['booked', 'rescheduled', 'cancelled']);

    const avail = await request(app).get('/api/v1/appointments/availability').query({ from: at(7, 0).toISOString(), days: 1, limit: 50 }).set(auth(A));
    expect(avail.status).toBe(200);
    expect(avail.body.slots.some((sl: any) => sl.startsAt === start.toISOString())).toBe(false);
  });
});

// ---------------------------------------------------------------- agent runtimes

async function createAgent(c: Ctx, extra: Record<string, unknown> = {}, agentType = 'prompt') {
  const r = await request(app)
    .post('/api/v1/agents')
    .set(auth(c))
    .send({ name: 'Booker Bot', direction: 'outbound', agentType, timezone: TZ, config: { greeting: 'Hi {{first_name}}', systemPrompt: 'Book consultations.', voice: VOICE, tools: ['book_appointment'], booking: BOOKING, ...extra } });
  expect(r.status).toBe(201);
  return r.body.id as string;
}

describe('agent runtimes', () => {
  it('test console: a taken time is refused with alternatives, an offered alternative books (dry run)', async () => {
    const id = await createAgent(A);
    const c = await contact(A.tenantId, 'Tess', '+15550009001');
    await bookAppointment({ tenantId: A.tenantId, contactId: c.id, startsAt: at(8, 10), title: 'Taken', rules: rules(), by: 'test', source: 'test' });
    const ask = { role: 'assistant' as const, content: 'Would you like to book a consultation?' };
    const t1 = await request(app).post(`/api/v1/agents/${id}/test`).set(auth(A)).send({ messages: [ask, { role: 'user', content: `Yes, ${label(at(8, 10))} works for me.` }] });
    expect(t1.status).toBe(200);
    expect(t1.body.action).toBe('continue');
    expect(t1.body.reply).toMatch(/already booked/);
    expect(t1.body.scheduling.alternatives.length).toBe(3);
    const alt = t1.body.scheduling.alternatives[0].label as string;
    const t2 = await request(app)
      .post(`/api/v1/agents/${id}/test`)
      .set(auth(A))
      .send({ messages: [ask, { role: 'user', content: `Yes, ${label(at(8, 10))} works for me.` }, { role: 'assistant', content: t1.body.reply }, { role: 'user', content: `${alt} works for me.` }] });
    expect(t2.body.action).toBe('book_appointment');
    expect(t2.body.scheduling.status).toBe('booked');
    expect(t2.body.scheduling.simulated).toBe(true);
    expect(t2.body.reply).toContain(alt);
    const n = await db.select().from(s.appointments).where(and(eq(s.appointments.tenantId, A.tenantId), eq(s.appointments.startsAt, new Date(t2.body.scheduling.slot.startsAt))));
    expect(n.length).toBe(0); // dry run never writes
  });

  it('live pipeline call: books, moves and cancels the caller’s own appointment', async () => {
    const id = await createAgent(A);
    const c = await contact(A.tenantId, 'Liv', '+15550009101');
    const [call] = await db.insert(s.calls).values({ tenantId: A.tenantId, agentId: id, contactId: c.id, direction: 'outbound', provider: 'simulator', status: 'in_progress', idempotencyKey: `sched-${Date.now()}`, toNumber: c.phoneE164 }).returning();
    const runtime = (await loadRuntimeAgent(id, null))!;
    const ctx = { companyName: 'Sched Alpha', contact: c };
    const h: { role: 'user' | 'assistant'; content: string }[] = [{ role: 'assistant', content: 'Would you like to book a consultation?' }];
    const say = async (text: string) => {
      h.push({ role: 'user', content: text });
      const t = await agentTurn(runtime, ctx, h, { callId: call!.id });
      h.push({ role: 'assistant', content: t.reply });
      return t;
    };
    const t1 = await say(`Yes, ${label(at(9, 11))} works for me.`);
    expect(t1.action).toBe('book_appointment');
    const [appt] = await db.select().from(s.appointments).where(eq(s.appointments.callId, call!.id));
    expect(appt!.agentId).toBe(id);
    expect(appt!.contactId).toBe(c.id);
    expect(appt!.bookedBy).toBe(`agent:${id}`);
    const t2 = await say(`Actually, can we move it to ${label(at(9, 14))}?`);
    expect(t2.action).toBe('reschedule_appointment');
    expect(t2.reply).toContain(label(at(9, 14)));
    const t3 = await say('Sorry, I need to cancel my appointment after all.');
    expect(t3.action).toBe('cancel_appointment');
    const rows = await db.select().from(s.appointments).where(eq(s.appointments.callId, call!.id));
    expect(rows.length).toBe(1);
    expect(rows[0]!.status).toBe('cancelled');
    expect(rows[0]!.history.map((x) => x.type)).toEqual(['booked', 'rescheduled', 'cancelled']);
    expect((await events(A.tenantId, 'appointment.booked')).some((d) => d.appointmentId === appt!.id && d.callId === call!.id)).toBe(true);
  });

  it('flow tool node: offers alternatives for a taken slot and books the one the caller picks', async () => {
    const node = (nid: string, type: string, data: Record<string, unknown> = {}) => ({ id: nid, type, position: { x: 0, y: 0 }, data });
    const edge = (source: string, target: string) => ({ id: `${source}-${target}`, source, target, sourceHandle: null });
    const flow = {
      nodes: [node('start', 'start', { text: 'Hi.' }), node('when', 'question', { text: 'When works?', variable: 'when' }), node('book', 'tool', { tool: 'book_appointment', config: { whenVariable: 'when' } }), node('end', 'end', { text: 'Booked for {{when}}.' })],
      edges: [edge('start', 'when'), edge('when', 'book'), edge('book', 'end')],
      variables: [],
    } as unknown as Flow;
    const id = await createAgent(A, { flow }, 'flow');
    const test = async (content: string, flowState: unknown = null) => (await request(app).post(`/api/v1/agents/${id}/test`).set(auth(A)).send({ messages: [{ role: 'user', content }], flowState })).body;
    const open = await test('__start__');
    const t1 = await test(label(at(8, 10)), open.flowState); // taken by the previous test
    expect(t1.reply).toMatch(/already booked/);
    expect(t1.flowState.awaiting.kind).toBe('slot_choice');
    const firstAlt = t1.flowState.variables.appointment_options_iso.split('|')[0];
    const t2 = await test('The first one, please.', t1.flowState);
    expect(t2.action).toBe('book_appointment');
    expect(t2.reply).toBe(`Booked for ${label(new Date(firstAlt))}.`);
    expect(t2.flowState.variables.booking_status).toBe('booked');
  });

  it('simulated callers with an appointment sometimes reschedule or cancel', () => {
    const kinds = new Set(Array.from({ length: 200 }, (_, i) => personaFor(i * 7919, '', { hasAppointment: true }).kind));
    expect(kinds.has('rescheduler')).toBe(true);
    expect(kinds.has('canceller')).toBe(true);
    const plain = new Set(Array.from({ length: 200 }, (_, i) => personaFor(i * 7919, '').kind));
    expect(plain.has('rescheduler')).toBe(false);
  });
});
