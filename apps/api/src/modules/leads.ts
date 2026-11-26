import { Router } from 'express';
import { and, asc, desc, eq, gte, isNull, lte, sql } from 'drizzle-orm';
import { availabilityQuerySchema, createAppointmentSchema, createTaskSchema, LEAD_STAGES, updateAppointmentSchema, updateTaskSchema, type SlotConflictDetails } from '@voxpilot/shared';
import { db } from '../db/client';
import { agents, appointments, contacts, tasks, tenants, users } from '../db/schema';
import { badRequest, conflict, notFound } from '../lib/errors';
import {
  ISSUE_TEXT,
  bookAppointment,
  cancelAppointment,
  checkSlot,
  findSlots,
  formatSlot,
  historyEntry,
  manualRules,
  rescheduleAppointment,
  resolveRules,
  type WriteFailure,
} from '../services/scheduling';
import { requirePermission, requireTenant, tid } from '../middleware/auth';
import { parse } from '../middleware/http';
import { audit } from '../services/audit';
import { emitEvent } from '../services/events';

const apptPayload = (a: typeof appointments.$inferSelect) => ({ id: a.id, title: a.title, startsAt: a.startsAt.toISOString(), durationMin: a.durationMin, status: a.status, notes: a.notes, callId: a.callId, campaignId: a.campaignId, contactId: a.contactId });
const contactPayload = (c: typeof contacts.$inferSelect) => ({ id: c.id, firstName: c.firstName, lastName: c.lastName, phone: c.phoneE164, email: c.email, tags: c.tags, leadStage: c.leadStage });

export const leadsRouter = Router();
leadsRouter.use(requireTenant);

/** Kanban pipeline: contacts grouped by lead stage, hottest first. */
leadsRouter.get('/leads/pipeline', requirePermission('leads.view'), async (req, res) => {
  const perStage = Math.min(100, Number(req.query.limit ?? 30));
  const temperature = req.query.temperature ? String(req.query.temperature) : null;
  const stages = await Promise.all(
    LEAD_STAGES.map(async (stage) => {
      const where = and(eq(contacts.tenantId, tid(req)), isNull(contacts.archivedAt), eq(contacts.leadStage, stage), temperature ? eq(contacts.leadTemperature, temperature) : undefined);
      const [count] = await db.select({ n: sql<number>`count(*)::int` }).from(contacts).where(where);
      const items = await db
        .select({ id: contacts.id, firstName: contacts.firstName, lastName: contacts.lastName, company: contacts.company, phone: contacts.phoneE164, email: contacts.email, leadScore: contacts.leadScore, leadTemperature: contacts.leadTemperature, lastCalledAt: contacts.lastCalledAt, tags: contacts.tags, updatedAt: contacts.updatedAt })
        .from(contacts)
        .where(where)
        .orderBy(sql`${contacts.leadScore} desc nulls last`, desc(contacts.updatedAt))
        .limit(perStage);
      return { stage, count: count?.n ?? 0, items };
    }),
  );
  const [summary] = await db
    .select({
      hot: sql<number>`count(*) filter (where ${contacts.leadTemperature} = 'hot')::int`,
      warm: sql<number>`count(*) filter (where ${contacts.leadTemperature} = 'warm')::int`,
      cold: sql<number>`count(*) filter (where ${contacts.leadTemperature} = 'cold')::int`,
      avgScore: sql<number>`coalesce(avg(${contacts.leadScore}), 0)::int`,
    })
    .from(contacts)
    .where(and(eq(contacts.tenantId, tid(req)), isNull(contacts.archivedAt)));
  res.json({ stages, summary });
});

leadsRouter.post('/leads/:id/stage', requirePermission('leads.manage'), async (req, res) => {
  const stage = String((req.body as any)?.stage ?? '');
  if (!(LEAD_STAGES as readonly string[]).includes(stage)) throw badRequest('Unknown stage');
  const [c] = await db.update(contacts).set({ leadStage: stage, updatedAt: new Date() }).where(and(eq(contacts.id, String(req.params.id)), eq(contacts.tenantId, tid(req)))).returning();
  if (!c) throw notFound('Lead');
  await emitEvent(tid(req), 'contact.updated', { contactId: c.id, change: 'lead_stage', stage, contact: { id: c.id, phone: c.phoneE164, leadStage: stage, tags: c.tags } });
  await audit(req, 'leads.stage_changed', { type: 'contact', id: c.id }, { stage });
  res.json(c);
});

// ---- Appointments
leadsRouter.get('/appointments', requirePermission('leads.view'), async (req, res) => {
  const from = req.query.from ? new Date(String(req.query.from)) : new Date(Date.now() - 7 * 86_400_000);
  const to = req.query.to ? new Date(String(req.query.to)) : new Date(Date.now() + 60 * 86_400_000);
  const items = await db
    .select({ appointment: appointments, firstName: contacts.firstName, lastName: contacts.lastName, phone: contacts.phoneE164, company: contacts.company })
    .from(appointments)
    .innerJoin(contacts, eq(contacts.id, appointments.contactId))
    .where(and(eq(appointments.tenantId, tid(req)), gte(appointments.startsAt, from), lte(appointments.startsAt, to)))
    .orderBy(asc(appointments.startsAt));
  res.json({ items: items.map((i) => ({ ...i.appointment, contact: { firstName: i.firstName, lastName: i.lastName, phone: i.phone, company: i.company } })) });
});

/** Booking rules for a manual booking: the agent's rules when an agent is given, else overlap-only. */
async function rulesFor(tenantId: string, agentId: string | null | undefined, durationMin: number) {
  const [t] = await db.select({ timezone: tenants.timezone }).from(tenants).where(eq(tenants.id, tenantId));
  if (!agentId) return { rules: manualRules(t?.timezone ?? 'UTC', durationMin), agentId: null };
  const [ag] = await db.select({ id: agents.id, config: agents.config, timezone: agents.timezone }).from(agents).where(and(eq(agents.id, agentId), eq(agents.tenantId, tenantId)));
  if (!ag) throw badRequest('Select one of your agents');
  return { rules: resolveRules((ag.config as Record<string, unknown> | null)?.booking, ag.timezone ?? t?.timezone ?? 'UTC'), agentId: ag.id };
}

const actor = (req: Parameters<typeof tid>[0]) => (req.auth?.userId ? `user:${req.auth.userId}` : 'api');

function slotConflict(r: WriteFailure, timeZone: string) {
  const alternatives = r.alternatives.map((d) => ({ startsAt: d.toISOString(), label: formatSlot(d, timeZone) }));
  const msg = `${r.message.replace(/\.$/, '')}${alternatives.length ? `. Nearest free times: ${alternatives.map((a) => a.label).join('; ')}.` : '.'} Pass "force": true to book anyway.`;
  return conflict(msg, { reason: r.reason as SlotConflictDetails['reason'], alternatives } satisfies SlotConflictDetails);
}

/** Free slots for manual booking (optionally with an agent's booking rules). */
leadsRouter.get('/appointments/availability', requirePermission('leads.view'), async (req, res) => {
  const q = parse(availabilityQuerySchema, req.query);
  const { rules, agentId } = await rulesFor(tid(req), q.agentId, q.durationMin ?? 30);
  const from = q.from ? new Date(q.from) : new Date();
  const slots = await findSlots(tid(req), rules, { agentId, from, days: q.days, count: q.limit, durationMin: q.durationMin ?? rules.durationMin });
  res.json({ timezone: rules.timezone, durationMin: q.durationMin ?? rules.durationMin, slots: slots.map((d) => ({ startsAt: d.toISOString(), label: formatSlot(d, rules.timezone) })) });
});

leadsRouter.get('/appointments/:id', requirePermission('leads.view'), async (req, res) => {
  const [row] = await db
    .select({ a: appointments, firstName: contacts.firstName, lastName: contacts.lastName, phone: contacts.phoneE164 })
    .from(appointments)
    .innerJoin(contacts, eq(contacts.id, appointments.contactId))
    .where(and(eq(appointments.id, String(req.params.id)), eq(appointments.tenantId, tid(req))));
  if (!row) throw notFound('Appointment');
  res.json({ ...row.a, contact: { firstName: row.firstName, lastName: row.lastName, phone: row.phone } });
});

leadsRouter.post('/appointments', requirePermission('leads.manage'), async (req, res) => {
  const input = parse(createAppointmentSchema, req.body);
  const [c] = await db.select().from(contacts).where(and(eq(contacts.id, input.contactId), eq(contacts.tenantId, tid(req))));
  if (!c) throw badRequest('Select one of your contacts');
  const { rules, agentId } = await rulesFor(tid(req), input.agentId, input.durationMin);
  const r = await bookAppointment({
    tenantId: tid(req),
    contactId: c.id,
    startsAt: new Date(input.startsAt),
    title: input.title,
    notes: input.notes,
    durationMin: input.durationMin,
    agentId,
    rules,
    by: actor(req),
    source: 'manual',
    force: input.force === true,
  });
  if (!r.ok) throw slotConflict(r, rules.timezone);
  const a = r.appointment;
  await db.update(contacts).set({ leadStage: 'appointment', updatedAt: new Date() }).where(eq(contacts.id, c.id));
  await audit(req, 'appointments.created', { type: 'appointment', id: a.id }, { startsAt: a.startsAt.toISOString(), ...(input.force ? { forced: true } : {}) });
  res.status(201).json(a);
});

leadsRouter.patch('/appointments/:id', requirePermission('leads.manage'), async (req, res) => {
  const input = parse(updateAppointmentSchema, req.body);
  const [before] = await db.select().from(appointments).where(and(eq(appointments.id, String(req.params.id)), eq(appointments.tenantId, tid(req))));
  if (!before) throw notFound('Appointment');
  const by = actor(req);
  const force = input.force === true;
  const { rules, agentId } = await rulesFor(tid(req), before.agentId, input.durationMin ?? before.durationMin);
  const newStart = input.startsAt ? new Date(input.startsAt) : null;
  const moved = (newStart && newStart.getTime() !== before.startsAt.getTime()) || (input.durationMin !== undefined && input.durationMin !== before.durationMin);

  // ---- cancel
  if (input.status === 'cancelled' && before.status !== 'cancelled') {
    if (input.notes !== undefined) await db.update(appointments).set({ notes: input.notes }).where(eq(appointments.id, before.id));
    const r = await cancelAppointment({ tenantId: tid(req), appointmentId: before.id, reason: input.cancelReason ?? null, by, source: 'manual' });
    if (!r.ok) throw badRequest(r.message);
    await audit(req, 'appointments.cancelled', { type: 'appointment', id: before.id }, { reason: input.cancelReason ?? null });
    return res.json(r.appointment);
  }

  // ---- restore a cancelled appointment (the slot must still be free)
  const restoring = input.status === 'scheduled' && before.status !== 'scheduled';
  if (restoring && !force) {
    const start = newStart ?? before.startsAt;
    const c = await checkSlot(tid(req), { ...rules, enforceWindow: false }, start, { agentId, excludeId: before.id, durationMin: input.durationMin ?? before.durationMin });
    if (!c.ok) throw slotConflict({ ok: false, reason: c.issue!, message: `That time ${ISSUE_TEXT[c.issue!]}.`, alternatives: c.alternatives }, rules.timezone);
  }

  // ---- reschedule (availability enforced unless force)
  if (moved && (before.status === 'scheduled' || restoring)) {
    if (restoring) await db.update(appointments).set({ status: 'scheduled', cancelledAt: null, history: [...(before.history ?? []), historyEntry('restored', by)] }).where(eq(appointments.id, before.id));
    const r = await rescheduleAppointment({
      tenantId: tid(req),
      appointmentId: before.id,
      startsAt: newStart ?? before.startsAt,
      durationMin: input.durationMin ?? before.durationMin,
      rules: { ...rules, durationMin: input.durationMin ?? before.durationMin },
      agentId,
      by,
      source: 'manual',
      force,
      patch: input.notes !== undefined ? { notes: input.notes } : undefined,
    });
    if (!r.ok) {
      if (restoring) await db.update(appointments).set({ status: before.status, cancelledAt: before.cancelledAt, history: before.history }).where(eq(appointments.id, before.id));
      if (r.reason === 'not_found' || r.reason === 'not_scheduled') throw badRequest(r.message);
      throw slotConflict(r, rules.timezone);
    }
    await audit(req, 'appointments.rescheduled', { type: 'appointment', id: before.id }, { from: before.startsAt.toISOString(), to: r.appointment.startsAt.toISOString(), ...(force ? { forced: true } : {}) });
    return res.json(r.appointment);
  }

  // ---- other field / status changes
  const history = [...(before.history ?? [])];
  if (input.status && input.status !== before.status) history.push(historyEntry(restoring ? 'restored' : 'updated', by, { reason: `status: ${before.status} → ${input.status}` }));
  const [a] = await db
    .update(appointments)
    .set({
      ...(input.status ? { status: input.status } : {}),
      ...(restoring ? { cancelledAt: null } : {}),
      ...(newStart ? { startsAt: newStart } : {}),
      ...(input.notes !== undefined ? { notes: input.notes } : {}),
      history: history.slice(-50),
      updatedAt: new Date(),
    })
    .where(and(eq(appointments.id, String(req.params.id)), eq(appointments.tenantId, tid(req))))
    .returning();
  if (!a) throw notFound('Appointment');
  if (input.status === 'completed') await db.update(contacts).set({ leadStage: 'converted', updatedAt: new Date() }).where(and(eq(contacts.id, a.contactId), eq(contacts.leadStage, 'appointment')));
  const changes: Record<string, { from: unknown; to: unknown }> = {};
  if (before.status !== a.status) changes.status = { from: before.status, to: a.status };
  if (before.startsAt.getTime() !== a.startsAt.getTime()) changes.startsAt = { from: before.startsAt.toISOString(), to: a.startsAt.toISOString() };
  if (before.notes !== a.notes) changes.notes = { from: before.notes, to: a.notes };
  if (Object.keys(changes).length) {
    const [c] = await db.select().from(contacts).where(eq(contacts.id, a.contactId));
    await emitEvent(tid(req), 'appointment.updated', { appointmentId: a.id, contactId: a.contactId, source: 'manual', changes, appointment: apptPayload(a), contact: c ? contactPayload(c) : null });
    await audit(req, 'appointments.updated', { type: 'appointment', id: a.id }, { changes: Object.keys(changes) });
  }
  res.json(a);
});

// ---- Tasks
leadsRouter.get('/tasks', requirePermission('leads.view'), async (req, res) => {
  const status = String(req.query.status ?? 'open');
  const items = await db
    .select({ task: tasks, firstName: contacts.firstName, lastName: contacts.lastName, phone: contacts.phoneE164, assignee: users.name })
    .from(tasks)
    .leftJoin(contacts, eq(contacts.id, tasks.contactId))
    .leftJoin(users, eq(users.id, tasks.assigneeId))
    .where(and(eq(tasks.tenantId, tid(req)), status === 'all' ? undefined : eq(tasks.status, status)))
    .orderBy(sql`${tasks.dueAt} asc nulls last`)
    .limit(200);
  res.json({ items: items.map((i) => ({ ...i.task, contact: i.firstName !== null ? { firstName: i.firstName, lastName: i.lastName, phone: i.phone } : null, assignee: i.assignee })) });
});

leadsRouter.post('/tasks', requirePermission('leads.manage'), async (req, res) => {
  const input = parse(createTaskSchema, req.body);
  const [c] = await db.select({ id: contacts.id }).from(contacts).where(and(eq(contacts.id, input.contactId), eq(contacts.tenantId, tid(req))));
  if (!c) throw badRequest('Select one of your contacts');
  const [t] = await db.insert(tasks).values({ tenantId: tid(req), contactId: c.id, title: input.title, type: input.type, dueAt: input.dueAt ? new Date(input.dueAt) : null, assigneeId: req.auth!.userId }).returning();
  res.status(201).json(t);
});

leadsRouter.patch('/tasks/:id', requirePermission('leads.manage'), async (req, res) => {
  const input = parse(updateTaskSchema, req.body);
  const [t] = await db
    .update(tasks)
    .set({ ...(input.status ? { status: input.status } : {}), ...(input.title ? { title: input.title } : {}), ...(input.dueAt !== undefined ? { dueAt: input.dueAt ? new Date(input.dueAt) : null } : {}), updatedAt: new Date() })
    .where(and(eq(tasks.id, String(req.params.id)), eq(tasks.tenantId, tid(req))))
    .returning();
  if (!t) throw notFound('Task');
  res.json(t);
});
