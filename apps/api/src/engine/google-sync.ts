/**
 * Google Workspace sync hooks:
 *  - Calendar push on appointment.booked / updated / cancelled (create, patch, delete events).
 *  - Calendar pull every 5 minutes (events.list syncToken) for two-way sync.
 *  - Sheets real-time append for calls, appointments and form submissions.
 */
import { and, eq } from 'drizzle-orm';
import { db } from '../db/client';
import { appointments, calls, contacts, forms } from '../db/schema';
import { logger } from '../lib/logger';
import * as gs from '../services/google';
import { isPluginEnabled } from '../services/plugins';
import { onDomainEvent, onInterval, type HookEvent } from './hooks';

const CALL_HEADER = ['Call ID', 'Ended at', 'Direction', 'Channel', 'Status', 'Disposition', 'Duration (s)', 'Contact', 'Phone', 'Email', 'Lead temperature', 'Lead score', 'Qualified', 'Summary', 'Next action'];
const APPT_HEADER = ['Appointment ID', 'Booked at', 'Starts at', 'Duration (min)', 'Title', 'Status', 'Contact', 'Phone', 'Email', 'Notes', 'Call ID', 'Source'];

async function enabled() {
  return isPluginEnabled('google_workspace').catch(() => true);
}

/** Throws for retryable Sheets failures so the hook job retries with backoff. */
async function append(tenantId: string, opts: Parameters<typeof gs.appendSheetRowDetailed>[1]) {
  const r = await gs.appendSheetRowDetailed(tenantId, opts);
  if (!r.ok && r.retryable) throw new Error(r.message);
  return r;
}

// ---------------------------------------------------------------- Calendar push

export async function handleAppointmentEvent(ev: Pick<HookEvent, 'type' | 'tenantId' | 'data'>) {
  if (ev.data?.source === gs.CALENDAR_EVENT_SOURCE) return; // change came from Google — never echo it back
  const appointmentId = ev.data?.appointmentId ?? ev.data?.appointment?.id;
  if (!appointmentId) return;
  await gs.syncAppointmentToCalendar(ev.tenantId, String(appointmentId), { cancelled: ev.type === 'appointment.cancelled' });
}

onDomainEvent('google.calendar.push', ['appointment.booked', 'appointment.updated', 'appointment.cancelled'], async (ev) => {
  if (!(await enabled())) return;
  await handleAppointmentEvent(ev);
});

// ---------------------------------------------------------------- Sheets

export async function handleSheetsEvent(ev: Pick<HookEvent, 'type' | 'tenantId' | 'data'>) {
  const conn = await gs.getGoogleConnection(ev.tenantId);
  if (!conn || conn.status === 'disconnected') return;
  const cfg = gs.googleConfigOf(conn);
  const d = ev.data ?? {};

  if (ev.type === 'call.completed') {
    const target = cfg.sheets.calls;
    if (!target || !d.call?.id) return;
    const [call] = await db.select().from(calls).where(and(eq(calls.id, String(d.call.id)), eq(calls.tenantId, ev.tenantId)));
    if (!call || call.isTest) return;
    const c = d.contact ?? null;
    await append(ev.tenantId, {
      spreadsheetId: target.spreadsheetId,
      sheetName: target.sheetName,
      header: CALL_HEADER,
      operation: 'sheets.append.call',
      targetRef: call.id,
      values: [
        call.id,
        (call.endedAt ?? call.updatedAt).toISOString(),
        call.direction,
        call.channel,
        call.status,
        d.call.disposition ?? call.disposition ?? '',
        call.durationSec,
        c ? `${c.firstName ?? ''} ${c.lastName ?? ''}`.trim() : '',
        c?.phone ?? call.toNumber ?? '',
        c?.email ?? '',
        d.insights?.leadTemperature ?? '',
        d.insights?.leadScore ?? null,
        d.insights ? (d.insights.qualified ? 'yes' : 'no') : '',
        d.insights?.summary ?? '',
        d.insights?.nextAction ?? '',
      ],
    });
    return;
  }

  if (ev.type === 'appointment.booked') {
    const target = cfg.sheets.appointments;
    const id = d.appointmentId ?? d.appointment?.id;
    if (!target || !id) return;
    const [row] = await db
      .select({ a: appointments, c: contacts })
      .from(appointments)
      .leftJoin(contacts, eq(contacts.id, appointments.contactId))
      .where(and(eq(appointments.id, String(id)), eq(appointments.tenantId, ev.tenantId)));
    if (!row) return;
    const { a, c } = row;
    await append(ev.tenantId, {
      spreadsheetId: target.spreadsheetId,
      sheetName: target.sheetName,
      header: APPT_HEADER,
      operation: 'sheets.append.appointment',
      targetRef: a.id,
      values: [a.id, a.createdAt.toISOString(), a.startsAt.toISOString(), a.durationMin, a.title, a.status, c ? `${c.firstName} ${c.lastName}`.trim() : '', c?.phoneE164 ?? '', c?.email ?? '', a.notes, a.callId ?? '', d.source ?? (a.callId ? 'call' : 'manual')],
    });
    return;
  }

  if (ev.type === 'form.submitted') {
    const formId = d.form?.id ?? d.formId;
    if (!formId) return;
    const [form] = await db.select().from(forms).where(and(eq(forms.id, String(formId)), eq(forms.tenantId, ev.tenantId)));
    const target = form?.googleSheet;
    if (!form || !target?.spreadsheetId) return;
    const data = (d.submission?.data ?? {}) as Record<string, unknown>;
    const c = d.contact ?? null;
    await append(ev.tenantId, {
      spreadsheetId: target.spreadsheetId,
      sheetName: target.sheetName || 'Sheet1',
      header: ['Submission ID', 'Submitted at', 'Source', 'Contact', 'Phone', ...form.fields.map((f) => f.label), 'Call ID'],
      operation: 'sheets.append.form',
      targetRef: d.submission?.id ?? null,
      values: [
        d.submission?.id ?? '',
        d.submission?.createdAt ?? new Date().toISOString(),
        d.submission?.source ?? '',
        c ? `${c.firstName ?? ''} ${c.lastName ?? ''}`.trim() : '',
        c?.phone ?? '',
        ...form.fields.map((f) => {
          const v = data[f.key];
          return v === undefined || v === null ? '' : typeof v === 'boolean' ? (v ? 'yes' : 'no') : (v as string | number);
        }),
        d.call?.id ?? '',
      ],
    });
  }
}

onDomainEvent('google.sheets.append', ['call.completed', 'appointment.booked', 'form.submitted'], async (ev) => {
  if (!(await enabled())) return;
  await handleSheetsEvent(ev);
});

// ---------------------------------------------------------------- Calendar pull

export async function pullAllCalendars() {
  if (!(await enabled())) return;
  for (const tenantId of await gs.liveCalendarTenants()) {
    try {
      await gs.pullCalendarChanges(tenantId);
    } catch (err) {
      logger.warn({ err, tenantId }, 'google calendar pull failed');
    }
  }
}

onInterval('google.calendar.pull', 5 * 60_000, pullAllCalendars);

/** "Sync now": pulls calendar changes and pushes appointments that were never synced (upcoming 60 days). */
export async function syncNow(tenantId: string) {
  const conn = await gs.getGoogleConnection(tenantId);
  if (!conn) return { mode: 'none' as const, message: 'Google is not connected.', pushed: 0, pull: null };
  const cfg = gs.googleConfigOf(conn);
  let pushed = 0;
  if (cfg.calendar.enabled && conn.mode === 'live') {
    const pending = await db
      .select({ id: appointments.id, googleEventId: appointments.googleEventId, startsAt: appointments.startsAt, status: appointments.status })
      .from(appointments)
      .where(eq(appointments.tenantId, tenantId));
    const now = Date.now();
    for (const a of pending.filter((x) => !x.googleEventId && x.status === 'scheduled' && x.startsAt.getTime() > now && x.startsAt.getTime() < now + 60 * 86_400_000).slice(0, 50)) {
      const r = await gs.syncAppointmentToCalendar(tenantId, a.id).catch(() => ({ status: 'failed' as const }));
      if (r.status === 'success') pushed++;
    }
  }
  const pull = await gs.pullCalendarChanges(tenantId, { manual: true });
  const message = conn.mode === 'sandbox' ? pull.message : `${pull.message}${pushed ? ` Pushed ${pushed} unsynced appointment${pushed === 1 ? '' : 's'}.` : ''}`;
  return { mode: conn.mode as 'live' | 'sandbox', message, pushed, pull };
}
