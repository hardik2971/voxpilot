/**
 * Forms: validation/coercion, submission, routing and the `form.submitted` event.
 *
 * CONTRACT (owned by the Forms + Google workstream). Other features (flows, widget) call
 * `submitForm` and `getFormForAgent`; keep these signatures stable.
 */
import { and, eq, sql } from 'drizzle-orm';
import { formRoutingSchema, LEAD_STAGES, type FormRouting } from '@voxpilot/shared';
import { db } from '../db/client';
import { calls, contacts, formSubmissions, forms, tasks, tenants } from '../db/schema';
import { badRequest, notFound, unprocessable } from '../lib/errors';
import { logger } from '../lib/logger';
import { normalizePhone } from '../lib/phone';
import { sendEmail } from './email';
import { emitEvent } from './events';

export interface SubmitFormInput {
  tenantId: string;
  formId: string;
  data: Record<string, unknown>;
  source: 'call' | 'widget' | 'api' | 'manual' | 'flow';
  callId?: string | null;
  contactId?: string | null;
  agentId?: string | null;
  nodeId?: string | null;
  createdBy?: string | null;
}
export interface SubmitFormResult {
  submissionId: string;
  successMessage: string;
  transferNumber: string | null;
}

export type FormFieldDef = { key: string; label: string; type: string; required: boolean; options?: string[]; prompt?: string };
export type FieldError = { field: string; message: string };

const EMAIL_RE = /^[^\s@<>()]{1,64}@[^\s@<>()]{1,190}\.[a-z]{2,24}$/i;
const TRUE_WORDS = new Set(['true', 'yes', 'y', '1', 'yeah', 'yep', 'sure', 'correct', 'si', 'oui', 'on']);
const FALSE_WORDS = new Set(['false', 'no', 'n', '0', 'nope', 'nah', 'off', 'non']);

function isEmpty(v: unknown) {
  return v === undefined || v === null || (typeof v === 'string' && v.trim() === '');
}

/** Coerces one raw value to the field type. Returns `{ value }` or `{ error }`. */
export function coerceFieldValue(field: FormFieldDef, raw: unknown, defaultCountry = 'US'): { value: string | number | boolean } | { error: string } {
  const s = typeof raw === 'string' ? raw.trim() : raw;
  switch (field.type) {
    case 'number': {
      const n = typeof s === 'number' ? s : Number(String(s).replace(/[,$€£₹\s]/g, ''));
      return Number.isFinite(n) ? { value: n } : { error: `${field.label} must be a number` };
    }
    case 'boolean': {
      if (typeof s === 'boolean') return { value: s };
      const w = String(s).toLowerCase();
      if (TRUE_WORDS.has(w)) return { value: true };
      if (FALSE_WORDS.has(w)) return { value: false };
      return { error: `${field.label} must be yes or no` };
    }
    case 'email': {
      const e = String(s).toLowerCase();
      return EMAIL_RE.test(e) && e.length <= 254 ? { value: e } : { error: `${field.label} must be a valid email address` };
    }
    case 'phone': {
      const p = normalizePhone(String(s), defaultCountry);
      return p.ok ? { value: p.e164 } : { error: `${field.label}: ${p.reason}` };
    }
    case 'date': {
      const str = String(s);
      if (/^\d{4}-\d{2}-\d{2}$/.test(str) && !Number.isNaN(Date.parse(`${str}T00:00:00Z`))) return { value: str };
      const t = Date.parse(str);
      return Number.isNaN(t) ? { error: `${field.label} must be a date` } : { value: new Date(t).toISOString() };
    }
    case 'select': {
      const opts = (field.options ?? []).filter(Boolean);
      const hit = opts.find((o) => o.toLowerCase() === String(s).toLowerCase());
      return hit ? { value: hit } : { error: `${field.label} must be one of: ${opts.join(', ')}` };
    }
    case 'textarea':
      return { value: String(s).slice(0, 5000) };
    default:
      return { value: String(s).slice(0, 1000) };
  }
}

/** Validates a whole submission: unknown keys are dropped, required fields enforced, values typed. */
export function validateFormData(fields: FormFieldDef[], data: Record<string, unknown>, defaultCountry = 'US'): { data: Record<string, string | number | boolean | null>; errors: FieldError[] } {
  const out: Record<string, string | number | boolean | null> = {};
  const errors: FieldError[] = [];
  for (const f of fields) {
    const raw = data?.[f.key];
    if (isEmpty(raw)) {
      if (f.required) errors.push({ field: f.key, message: `${f.label} is required` });
      out[f.key] = null;
      continue;
    }
    const r = coerceFieldValue(f, raw, defaultCountry);
    if ('error' in r) errors.push({ field: f.key, message: r.error });
    else out[f.key] = r.value;
  }
  return { data: out, errors };
}

/** Minimal form definition for agents that ask form fields on a call. */
export async function getFormForAgent(tenantId: string, formId: string): Promise<{ id: string; name: string; fields: { key: string; label: string; type: string; required: boolean; options?: string[]; prompt?: string }[] } | null> {
  if (!/^[0-9a-f-]{36}$/i.test(formId)) return null;
  const [f] = await db
    .select({ id: forms.id, name: forms.name, fields: forms.fields })
    .from(forms)
    .where(and(eq(forms.id, formId), eq(forms.tenantId, tenantId), eq(forms.isActive, true)));
  if (!f) return null;
  return { id: f.id, name: f.name, fields: f.fields.map((x) => ({ key: x.key, label: x.label, type: x.type, required: !!x.required, ...(x.options?.length ? { options: x.options } : {}), prompt: x.prompt || x.label })) };
}

export function routingOf(settings: unknown): FormRouting {
  const r = formRoutingSchema.safeParse(settings ?? {});
  return r.success ? r.data : formRoutingSchema.parse({});
}

const escapeHtml = (s: string) => s.replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[c]!);

export async function submitForm(input: SubmitFormInput): Promise<SubmitFormResult> {
  const { tenantId } = input;
  const [form] = await db.select().from(forms).where(and(eq(forms.id, input.formId), eq(forms.tenantId, tenantId)));
  if (!form) throw notFound('Form');
  if (!form.isActive) throw unprocessable('This form is inactive and does not accept submissions.');
  const [tenant] = await db.select({ country: tenants.country }).from(tenants).where(eq(tenants.id, tenantId));

  const { data, errors } = validateFormData(form.fields, input.data ?? {}, tenant?.country || 'US');
  if (errors.length) throw unprocessable(errors[0]!.message, errors);

  // Linked records must belong to the same tenant.
  let call: typeof calls.$inferSelect | undefined;
  if (input.callId) {
    [call] = await db.select().from(calls).where(and(eq(calls.id, input.callId), eq(calls.tenantId, tenantId)));
    if (!call) throw badRequest('Unknown call');
  }
  let contactId = input.contactId ?? call?.contactId ?? null;
  if (!contactId) {
    // Match an existing contact by a submitted phone number (never creates contacts).
    const phoneField = form.fields.find((f) => f.type === 'phone' && typeof data[f.key] === 'string');
    if (phoneField) {
      const [c] = await db.select({ id: contacts.id }).from(contacts).where(and(eq(contacts.tenantId, tenantId), eq(contacts.phoneE164, String(data[phoneField.key]))));
      contactId = c?.id ?? null;
    }
  }
  let contact: typeof contacts.$inferSelect | undefined;
  if (contactId) {
    [contact] = await db.select().from(contacts).where(and(eq(contacts.id, contactId), eq(contacts.tenantId, tenantId)));
    if (!contact) throw badRequest('Unknown contact');
  }
  const agentId = input.agentId ?? call?.agentId ?? null;
  const routing = routingOf(form.settings);
  const transferNumber = routing.transferNumber?.trim() || null;
  const routedTo = [transferNumber ? `transfer:${transferNumber}` : null, routing.notifyEmails.length ? `email:${routing.notifyEmails.join(',')}` : null].filter(Boolean).join(' ') || null;

  const submission = await db.transaction(async (tx) => {
    const [sub] = await tx
      .insert(formSubmissions)
      .values({ tenantId, formId: form.id, callId: call?.id ?? null, contactId: contact?.id ?? null, agentId, nodeId: input.nodeId ?? null, source: input.source, data, status: 'new', routedTo })
      .returning();
    await tx.update(forms).set({ submissionCount: sql`${forms.submissionCount} + 1` }).where(eq(forms.id, form.id));

    let contactView = contact ? { id: contact.id, firstName: contact.firstName, lastName: contact.lastName, phone: contact.phoneE164, email: contact.email, tags: contact.tags, leadStage: contact.leadStage } : null;
    if (contact) {
      const patch: Partial<typeof contacts.$inferInsert> = {};
      const tags = Array.from(new Set([...(contact.tags ?? []), ...routing.addTags.filter(Boolean)])).slice(0, 50);
      if (tags.length !== (contact.tags ?? []).length) patch.tags = tags;
      if (routing.leadStage && (LEAD_STAGES as readonly string[]).includes(routing.leadStage) && routing.leadStage !== contact.leadStage) patch.leadStage = routing.leadStage;
      if (Object.keys(patch).length) {
        await tx.update(contacts).set({ ...patch, updatedAt: new Date() }).where(eq(contacts.id, contact.id));
        contactView = { ...contactView!, tags: patch.tags ?? contactView!.tags, leadStage: patch.leadStage ?? contactView!.leadStage };
        await emitEvent(tenantId, 'contact.updated', { contactId: contact.id, change: 'form_routing', formId: form.id, contact: { id: contact.id, phone: contact.phoneE164, leadStage: contactView!.leadStage, tags: contactView!.tags } }, { tx });
      }
    }
    if (routing.createTask) {
      const who = contact ? `${contact.firstName} ${contact.lastName}`.trim() || contact.phoneE164 : 'new submission';
      await tx
        .insert(tasks)
        .values({ tenantId, contactId: contact?.id ?? null, callId: call?.id ?? null, type: 'follow_up', title: `Follow up: ${form.name} — ${who}`.slice(0, 200), dueAt: new Date(Date.now() + 24 * 3_600_000), source: 'form', assigneeId: input.createdBy ?? null, dedupeKey: `form-task:${sub!.id}` })
        .onConflictDoNothing();
    }
    await emitEvent(
      tenantId,
      'form.submitted',
      {
        formId: form.id,
        nodeId: input.nodeId ?? null,
        agentId,
        form: { id: form.id, name: form.name },
        submission: { id: sub!.id, formId: form.id, nodeId: input.nodeId ?? null, source: input.source, data, createdAt: sub!.createdAt.toISOString() },
        contact: contactView,
        call: call ? { id: call.id, agentId: call.agentId } : null,
      },
      { tx, dedupeKey: `form.submitted:${sub!.id}` },
    );
    return sub!;
  });

  if (routing.notifyEmails.length) {
    const rows = form.fields.map((f) => `<tr><td style="padding:4px 12px 4px 0;color:#64748B">${escapeHtml(f.label)}</td><td style="padding:4px 0"><strong>${escapeHtml(data[f.key] === null || data[f.key] === undefined ? '—' : String(data[f.key]))}</strong></td></tr>`).join('');
    const who = contact ? escapeHtml(`${contact.firstName} ${contact.lastName}`.trim() || contact.phoneE164) : 'an unknown contact';
    const html = `<p>A new <strong>${escapeHtml(form.name)}</strong> submission (${escapeHtml(input.source)}) from ${who}.</p><table>${rows}</table>`;
    for (const to of routing.notifyEmails) {
      await sendEmail(to, `New ${form.name} submission`, 'New form submission', html).catch((err) => logger.warn({ err, formId: form.id }, 'form notification email failed'));
    }
  }

  return { submissionId: submission.id, successMessage: routing.successMessage, transferNumber };
}
