/**
 * Scheduling service: conflict-free appointment booking, rescheduling and cancellation.
 *
 * Availability for a tenant/agent = booking rules (hours per weekday + timezone, duration, buffer,
 * minimum notice, horizon, capacity) minus
 *   - existing VoxPilot appointments that are not cancelled (tenant-wide, or only this agent's when
 *     rules.scope = "agent"), and
 *   - Google Calendar busy times (FreeBusy) when the tenant has a calendar-sync connection.
 *
 * Concurrency: the final check-and-write runs in a transaction holding a per-tenant advisory lock
 * (pg_advisory_xact_lock), so two calls can never take the same slot (capacity is respected too).
 */
import { and, asc, eq, gte, ne, sql } from 'drizzle-orm';
import { DEFAULT_BOOKING_HOURS, bookingRulesSchema, type BookingRules, type SlotConflictDetails } from '@voxpilot/shared';
import { db, type DbOrTx } from '../db/client';
import { appointments, contacts, type AppointmentHistoryEntry } from '../db/schema';
import { zonedTimeToUtc } from '../lib/natural-time';
import { hhmmToMinutes, zonedParts } from '../lib/time';
import { emitEvent } from './events';
import { calendarBusy } from './google';

export type Appointment = typeof appointments.$inferSelect;
export type SlotIssue = SlotConflictDetails['reason'];

export interface ResolvedRules extends BookingRules {
  /** Resolved IANA timezone (rules.timezone, else the agent's, else UTC). */
  timezone: string;
  /** false for manual bookings without an agent: only overlaps/capacity are checked. */
  enforceWindow: boolean;
}

const MIN = 60_000;
const DAY = 86_400_000;

function validTz(tz: string | null | undefined): string | null {
  if (!tz) return null;
  try {
    new Intl.DateTimeFormat('en-US', { timeZone: tz });
    return tz;
  } catch {
    return null;
  }
}

/** Agent booking rules with defaults applied and the timezone resolved. */
export function resolveRules(raw: unknown, fallbackTimezone = 'UTC'): ResolvedRules {
  const parsed = bookingRulesSchema.safeParse(raw ?? {});
  const r = parsed.success ? parsed.data : bookingRulesSchema.parse({});
  return { ...r, timezone: validTz(r.timezone) ?? validTz(fallbackTimezone) ?? 'UTC', enforceWindow: true };
}

/** Rules for a human booking without an agent: overlap check only (any time of day, capacity 1). */
export function manualRules(timezone = 'UTC', durationMin = 30): ResolvedRules {
  return {
    ...bookingRulesSchema.parse({}),
    durationMin,
    bufferMin: 0,
    capacity: 1,
    minNoticeMin: 0,
    maxDaysAhead: 365,
    hours: DEFAULT_BOOKING_HOURS.map(() => ({ enabled: true, start: '00:00', end: '24:00' })),
    timezone: validTz(timezone) ?? 'UTC',
    enforceWindow: false,
  };
}

// ---------------------------------------------------------------- formatting & parsing

/** "Thursday, November 26 at 10:00 AM" in the given timezone. */
export function formatSlot(d: Date, timeZone: string): string {
  const tz = validTz(timeZone) ?? 'UTC';
  const day = new Intl.DateTimeFormat('en-US', { timeZone: tz, weekday: 'long', month: 'long', day: 'numeric' }).format(d);
  const time = new Intl.DateTimeFormat('en-US', { timeZone: tz, hour: 'numeric', minute: '2-digit', hour12: true }).format(d);
  return `${day} at ${time}`;
}

export function joinOr(items: string[]): string {
  if (items.length <= 1) return items[0] ?? '';
  return `${items.slice(0, -1).join(', ')} or ${items[items.length - 1]}`;
}

const WEEKDAYS: [RegExp, number][] = [
  [/\bsun(day)?\b/, 0],
  [/\bmon(day)?\b/, 1],
  [/\btue(s|sday)?\b/, 2],
  [/\bwed(nesday)?\b/, 3],
  [/\bthu(r|rs|rsday)?\b/, 4],
  [/\bfri(day)?\b/, 5],
  [/\bsat(urday)?\b/, 6],
];
const MONTHS = ['jan', 'feb', 'mar', 'apr', 'may', 'jun', 'jul', 'aug', 'sep', 'oct', 'nov', 'dec'];
const PERIODS: Record<string, { startMin: number; endMin: number }> = {
  morning: { startMin: 8 * 60, endMin: 12 * 60 },
  afternoon: { startMin: 12 * 60, endMin: 17 * 60 },
  evening: { startMin: 17 * 60, endMin: 21 * 60 },
};

export interface ParsedWhen {
  /** Exact start (explicit time) or the start of the day/period window. */
  date: Date;
  explicitTime: boolean;
  explicitDay: boolean;
  /** Local window to search when no exact time was given. */
  window?: { startMin: number; endMin: number };
  /** Local calendar day (Y-M-D) the request refers to. */
  ymd: [number, number, number];
}

/**
 * Parse what a caller or model said ("Thursday at 2:30pm", "tomorrow morning", "Nov 28 11am",
 * an ISO timestamp) into a time in `timeZone`. Returns null when neither a day nor a time is found.
 */
export function parseWhen(input: string | null | undefined, timeZone: string, now = new Date()): ParsedWhen | null {
  const raw = String(input ?? '').trim();
  if (!raw) return null;
  const tz = validTz(timeZone) ?? 'UTC';
  const iso = raw.match(/^(\d{4})-(\d{2})-(\d{2})(?:[T ](\d{2}):(\d{2}))?/);
  if (iso) {
    const [y, m, d] = [Number(iso[1]), Number(iso[2]), Number(iso[3])];
    if (iso[4] === undefined) return { date: zonedTimeToUtc(y, m, d, 0, 0, tz), explicitTime: false, explicitDay: true, ymd: [y, m, d] };
    const hasOffset = /([zZ]|[+-]\d{2}:?\d{2})$/.test(raw);
    const date = hasOffset ? new Date(raw) : zonedTimeToUtc(y, m, d, Number(iso[4]), Number(iso[5]), tz);
    if (Number.isNaN(date.getTime())) return null;
    const lp = zonedParts(date, tz).ymd.split('-').map(Number) as [number, number, number];
    return { date, explicitTime: true, explicitDay: true, ymd: lp };
  }
  const text = raw.toLowerCase().replace(/(\d)\.(\d{2})/g, '$1:$2');
  const local = zonedParts(now, tz);
  const [ly, lm, ld] = local.ymd.split('-').map(Number) as [number, number, number];
  const todayUtc = Date.UTC(ly, lm - 1, ld);

  // ---- time of day
  let minutes: number | null = null;
  let window: ParsedWhen['window'];
  const ampm = text.match(/\b(\d{1,2})(?::(\d{2}))?\s*(a\.?\s?m\.?|p\.?\s?m\.?)(?![a-z])/);
  const hhmm = text.match(/\b([01]?\d|2[0-3]):([0-5]\d)\b/);
  const atHour = text.match(/\bat\s+(\d{1,2})\b(?!\s*(st|nd|rd|th|:))/);
  const plausible = (h: number) => (h >= 1 && h <= 7 ? h + 12 : h); // "at 3" on a business line means 3pm
  if (ampm) {
    const h = (Number(ampm[1]) % 12) + (ampm[3]!.startsWith('p') ? 12 : 0);
    minutes = h * 60 + Number(ampm[2] ?? 0);
  } else if (/\bnoon\b|\bmidday\b/.test(text)) minutes = 12 * 60;
  else if (hhmm) minutes = plausible(Number(hhmm[1])) * 60 + Number(hhmm[2]);
  else if (atHour) minutes = plausible(Number(atHour[1])) * 60;
  if (minutes === null) {
    for (const [k, w] of Object.entries(PERIODS)) if (text.includes(k)) window = w;
  }

  // ---- day
  let dayUtc: number | null = null;
  const md = text.match(new RegExp(`\\b(${MONTHS.join('|')})[a-z]*\\.?\\s+(\\d{1,2})(?:st|nd|rd|th)?\\b`));
  const dm = text.match(new RegExp(`\\b(\\d{1,2})(?:st|nd|rd|th)?\\s+(?:of\\s+)?(${MONTHS.join('|')})[a-z]*\\b`));
  const ordinal = text.match(/\b(?:the\s+)?(\d{1,2})(?:st|nd|rd|th)\b/);
  if (md || dm) {
    const month = MONTHS.indexOf((md ? md[1] : dm![2])!) + 1;
    const day = Number(md ? md[2] : dm![1]);
    let t = Date.UTC(ly, month - 1, day);
    if (t < todayUtc) t = Date.UTC(ly + 1, month - 1, day);
    dayUtc = t;
  } else if (/\btoday\b|\btonight\b|\bthis (morning|afternoon|evening)\b/.test(text)) dayUtc = todayUtc;
  else if (/\bday after tomorrow\b/.test(text)) dayUtc = todayUtc + 2 * DAY;
  else if (/\btomorrow\b/.test(text)) dayUtc = todayUtc + DAY;
  else {
    const wd = WEEKDAYS.find(([rx]) => rx.test(text));
    if (wd) {
      let offset = (wd[1] - local.weekday + 7) % 7;
      if (offset === 0) offset = minutes !== null && minutes > local.minutes + 30 ? 0 : 7;
      dayUtc = todayUtc + offset * DAY;
    } else if (/\bnext week\b/.test(text)) dayUtc = todayUtc + (((1 - local.weekday + 7) % 7) || 7) * DAY;
    else if (ordinal) {
      const day = Number(ordinal[1]);
      if (day >= 1 && day <= 31) {
        let t = Date.UTC(ly, lm - 1, day);
        if (t < todayUtc) t = Date.UTC(ly, lm, day);
        dayUtc = t;
      }
    }
  }
  if (dayUtc === null && minutes === null && !window) return null;
  const explicitDay = dayUtc !== null;
  if (dayUtc === null) dayUtc = minutes !== null && minutes > local.minutes + 30 ? todayUtc : todayUtc + DAY;
  const dd = new Date(dayUtc);
  const ymd: [number, number, number] = [dd.getUTCFullYear(), dd.getUTCMonth() + 1, dd.getUTCDate()];
  const startMin = minutes ?? window?.startMin ?? 0;
  const date = zonedTimeToUtc(ymd[0], ymd[1], ymd[2], Math.floor(startMin / 60), startMin % 60, tz);
  return { date, explicitTime: minutes !== null, explicitDay, ymd, ...(minutes === null ? { window: window ?? { startMin: 0, endMin: 24 * 60 } } : {}) };
}

// ---------------------------------------------------------------- availability

interface Interval {
  start: number;
  end: number;
}
export interface BusyData {
  appointments: (Interval & { id: string })[];
  google: Interval[];
  googleError?: string;
}

/** Non-cancelled appointments overlapping [from, to) (scope: tenant, or one agent). */
async function appointmentIntervals(q: DbOrTx, tenantId: string, rules: ResolvedRules, from: Date, to: Date, opts: { agentId?: string | null; excludeId?: string | null }) {
  const rows = await q
    .select({ id: appointments.id, startsAt: appointments.startsAt, durationMin: appointments.durationMin, googleEventId: appointments.googleEventId })
    .from(appointments)
    .where(
      and(
        eq(appointments.tenantId, tenantId),
        ne(appointments.status, 'cancelled'),
        sql`${appointments.startsAt} < ${to.toISOString()}::timestamptz`,
        sql`${appointments.startsAt} + (${appointments.durationMin} * interval '1 minute') > ${from.toISOString()}::timestamptz`,
        rules.scope === 'agent' && opts.agentId ? eq(appointments.agentId, opts.agentId) : undefined,
      ),
    );
  return rows.filter((r) => r.id !== opts.excludeId).map((r) => ({ id: r.id, start: r.startsAt.getTime(), end: r.startsAt.getTime() + r.durationMin * MIN, google: !!r.googleEventId }));
}

/** Busy data for a window (appointments + Google Calendar). Our own synced events are not double-counted. */
export async function loadBusy(
  tenantId: string,
  rules: ResolvedRules,
  from: Date,
  to: Date,
  opts: { agentId?: string | null; excludeId?: string | null; tx?: DbOrTx; skipGoogle?: boolean; google?: Interval[] } = {},
): Promise<BusyData> {
  const pad = (rules.bufferMin + 1) * MIN;
  const lo = new Date(from.getTime() - pad - 480 * MIN);
  const hi = new Date(to.getTime() + pad);
  const appts = await appointmentIntervals(opts.tx ?? db, tenantId, rules, lo, hi, opts);
  let google: Interval[] = opts.google ?? [];
  let googleError: string | undefined;
  if (!opts.google && rules.checkGoogleCalendar && !opts.skipGoogle) {
    const gb = await calendarBusy(tenantId, lo, hi);
    googleError = gb.error;
    // VoxPilot appointments pushed to Google show up in FreeBusy — ignore busy blocks that are exactly one of ours.
    const ours = new Set((await appointmentIntervals(opts.tx ?? db, tenantId, { ...rules, scope: 'tenant' }, lo, hi, {})).filter((a) => a.google).map((a) => `${a.start}:${a.end}`));
    google = gb.busy.map((b) => ({ start: b.start.getTime(), end: b.end.getTime() })).filter((b) => !ours.has(`${b.start}:${b.end}`));
  }
  return { appointments: appts, google, ...(googleError ? { googleError } : {}) };
}

const overlaps = (a: Interval, s: number, e: number) => a.start < e && a.end > s;

/** Why `start` cannot be booked (null = free). Pure: busy data must cover the slot. */
export function slotIssue(start: Date, rules: ResolvedRules, busy: BusyData, now = new Date(), durationMin = rules.durationMin): SlotIssue | null {
  const s = start.getTime();
  const e = s + durationMin * MIN;
  if (rules.enforceWindow) {
    if (s < now.getTime()) return 'past';
    if (s < now.getTime() + rules.minNoticeMin * MIN) return 'too_soon';
    if (s > now.getTime() + rules.maxDaysAhead * DAY) return 'too_far';
    const p = zonedParts(start, rules.timezone);
    const day = rules.hours[p.weekday];
    if (!day?.enabled) return 'outside_hours';
    const open = hhmmToMinutes(day.start);
    const close = day.end === '24:00' || day.end === '00:00' ? 24 * 60 : hhmmToMinutes(day.end);
    if (p.minutes < open || p.minutes + durationMin > close) return 'outside_hours';
  }
  const b = rules.bufferMin * MIN;
  const taken = busy.appointments.filter((a) => a.start < e + b && a.end + b > s).length;
  if (taken >= rules.capacity) return 'taken';
  if (busy.google.some((g) => overlaps(g, s - b, e + b))) return 'google_busy';
  return null;
}

/** Candidate slot starts for local days [fromDay, fromDay + days) on the rules' grid. */
function candidates(rules: ResolvedRules, fromUtcDay: number, days: number, durationMin: number, window?: { startMin: number; endMin: number }): Date[] {
  const out: Date[] = [];
  const step = rules.slotStepMin || durationMin;
  for (let i = 0; i < days; i++) {
    const d = new Date(fromUtcDay + i * DAY);
    const day = rules.hours[d.getUTCDay()];
    if (!day?.enabled) continue;
    const open = hhmmToMinutes(day.start);
    const close = day.end === '24:00' || day.end === '00:00' ? 24 * 60 : hhmmToMinutes(day.end);
    for (let m = open; m + durationMin <= close; m += step) {
      if (window && (m < window.startMin || m >= window.endMin)) continue;
      out.push(zonedTimeToUtc(d.getUTCFullYear(), d.getUTCMonth() + 1, d.getUTCDate(), Math.floor(m / 60), m % 60, rules.timezone));
    }
  }
  return out;
}

function localDayUtc(date: Date, tz: string): number {
  const [y, m, d] = zonedParts(date, tz).ymd.split('-').map(Number);
  return Date.UTC(y!, m! - 1, d!);
}

export interface FindSlotsOptions {
  agentId?: string | null;
  excludeId?: string | null;
  /** Prefer slots closest to this time. */
  near?: Date;
  /** Earliest local day to search (defaults to today). */
  from?: Date;
  days?: number;
  count?: number;
  durationMin?: number;
  /** Only slots inside this local window (minutes from midnight), e.g. "morning". */
  window?: { startMin: number; endMin: number };
  now?: Date;
  busy?: BusyData;
}

/** Free slots (ascending). With `near`, the `count` slots closest to it. */
export async function findSlots(tenantId: string, rules: ResolvedRules, o: FindSlotsOptions = {}): Promise<Date[]> {
  const now = o.now ?? new Date();
  const duration = o.durationMin ?? rules.durationMin;
  const count = o.count ?? 3;
  const earliest = new Date(Math.max(now.getTime(), (o.from ?? now).getTime(), o.near ? o.near.getTime() - 3 * DAY : 0));
  const horizonEnd = now.getTime() + rules.maxDaysAhead * DAY;
  const days = Math.max(1, Math.min(o.days ?? (o.near ? 10 : 14), Math.ceil((horizonEnd - earliest.getTime()) / DAY) + 1));
  const startDay = localDayUtc(earliest, rules.timezone);
  const list = candidates(rules, startDay, days, duration, o.window).filter((c) => c.getTime() >= earliest.getTime());
  if (!list.length) return [];
  const busy = o.busy ?? (await loadBusy(tenantId, rules, list[0]!, new Date(list[list.length - 1]!.getTime() + duration * MIN), { agentId: o.agentId, excludeId: o.excludeId }));
  const free = list.filter((c) => slotIssue(c, rules, busy, now, duration) === null);
  if (!o.near) return free.slice(0, count);
  const t = o.near.getTime();
  return free
    .sort((a, b) => Math.abs(a.getTime() - t) - Math.abs(b.getTime() - t) || a.getTime() - b.getTime())
    .slice(0, count)
    .sort((a, b) => a.getTime() - b.getTime());
}

export interface CheckResult {
  ok: boolean;
  issue: SlotIssue | null;
  alternatives: Date[];
  googleError?: string;
}

/** Check one slot (read-only) and suggest the nearest free alternatives when it is not available. */
export async function checkSlot(tenantId: string, rules: ResolvedRules, start: Date, o: { agentId?: string | null; excludeId?: string | null; durationMin?: number; count?: number; now?: Date } = {}): Promise<CheckResult> {
  const duration = o.durationMin ?? rules.durationMin;
  const busy = await loadBusy(tenantId, rules, start, new Date(start.getTime() + duration * MIN), o);
  const issue = slotIssue(start, rules, busy, o.now, duration);
  if (!issue) return { ok: true, issue: null, alternatives: [], ...(busy.googleError ? { googleError: busy.googleError } : {}) };
  const alternatives = await findSlots(tenantId, rules, { agentId: o.agentId, excludeId: o.excludeId, near: start, count: o.count ?? 3, durationMin: duration, now: o.now });
  return { ok: false, issue, alternatives };
}

export const ISSUE_TEXT: Record<SlotIssue, string> = {
  taken: 'is already booked',
  google_busy: 'is already booked',
  outside_hours: 'is outside our booking hours',
  too_soon: 'is too soon to book',
  too_far: 'is too far ahead to book',
  past: 'has already passed',
};

// ---------------------------------------------------------------- writes

export function appointmentView(a: Appointment) {
  return {
    id: a.id,
    title: a.title,
    startsAt: a.startsAt.toISOString(),
    durationMin: a.durationMin,
    status: a.status,
    notes: a.notes,
    callId: a.callId,
    campaignId: a.campaignId,
    contactId: a.contactId,
    agentId: a.agentId,
    rescheduledFrom: a.rescheduledFrom?.toISOString() ?? null,
    rescheduleCount: a.rescheduleCount,
    cancelledAt: a.cancelledAt?.toISOString() ?? null,
    cancelReason: a.cancelReason,
    cancelledBy: a.cancelledBy,
  };
}

async function contactPayload(q: DbOrTx, contactId: string) {
  const [c] = await q.select().from(contacts).where(eq(contacts.id, contactId));
  return c ? { id: c.id, firstName: c.firstName, lastName: c.lastName, phone: c.phoneE164, email: c.email, tags: c.tags, leadStage: c.leadStage } : null;
}

async function lockTenant(tx: DbOrTx, tenantId: string) {
  await tx.execute(sql`select pg_advisory_xact_lock(hashtext(${`voxpilot:appointments:${tenantId}`}))`);
}

/** Run fn in a transaction (or the caller's) holding the tenant's scheduling lock. */
async function withLock<T>(tenantId: string, tx: DbOrTx | undefined, fn: (tx: DbOrTx) => Promise<T>): Promise<T> {
  if (tx) {
    await lockTenant(tx, tenantId);
    return fn(tx);
  }
  return db.transaction(async (t) => {
    await lockTenant(t, tenantId);
    return fn(t);
  });
}

export type WriteFailure = { ok: false; reason: SlotIssue | 'not_found' | 'not_scheduled'; message: string; alternatives: Date[] };

export interface BookInput {
  tenantId: string;
  contactId: string;
  startsAt: Date;
  title: string;
  notes?: string;
  durationMin?: number;
  agentId?: string | null;
  callId?: string | null;
  campaignId?: string | null;
  /** null → manual rules (overlap check only). */
  rules: ResolvedRules | null;
  by: string;
  source: string;
  force?: boolean;
  tx?: DbOrTx;
  skipGoogle?: boolean;
  now?: Date;
}

/** Book a slot if (and only if) it is free. Emits appointment.booked. */
export async function bookAppointment(input: BookInput): Promise<{ ok: true; appointment: Appointment } | WriteFailure> {
  const rules = input.rules ?? manualRules('UTC', input.durationMin ?? 30);
  const duration = input.durationMin ?? rules.durationMin;
  const end = new Date(input.startsAt.getTime() + duration * MIN);
  // Google busy is fetched outside the lock (network); appointments are re-read inside it.
  // With a caller-supplied tx (post-call) nothing may touch `db` outside it (PGlite is single-connection).
  const google = input.force || input.skipGoogle || input.tx || !rules.checkGoogleCalendar ? [] : (await loadBusy(input.tenantId, rules, input.startsAt, end, { agentId: input.agentId })).google;
  const res = await withLock(input.tenantId, input.tx, async (tx) => {
    if (!input.force) {
      const busy = await loadBusy(input.tenantId, rules, input.startsAt, end, { agentId: input.agentId, tx, google });
      const issue = slotIssue(input.startsAt, rules, busy, input.now, duration);
      if (issue) return { ok: false as const, issue };
    }
    const history: AppointmentHistoryEntry[] = [{ at: new Date().toISOString(), type: 'booked', by: input.by, to: input.startsAt.toISOString(), callId: input.callId ?? null, ...(input.force ? { forced: true } : {}) }];
    const [a] = await tx
      .insert(appointments)
      .values({
        tenantId: input.tenantId,
        contactId: input.contactId,
        agentId: input.agentId ?? null,
        callId: input.callId ?? null,
        campaignId: input.campaignId ?? null,
        title: input.title.slice(0, 200),
        startsAt: input.startsAt,
        durationMin: duration,
        notes: (input.notes ?? '').slice(0, 2000),
        bookedBy: input.by,
        history,
      })
      .returning();
    await emitEvent(
      input.tenantId,
      'appointment.booked',
      { appointmentId: a!.id, callId: a!.callId, contactId: a!.contactId, startsAt: a!.startsAt.toISOString(), source: input.source, appointment: appointmentView(a!), contact: await contactPayload(tx, a!.contactId) },
      { tx, dedupeKey: `appt:${a!.id}` },
    );
    return { ok: true as const, appointment: a! };
  });
  if (res.ok) return res;
  const alternatives = input.tx ? [] : await findSlots(input.tenantId, rules, { agentId: input.agentId, near: input.startsAt, durationMin: duration, now: input.now }).catch(() => []);
  return { ok: false, reason: res.issue, message: `That time ${ISSUE_TEXT[res.issue]}.`, alternatives };
}

export interface RescheduleInput {
  tenantId: string;
  appointmentId: string;
  /** When set, the appointment must belong to this contact (caller isolation). */
  contactId?: string | null;
  startsAt: Date;
  durationMin?: number;
  rules: ResolvedRules | null;
  agentId?: string | null;
  by: string;
  source: string;
  reason?: string | null;
  callId?: string | null;
  force?: boolean;
  now?: Date;
  /** Extra field changes applied in the same write (REST PATCH). */
  patch?: Partial<Pick<Appointment, 'notes' | 'status'>>;
}

/** Move a scheduled appointment to a new free slot. Emits appointment.updated (Google event is patched by the sync hook). */
export async function rescheduleAppointment(input: RescheduleInput): Promise<{ ok: true; appointment: Appointment; previous: Appointment } | WriteFailure> {
  const [cur] = await db.select().from(appointments).where(and(eq(appointments.id, input.appointmentId), eq(appointments.tenantId, input.tenantId)));
  if (!cur || (input.contactId && cur.contactId !== input.contactId)) return { ok: false, reason: 'not_found', message: 'Appointment not found.', alternatives: [] };
  const rules = input.rules ?? manualRules('UTC', input.durationMin ?? cur.durationMin);
  const duration = input.durationMin ?? (input.rules ? rules.durationMin : cur.durationMin);
  const end = new Date(input.startsAt.getTime() + duration * MIN);
  const agentId = input.agentId ?? cur.agentId;
  const google = input.force || !rules.checkGoogleCalendar ? [] : (await loadBusy(input.tenantId, rules, input.startsAt, end, { agentId, excludeId: cur.id })).google;
  const res = await withLock(input.tenantId, undefined, async (tx) => {
    const [a] = await tx.select().from(appointments).where(and(eq(appointments.id, cur.id), eq(appointments.tenantId, input.tenantId))).for('update');
    if (!a) return { ok: false as const, issue: 'not_found' as const };
    if (a.status !== 'scheduled') return { ok: false as const, issue: 'not_scheduled' as const };
    if (!input.force) {
      const busy = await loadBusy(input.tenantId, rules, input.startsAt, end, { agentId, excludeId: a.id, tx, google });
      const issue = slotIssue(input.startsAt, rules, busy, input.now, duration);
      if (issue) return { ok: false as const, issue };
    }
    const entry: AppointmentHistoryEntry = { at: new Date().toISOString(), type: 'rescheduled', by: input.by, from: a.startsAt.toISOString(), to: input.startsAt.toISOString(), reason: input.reason ?? null, callId: input.callId ?? null, ...(input.force ? { forced: true } : {}) };
    const [u] = await tx
      .update(appointments)
      .set({ ...(input.patch ?? {}), startsAt: input.startsAt, durationMin: duration, rescheduledFrom: a.startsAt, rescheduleCount: a.rescheduleCount + 1, history: [...(a.history ?? []), entry].slice(-50), updatedAt: new Date() })
      .where(eq(appointments.id, a.id))
      .returning();
    const changes: Record<string, { from: unknown; to: unknown }> = { startsAt: { from: a.startsAt.toISOString(), to: u!.startsAt.toISOString() } };
    if (duration !== a.durationMin) changes.durationMin = { from: a.durationMin, to: duration };
    if (input.patch?.notes !== undefined && input.patch.notes !== a.notes) changes.notes = { from: a.notes, to: input.patch.notes };
    await emitEvent(input.tenantId, 'appointment.updated', { appointmentId: a.id, contactId: a.contactId, callId: input.callId ?? null, source: input.source, reason: input.reason ?? null, changes, appointment: appointmentView(u!), contact: await contactPayload(tx, a.contactId) }, { tx });
    return { ok: true as const, appointment: u!, previous: a };
  });
  if (res.ok) return res;
  if (res.issue === 'not_found') return { ok: false, reason: 'not_found', message: 'Appointment not found.', alternatives: [] };
  if (res.issue === 'not_scheduled') return { ok: false, reason: 'not_scheduled', message: 'Only scheduled appointments can be rescheduled.', alternatives: [] };
  const alternatives = await findSlots(input.tenantId, rules, { agentId, excludeId: cur.id, near: input.startsAt, durationMin: duration, now: input.now }).catch(() => []);
  return { ok: false, reason: res.issue, message: `That time ${ISSUE_TEXT[res.issue]}.`, alternatives };
}

export interface CancelInput {
  tenantId: string;
  appointmentId: string;
  contactId?: string | null;
  reason?: string | null;
  by: string;
  source: string;
  callId?: string | null;
}

/** Cancel a scheduled appointment. Emits appointment.cancelled (the Google event is deleted by the sync hook). */
export async function cancelAppointment(input: CancelInput): Promise<{ ok: true; appointment: Appointment } | WriteFailure> {
  const res = await db.transaction(async (tx) => {
    const [a] = await tx.select().from(appointments).where(and(eq(appointments.id, input.appointmentId), eq(appointments.tenantId, input.tenantId))).for('update');
    if (!a || (input.contactId && a.contactId !== input.contactId)) return { ok: false as const, reason: 'not_found' as const };
    if (a.status !== 'scheduled') return { ok: false as const, reason: 'not_scheduled' as const };
    const now = new Date();
    const reason = (input.reason ?? '').trim().slice(0, 500) || null;
    const entry: AppointmentHistoryEntry = { at: now.toISOString(), type: 'cancelled', by: input.by, from: a.startsAt.toISOString(), reason, callId: input.callId ?? null };
    const [u] = await tx
      .update(appointments)
      .set({ status: 'cancelled', cancelledAt: now, cancelReason: reason, cancelledBy: input.by, history: [...(a.history ?? []), entry].slice(-50), updatedAt: now })
      .where(eq(appointments.id, a.id))
      .returning();
    await emitEvent(
      input.tenantId,
      'appointment.cancelled',
      { appointmentId: a.id, contactId: a.contactId, callId: input.callId ?? null, source: input.source, reason, changes: { status: { from: a.status, to: 'cancelled' } }, appointment: appointmentView(u!), contact: await contactPayload(tx, a.contactId) },
      { tx },
    );
    return { ok: true as const, appointment: u! };
  });
  if (res.ok) return res;
  return { ok: false, reason: res.reason, message: res.reason === 'not_found' ? 'Appointment not found.' : 'This appointment is not scheduled.', alternatives: [] };
}

/** Append a history entry for non-time changes (status/notes) made through the REST API. */
export function historyEntry(type: AppointmentHistoryEntry['type'], by: string, extra: Partial<AppointmentHistoryEntry> = {}): AppointmentHistoryEntry {
  return { at: new Date().toISOString(), type, by, ...extra };
}

/** Upcoming scheduled appointments of one contact (soonest first). */
export async function upcomingAppointments(tenantId: string, contactId: string, limit = 5, now = new Date()): Promise<Appointment[]> {
  return db
    .select()
    .from(appointments)
    .where(and(eq(appointments.tenantId, tenantId), eq(appointments.contactId, contactId), eq(appointments.status, 'scheduled'), gte(appointments.startsAt, now)))
    .orderBy(asc(appointments.startsAt))
    .limit(limit);
}
