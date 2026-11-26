import { and, asc, desc, eq, gte } from 'drizzle-orm';
import { DEFAULT_BOOKING_HOURS, bookingRulesSchema } from '@voxpilot/shared';
import { db } from '../client';
import * as s from '../schema';
import { zonedTimeToUtc } from '../../lib/natural-time';
import { zonedParts } from '../../lib/time';
import type { FeatureSeedCtx } from './features';

const DAY = 86_400_000;

/**
 * Scheduling demo: booking rules on the demo agents, an audit trail on the seeded appointments, one
 * appointment that was already rescheduled, and upcoming bookings for a few contacts so simulated
 * callers (personas) call back to reschedule or cancel them.
 */
export async function seedSchedulingDemo(ctx: FeatureSeedCtx) {
  // ---- Booking rules: two specialists, weekdays 9–17 + Saturday morning, 15 min buffer.
  const hours = DEFAULT_BOOKING_HOURS.map((d, i) => (i === 6 ? { enabled: true, start: '10:00', end: '13:00' } : d));
  const rules = bookingRulesSchema.parse({ durationMin: 30, bufferMin: 15, slotStepMin: 30, hours, minNoticeMin: 120, maxDaysAhead: 45, capacity: 2, scope: 'tenant', title: 'Solar consultation — {{first_name}} {{last_name}}' });
  for (const id of [ctx.ava.id, ctx.leo.id]) {
    // Re-read: earlier feature seeders may have changed the agent config since ctx was built.
    const [agent] = await db.select({ config: s.agents.config }).from(s.agents).where(eq(s.agents.id, id));
    const cfg = (agent?.config ?? {}) as Record<string, unknown>;
    const booking = id === ctx.leo.id ? { ...rules, capacity: 1 } : rules;
    await db.update(s.agents).set({ config: { ...cfg, booking } }).where(eq(s.agents.id, id));
    // Live calls run the published version: keep its snapshot in step so the demo rules apply there too.
    const [latest] = await db.select().from(s.agentVersions).where(eq(s.agentVersions.agentId, id)).orderBy(desc(s.agentVersions.version)).limit(1);
    if (latest) {
      const snap = latest.snapshot as Record<string, any>;
      await db.update(s.agentVersions).set({ snapshot: { ...snap, config: { ...(snap.config ?? {}), booking } } }).where(eq(s.agentVersions.id, latest.id));
    }
  }

  // ---- Audit trail for the appointments created by the call history.
  const appts = await db.select().from(s.appointments).where(eq(s.appointments.tenantId, ctx.tenantId)).orderBy(asc(s.appointments.startsAt));
  for (const a of appts) {
    const by = a.callId ? `agent:${ctx.ava.id}` : `user:${ctx.owner.id}`;
    const history: s.AppointmentHistoryEntry[] = [{ at: a.createdAt.toISOString(), type: 'booked', by, to: a.startsAt.toISOString(), callId: a.callId }];
    const patch: Partial<typeof s.appointments.$inferInsert> = { bookedBy: by, agentId: a.callId ? ctx.ava.id : null, history };
    if (a.status === 'cancelled') {
      const at = new Date(Math.min(a.startsAt.getTime() - DAY, Date.now() - DAY));
      patch.cancelledAt = at;
      patch.cancelledBy = 'contact';
      patch.cancelReason = 'Customer called to cancel — chose another installer';
      history.push({ at: at.toISOString(), type: 'cancelled', by: 'contact', from: a.startsAt.toISOString(), reason: patch.cancelReason });
    }
    await db.update(s.appointments).set(patch).where(eq(s.appointments.id, a.id));
  }

  // ---- One upcoming appointment the agent already moved once.
  const upcoming = appts.filter((a) => a.status === 'scheduled' && a.startsAt.getTime() > Date.now() + DAY);
  const moved = upcoming[0];
  if (moved) {
    const from = new Date(moved.startsAt.getTime() - DAY);
    await db
      .update(s.appointments)
      .set({
        rescheduledFrom: from,
        rescheduleCount: 1,
        history: [
          { at: moved.createdAt.toISOString(), type: 'booked', by: `agent:${ctx.ava.id}`, to: from.toISOString(), callId: moved.callId },
          { at: new Date(Math.max(moved.createdAt.getTime() + 3600_000, Date.now() - 2 * DAY)).toISOString(), type: 'rescheduled', by: `agent:${ctx.leo.id}`, from: from.toISOString(), to: moved.startsAt.toISOString(), reason: 'Caller asked to move it a day later' },
        ],
      })
      .where(eq(s.appointments.id, moved.id));
  }

  // ---- Make sure a few contacts have upcoming bookings (on weekdays at 11:00 local) for reschedule/cancel demos.
  const withUpcoming = new Set(
    (await db.select({ contactId: s.appointments.contactId }).from(s.appointments).where(and(eq(s.appointments.tenantId, ctx.tenantId), eq(s.appointments.status, 'scheduled'), gte(s.appointments.startsAt, new Date())))).map((r) => r.contactId),
  );
  const candidates = ctx.contacts.filter((c) => !withUpcoming.has(c.id) && c.consentStatus !== 'revoked').slice(0, 3);
  const today = zonedParts(new Date(), ctx.timezone);
  const [y, m, d] = today.ymd.split('-').map(Number) as [number, number, number];
  let offset = 2;
  for (const c of candidates) {
    let day = new Date(Date.UTC(y, m - 1, d) + offset * DAY);
    while ([0, 6].includes(day.getUTCDay())) day = new Date(day.getTime() + DAY);
    offset = Math.round((day.getTime() - Date.UTC(y, m - 1, d)) / DAY) + 1;
    const startsAt = zonedTimeToUtc(day.getUTCFullYear(), day.getUTCMonth() + 1, day.getUTCDate(), 11, 0, ctx.timezone);
    const bookedAt = ctx.ago(1, 15);
    await db.insert(s.appointments).values({
      tenantId: ctx.tenantId,
      contactId: c.id,
      agentId: ctx.ava.id,
      title: `Solar consultation — ${c.firstName} ${c.lastName}`.trim(),
      startsAt,
      durationMin: 30,
      notes: 'Booked by Ava during a qualification call (demo).',
      bookedBy: `agent:${ctx.ava.id}`,
      history: [{ at: bookedAt.toISOString(), type: 'booked', by: `agent:${ctx.ava.id}`, to: startsAt.toISOString() }],
      createdAt: bookedAt,
    });
  }
}
