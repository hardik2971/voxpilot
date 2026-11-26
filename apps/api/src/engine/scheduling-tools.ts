/**
 * Agent scheduling tools — one implementation shared by every runtime (pipeline prompt agents, flow
 * tool nodes, OpenAI Realtime / ElevenLabs function calls, the website widget and the test console):
 *   check_availability · book_appointment · find_appointments · reschedule_appointment · cancel_appointment
 *
 * Caller isolation: appointments are only ever looked up by the call's own contact (call.contactId, or
 * the caller's phone number within the tenant). Ids passed by a model are ignored unless they belong
 * to that contact.
 */
import { and, desc, eq, ne } from 'drizzle-orm';
import type { AgentConfig, SchedulingTool } from '@voxpilot/shared';
import { db } from '../db/client';
import { appointments, calls, contacts } from '../db/schema';
import { logger } from '../lib/logger';
import {
  ISSUE_TEXT,
  bookAppointment,
  cancelAppointment,
  checkSlot,
  findSlots,
  formatSlot,
  joinOr,
  parseWhen,
  rescheduleAppointment,
  resolveRules,
  upcomingAppointments,
  type Appointment,
  type ResolvedRules,
} from '../services/scheduling';

export interface SchedulingEnv {
  tenantId: string;
  agentId: string | null;
  config: AgentConfig;
  /** Agent timezone (booking rules may override it). */
  timezone: string;
  callId: string | null;
  contactId: string | null;
  campaignId?: string | null;
  contactName?: { firstName?: string | null; lastName?: string | null } | null;
  /** Test console / test calls: availability is real, nothing is written. */
  dryRun: boolean;
  now?: Date;
}

export interface SlotView {
  startsAt: string;
  label: string;
}

export type SchedulingStatus = 'available' | 'unavailable' | 'booked' | 'rescheduled' | 'cancelled' | 'found' | 'not_found' | 'need_time' | 'disabled' | 'invalid' | 'error';

export interface SchedulingToolResult {
  tool: SchedulingTool;
  ok: boolean;
  status: SchedulingStatus;
  /** Speakable sentence for the caller (also returned to realtime models as guidance). */
  message: string;
  slot?: SlotView;
  alternatives?: SlotView[];
  appointment?: { id: string; startsAt: string; label: string; status: string };
  appointments?: { id: string; startsAt: string; label: string }[];
  previous?: SlotView;
  /** Nothing was written (test console / no contact on the call). */
  simulated?: boolean;
}

export interface SchedulingArgs {
  when?: string | null;
  appointmentId?: string | null;
  reason?: string | null;
  notes?: string | null;
}

/** Small, log-friendly view of a tool result for conversation meta. */
export function compactScheduling(r: SchedulingToolResult) {
  return { tool: r.tool, status: r.status, ...(r.slot ? { slot: r.slot.label } : {}), ...(r.previous ? { previous: r.previous.label } : {}), ...(r.alternatives?.length ? { alternatives: r.alternatives.map((a) => a.label) } : {}), ...(r.appointment ? { appointmentId: r.appointment.id } : {}), ...(r.simulated ? { simulated: true } : {}) };
}

export const schedulingEnabled = (config: Pick<AgentConfig, 'tools'>) => config.tools.includes('book_appointment');

/** Map an action name / function name onto a scheduling tool. */
export function asSchedulingTool(name: string | null | undefined): SchedulingTool | null {
  switch (name) {
    case 'check_availability':
    case 'book_appointment':
    case 'find_appointments':
    case 'reschedule_appointment':
    case 'cancel_appointment':
      return name;
    default:
      return null;
  }
}

/** Resolve the caller's contact for a call: call.contactId, else a contact with the caller's number. */
export async function callSchedulingContext(callId: string | null | undefined): Promise<{ contactId: string | null; campaignId: string | null; isTest: boolean; contactName: SchedulingEnv['contactName'] }> {
  if (!callId) return { contactId: null, campaignId: null, isTest: true, contactName: null };
  const [call] = await db.select({ tenantId: calls.tenantId, contactId: calls.contactId, campaignId: calls.campaignId, isTest: calls.isTest, direction: calls.direction, fromNumber: calls.fromNumber, toNumber: calls.toNumber }).from(calls).where(eq(calls.id, callId));
  if (!call) return { contactId: null, campaignId: null, isTest: true, contactName: null };
  let contactId = call.contactId;
  if (!contactId) {
    const phone = call.direction === 'inbound' ? call.fromNumber : call.toNumber;
    if (phone) {
      const [c] = await db.select({ id: contacts.id }).from(contacts).where(and(eq(contacts.tenantId, call.tenantId), eq(contacts.phoneE164, phone))).limit(1);
      contactId = c?.id ?? null;
    }
  }
  let contactName: SchedulingEnv['contactName'] = null;
  if (contactId) {
    const [c] = await db.select({ firstName: contacts.firstName, lastName: contacts.lastName }).from(contacts).where(and(eq(contacts.id, contactId), eq(contacts.tenantId, call.tenantId)));
    contactName = c ?? null;
  }
  return { contactId, campaignId: call.campaignId, isTest: call.isTest, contactName };
}

/** Scheduling environment for an agent turn (callId absent = test console dry run). */
export async function schedulingEnvFor(agent: { id: string; tenantId: string; config: AgentConfig; timezone?: string }, callId?: string | null): Promise<SchedulingEnv> {
  const c = await callSchedulingContext(callId);
  return { tenantId: agent.tenantId, agentId: agent.id, config: agent.config, timezone: agent.timezone ?? 'UTC', callId: callId ?? null, contactId: c.contactId, campaignId: c.campaignId, contactName: c.contactName, dryRun: !callId || c.isTest };
}

const view = (d: Date, rules: ResolvedRules): SlotView => ({ startsAt: d.toISOString(), label: formatSlot(d, rules.timezone) });
const offer = (alts: SlotView[]) => (alts.length ? ` The closest times I have are ${joinOr(alts.map((a) => a.label))}. Which would work best?` : ' I could not find another free time soon — would you like a team member to call you back to arrange one?');

function titleFor(env: SchedulingEnv, rules: ResolvedRules): string {
  const first = env.contactName?.firstName ?? '';
  const last = env.contactName?.lastName ?? '';
  const t = rules.title.trim();
  if (t) return t.replace(/\{\{\s*first_name\s*\}\}/gi, first).replace(/\{\{\s*last_name\s*\}\}/gi, last).trim() || 'Appointment';
  return `Consultation with ${`${first} ${last}`.trim() || 'contact'}`;
}

/** Pick the target appointment: the given id when it is the caller's own, else the next upcoming one. */
async function targetAppointment(env: SchedulingEnv, id: string | null | undefined, now: Date): Promise<{ target: Appointment | null; all: Appointment[] }> {
  if (!env.contactId) return { target: null, all: [] };
  const all = await upcomingAppointments(env.tenantId, env.contactId, 5, now);
  const target = (id && all.find((a) => a.id === id)) || all[0] || null;
  return { target, all };
}

/** Resolve a requested time: explicit time as-is; a day / period → the first free slot inside it. */
async function resolveRequested(env: SchedulingEnv, rules: ResolvedRules, when: string | null | undefined, now: Date, excludeId?: string | null): Promise<{ start: Date | null; alternatives: Date[]; parsed: ReturnType<typeof parseWhen> }> {
  const parsed = parseWhen(when, rules.timezone, now);
  if (!parsed) return { start: null, alternatives: [], parsed };
  if (parsed.explicitTime) return { start: parsed.date, alternatives: [], parsed };
  const slots = await findSlots(env.tenantId, rules, { agentId: env.agentId, excludeId, from: parsed.date, days: 1, window: parsed.window, count: 3, now });
  if (slots.length) return { start: slots[0]!, alternatives: slots, parsed };
  const near = await findSlots(env.tenantId, rules, { agentId: env.agentId, excludeId, near: parsed.date, count: 3, now });
  return { start: null, alternatives: near, parsed };
}

export async function runSchedulingTool(tool: SchedulingTool, args: SchedulingArgs, env: SchedulingEnv): Promise<SchedulingToolResult> {
  try {
    return await run(tool, args, env);
  } catch (err) {
    logger.warn({ err: (err as Error).message, tool, tenantId: env.tenantId }, 'scheduling tool failed');
    return { tool, ok: false, status: 'error', message: "I'm sorry, I couldn't reach the calendar just now. A team member will follow up to confirm a time." };
  }
}

async function run(tool: SchedulingTool, args: SchedulingArgs, env: SchedulingEnv): Promise<SchedulingToolResult> {
  const now = env.now ?? new Date();
  const rules = resolveRules(env.config.booking, env.timezone);
  if (!schedulingEnabled(env.config)) return { tool, ok: false, status: 'disabled', message: "I'm not able to manage appointments on this line, but I can have a team member follow up." };
  const when = args.when?.toString().slice(0, 200) ?? null;

  switch (tool) {
    case 'check_availability': {
      const parsed = parseWhen(when, rules.timezone, now);
      if (parsed?.explicitTime) {
        const c = await checkSlot(env.tenantId, rules, parsed.date, { agentId: env.agentId, now });
        const slot = view(parsed.date, rules);
        if (c.ok) {
          const alts = (await findSlots(env.tenantId, rules, { agentId: env.agentId, near: parsed.date, count: 3, now })).map((d) => view(d, rules));
          return { tool, ok: true, status: 'available', slot, alternatives: alts, message: `Yes, ${slot.label} is available. Shall I book it for you?` };
        }
        const alts = c.alternatives.map((d) => view(d, rules));
        return { tool, ok: true, status: 'unavailable', slot, alternatives: alts, message: `${slot.label} ${ISSUE_TEXT[c.issue!]}.${offer(alts)}` };
      }
      const slots = parsed
        ? await findSlots(env.tenantId, rules, { agentId: env.agentId, from: parsed.date, days: parsed.explicitDay ? 1 : undefined, window: parsed.window, count: 3, now })
        : await findSlots(env.tenantId, rules, { agentId: env.agentId, count: 3, now });
      const fallback = !slots.length && parsed ? await findSlots(env.tenantId, rules, { agentId: env.agentId, near: parsed.date, count: 3, now }) : [];
      const alts = (slots.length ? slots : fallback).map((d) => view(d, rules));
      if (!alts.length) return { tool, ok: true, status: 'unavailable', alternatives: [], message: "I don't have any free times in the next few weeks. Would you like a team member to call you back to arrange one?" };
      return {
        tool,
        ok: true,
        status: slots.length ? 'available' : 'unavailable',
        alternatives: alts,
        message: slots.length ? `I have ${joinOr(alts.map((a) => a.label))} available. Which works best for you?` : `That day is fully booked.${offer(alts)}`,
      };
    }

    case 'book_appointment': {
      // A second booking in the same call moves the first one instead of creating a duplicate.
      if (env.callId && env.contactId && !env.dryRun) {
        const [mine] = await db
          .select({ id: appointments.id })
          .from(appointments)
          .where(and(eq(appointments.tenantId, env.tenantId), eq(appointments.callId, env.callId), eq(appointments.contactId, env.contactId), eq(appointments.status, 'scheduled')))
          .orderBy(desc(appointments.createdAt))
          .limit(1);
        if (mine) {
          const r = await run('reschedule_appointment', { ...args, appointmentId: mine.id, reason: args.reason ?? 'Changed during the same call' }, env);
          if (r.status === 'rescheduled') return { ...r, tool, status: 'booked', message: `No problem — I've changed your booking to ${r.slot!.label}. You'll receive a confirmation shortly.` };
          if (r.status !== 'need_time') return { ...r, tool };
        }
      }
      const req = await resolveRequested(env, rules, when, now);
      if (!req.start) {
        const alts = (req.alternatives.length ? req.alternatives : await findSlots(env.tenantId, rules, { agentId: env.agentId, count: 3, now })).map((d) => view(d, rules));
        if (!req.parsed) return { tool, ok: false, status: 'invalid', alternatives: alts, message: alts.length ? `What day and time would suit you? For example, I have ${joinOr(alts.map((a) => a.label))}.` : 'What day and time would suit you best?' };
        return { tool, ok: false, status: 'unavailable', alternatives: alts, message: `I'm sorry, that day is fully booked.${offer(alts)}` };
      }
      const slot = view(req.start, rules);
      if (env.dryRun || !env.contactId) {
        const c = await checkSlot(env.tenantId, rules, req.start, { agentId: env.agentId, now });
        if (!c.ok) {
          const alts = c.alternatives.map((d) => view(d, rules));
          return { tool, ok: false, status: 'unavailable', slot, alternatives: alts, simulated: true, message: `I'm sorry, ${slot.label} ${ISSUE_TEXT[c.issue!]}.${offer(alts)}` };
        }
        // Live conversation without a known contact (e.g. anonymous website visitor): nothing to book against yet.
        if (!env.dryRun) return { tool, ok: true, status: 'available', slot, message: `${slot.label} is available. Could you share your name and phone number so a team member can confirm it for you?` };
        return { tool, ok: true, status: 'booked', slot, simulated: true, message: `You're all set for ${slot.label}. You'll receive a confirmation shortly.` };
      }
      const r = await bookAppointment({
        tenantId: env.tenantId,
        contactId: env.contactId,
        startsAt: req.start,
        title: titleFor(env, rules),
        notes: args.notes ?? '',
        agentId: env.agentId,
        callId: env.callId,
        campaignId: env.campaignId ?? null,
        rules,
        by: env.agentId ? `agent:${env.agentId}` : 'agent',
        source: 'agent',
        now,
      });
      if (!r.ok) {
        const alts = r.alternatives.map((d) => view(d, rules));
        return { tool, ok: false, status: 'unavailable', slot, alternatives: alts, message: `I'm sorry, ${slot.label} ${ISSUE_TEXT[r.reason as keyof typeof ISSUE_TEXT] ?? 'is not available'}.${offer(alts)}` };
      }
      return { tool, ok: true, status: 'booked', slot, appointment: { id: r.appointment.id, startsAt: slot.startsAt, label: slot.label, status: r.appointment.status }, message: `You're all set for ${slot.label}. You'll receive a confirmation shortly.` };
    }

    case 'find_appointments': {
      if (!env.contactId) return { tool, ok: true, status: 'not_found', appointments: [], simulated: env.dryRun, message: env.dryRun ? "(Test console) On a live call I'd look up the caller's upcoming appointments by their phone number." : "I couldn't find any upcoming appointments under this number." };
      const all = await upcomingAppointments(env.tenantId, env.contactId, 5, now);
      const list = all.map((a) => ({ id: a.id, startsAt: a.startsAt.toISOString(), label: formatSlot(a.startsAt, rules.timezone) }));
      if (!list.length) return { tool, ok: true, status: 'not_found', appointments: [], message: "I don't see any upcoming appointments under your number." };
      return { tool, ok: true, status: 'found', appointments: list, message: list.length === 1 ? `I can see your appointment on ${list[0]!.label}.` : `I can see ${list.length} upcoming appointments: ${joinOr(list.map((l) => l.label))}.` };
    }

    case 'reschedule_appointment': {
      if (!rules.allowReschedule) return { tool, ok: false, status: 'disabled', message: "I'm not able to change appointments myself, but I can have a team member call you back to arrange a new time." };
      if (!env.contactId && env.dryRun) {
        const req = await resolveRequested(env, rules, when, now);
        if (!req.start) return { tool, ok: false, status: 'need_time', simulated: true, message: '(Test console) What day and time would suit you better?' };
        const c = await checkSlot(env.tenantId, rules, req.start, { agentId: env.agentId, now });
        const slot = view(req.start, rules);
        if (!c.ok) {
          const alts = c.alternatives.map((d) => view(d, rules));
          return { tool, ok: false, status: 'unavailable', slot, alternatives: alts, simulated: true, message: `I'm sorry, ${slot.label} ${ISSUE_TEXT[c.issue!]}, so I can't move your appointment there.${offer(alts)}` };
        }
        return { tool, ok: true, status: 'rescheduled', slot, simulated: true, message: `Done — I've moved your appointment to ${slot.label}. (Test console: nothing was changed.)` };
      }
      const { target } = await targetAppointment(env, args.appointmentId, now);
      if (!target) return { tool, ok: false, status: 'not_found', message: "I couldn't find an upcoming appointment under your number. Would you like to book a new one?" };
      const previous = view(target.startsAt, rules);
      const req = await resolveRequested(env, rules, when, now, target.id);
      if (!req.parsed) return { tool, ok: true, status: 'need_time', previous, appointment: { id: target.id, startsAt: previous.startsAt, label: previous.label, status: target.status }, message: `I can see your appointment on ${previous.label}. What day and time would suit you better?` };
      if (!req.start) {
        const alts = req.alternatives.map((d) => view(d, rules));
        return { tool, ok: false, status: 'unavailable', previous, alternatives: alts, message: `I'm sorry, that day is fully booked, so I can't move your appointment there.${offer(alts)}` };
      }
      const slot = view(req.start, rules);
      if (env.dryRun) {
        const c = await checkSlot(env.tenantId, rules, req.start, { agentId: env.agentId, excludeId: target.id, now });
        if (!c.ok) {
          const alts = c.alternatives.map((d) => view(d, rules));
          return { tool, ok: false, status: 'unavailable', slot, previous, alternatives: alts, simulated: true, message: `I'm sorry, ${slot.label} ${ISSUE_TEXT[c.issue!]}, so I can't move your appointment there.${offer(alts)}` };
        }
        return { tool, ok: true, status: 'rescheduled', slot, previous, simulated: true, message: `Done — I've moved your appointment from ${previous.label} to ${slot.label}.` };
      }
      const r = await rescheduleAppointment({
        tenantId: env.tenantId,
        appointmentId: target.id,
        contactId: env.contactId,
        startsAt: req.start,
        rules,
        agentId: env.agentId,
        by: env.agentId ? `agent:${env.agentId}` : 'agent',
        source: 'agent',
        reason: args.reason ?? null,
        callId: env.callId,
        now,
      });
      if (!r.ok) {
        const alts = r.alternatives.map((d) => view(d, rules));
        return { tool, ok: false, status: r.reason === 'not_found' || r.reason === 'not_scheduled' ? 'not_found' : 'unavailable', slot, previous, alternatives: alts, message: r.reason === 'not_found' || r.reason === 'not_scheduled' ? "I couldn't find that appointment anymore." : `I'm sorry, ${slot.label} ${ISSUE_TEXT[r.reason as keyof typeof ISSUE_TEXT] ?? 'is not available'}, so I can't move your appointment there.${offer(alts)}` };
      }
      return { tool, ok: true, status: 'rescheduled', slot, previous, appointment: { id: r.appointment.id, startsAt: slot.startsAt, label: slot.label, status: r.appointment.status }, message: `Done — I've moved your appointment from ${previous.label} to ${slot.label}. You'll receive an updated confirmation.` };
    }

    case 'cancel_appointment': {
      if (!rules.allowCancel) return { tool, ok: false, status: 'disabled', message: "I'm not able to cancel appointments myself, but I'll make sure a team member gets back to you about it." };
      if (!env.contactId && env.dryRun) return { tool, ok: true, status: 'cancelled', simulated: true, message: "I've cancelled your appointment. (Test console: nothing was changed.)" };
      const { target } = await targetAppointment(env, args.appointmentId, now);
      if (!target) return { tool, ok: false, status: 'not_found', message: "I couldn't find an upcoming appointment under your number." };
      const previous = view(target.startsAt, rules);
      if (env.dryRun) return { tool, ok: true, status: 'cancelled', previous, simulated: true, message: `I've cancelled your appointment on ${previous.label}.` };
      const r = await cancelAppointment({ tenantId: env.tenantId, appointmentId: target.id, contactId: env.contactId, reason: args.reason ?? null, by: env.agentId ? `agent:${env.agentId}` : 'agent', source: 'agent', callId: env.callId });
      if (!r.ok) return { tool, ok: false, status: 'not_found', message: "I couldn't find that appointment anymore." };
      return { tool, ok: true, status: 'cancelled', previous, appointment: { id: r.appointment.id, startsAt: previous.startsAt, label: previous.label, status: 'cancelled' }, message: `I've cancelled your appointment on ${previous.label}. Would you like to book a new time instead?` };
    }
  }
}

/**
 * Prompt context for LLM agents: the caller's upcoming appointments and the next free slots, so the model
 * proposes times that are actually available.
 */
export async function schedulingPromptContext(env: SchedulingEnv): Promise<string> {
  if (!schedulingEnabled(env.config)) return '';
  const rules = resolveRules(env.config.booking, env.timezone);
  const now = env.now ?? new Date();
  const [free, mine] = await Promise.all([
    findSlots(env.tenantId, rules, { agentId: env.agentId, count: 4, now }).catch(() => []),
    env.contactId ? upcomingAppointments(env.tenantId, env.contactId, 3, now) : Promise.resolve([] as Appointment[]),
  ]);
  const lines = [`\nSCHEDULING (times in ${rules.timezone}; appointments last ${rules.durationMin} minutes):`];
  lines.push(free.length ? `- Next free slots: ${free.map((d) => formatSlot(d, rules.timezone)).join('; ')}.` : '- No free slots were found in the booking window.');
  if (mine.length) lines.push(`- This caller's upcoming appointments: ${mine.map((a) => formatSlot(a.startsAt, rules.timezone)).join('; ')}.`);
  return lines.join('\n');
}

/** Ids of contacts other than `contactId` can never be matched — exported for tests. */
export async function contactOwnsAppointment(tenantId: string, contactId: string, appointmentId: string): Promise<boolean> {
  const [a] = await db.select({ id: appointments.id }).from(appointments).where(and(eq(appointments.id, appointmentId), eq(appointments.tenantId, tenantId), eq(appointments.contactId, contactId), ne(appointments.status, 'cancelled')));
  return !!a;
}
