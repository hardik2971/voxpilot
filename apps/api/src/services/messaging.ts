import { and, desc, eq } from 'drizzle-orm';
import { renderTemplateBody, templateVariableCount, WHATSAPP_WINDOW_HOURS } from '@voxpilot/shared';
import { db } from '../db/client';
import { contacts, integrationSyncLogs, messages, messageTemplates, suppressionEntries } from '../db/schema';
import { AppError, badRequest, notFound } from '../lib/errors';
import { logger } from '../lib/logger';
import { normalizePhone } from '../lib/phone';
import { loadWhatsAppConnection, messageProviderName } from '../providers/messaging';
import { enqueue } from '../queue/queue';
import { emitEvent } from './events';
import { maskBannedWords } from './moderation';

/**
 * CONTRACT (owned by the WhatsApp workstream). Other features call these; keep signatures stable.
 */
export interface SendWhatsAppInput {
  tenantId: string;
  contactId?: string | null;
  to?: string | null;
  templateId?: string | null;
  templateName?: string | null;
  templateVars?: string[];
  body?: string | null;
  source: 'manual' | 'workflow' | 'flow' | 'api';
  callId?: string | null;
  createdBy?: string | null;
}

type ContactRow = typeof contacts.$inferSelect;
type MessageRow = typeof messages.$inferSelect;

/** Contact shape used in event payloads (matches call.completed). */
export function contactPayload(c: ContactRow | null | undefined) {
  return c ? { id: c.id, firstName: c.firstName, lastName: c.lastName, phone: c.phoneE164, email: c.email, tags: c.tags, leadStage: c.leadStage } : null;
}

/** Normalize provider phone strings ("14155550100", "whatsapp:+1…", "+1 415…") to E.164. */
export function toE164(raw: string | null | undefined): string | null {
  const v = String(raw ?? '').replace(/^whatsapp:/i, '').trim();
  if (!v) return null;
  const withPlus = v.startsWith('+') ? v : `+${v.replace(/\D/g, '')}`;
  const n = normalizePhone(withPlus);
  if (n.ok) return n.e164;
  const digits = `+${withPlus.replace(/\D/g, '')}`;
  return /^\+[1-9]\d{6,14}$/.test(digits) ? digits : null;
}

const err = (status: number, code: string, message: string) => new AppError(status, code, message);

// --------------------------------------------------------------- 24-hour customer-service window

export async function customerWindow(tenantId: string, contactId: string, now = new Date()) {
  const [last] = await db
    .select({ at: messages.createdAt })
    .from(messages)
    .where(and(eq(messages.tenantId, tenantId), eq(messages.contactId, contactId), eq(messages.direction, 'inbound')))
    .orderBy(desc(messages.createdAt))
    .limit(1);
  const lastInboundAt = last?.at ?? null;
  const expiresAt = lastInboundAt ? new Date(lastInboundAt.getTime() + WHATSAPP_WINDOW_HOURS * 3600_000) : null;
  return { open: !!expiresAt && expiresAt > now, lastInboundAt, expiresAt };
}

/** Reasons the contact must not be messaged (do-not-contact list, consent denied/revoked). */
export async function messagingBlock(tenantId: string, contact: Pick<ContactRow, 'phoneE164' | 'consentStatus'>): Promise<string | null> {
  const [s] = await db
    .select({ id: suppressionEntries.id })
    .from(suppressionEntries)
    .where(and(eq(suppressionEntries.tenantId, tenantId), eq(suppressionEntries.phoneE164, contact.phoneE164)));
  if (s) return 'This contact is on your do-not-contact (suppression) list.';
  if (contact.consentStatus === 'denied' || contact.consentStatus === 'revoked') return `This contact's consent is ${contact.consentStatus} — messaging is blocked.`;
  return null;
}

async function findOrCreateContact(tenantId: string, phone: string, firstName = ''): Promise<ContactRow> {
  const [existing] = await db.select().from(contacts).where(and(eq(contacts.tenantId, tenantId), eq(contacts.phoneE164, phone)));
  if (existing) return existing;
  await db
    .insert(contacts)
    .values({ tenantId, phoneE164: phone, firstName: firstName.slice(0, 80), tags: ['whatsapp'] })
    .onConflictDoNothing();
  const [row] = await db.select().from(contacts).where(and(eq(contacts.tenantId, tenantId), eq(contacts.phoneE164, phone)));
  return row!;
}

// --------------------------------------------------------------- Send

/**
 * Validate and queue an outbound WhatsApp message. Delivery happens in the durable `messages.send`
 * job (retries with backoff); status updates arrive via provider webhooks (or the sandbox simulator).
 * Throws AppError with a clear message when sending is not allowed.
 */
export async function sendWhatsApp(input: SendWhatsAppInput): Promise<{ messageId: string; status: string }> {
  const { tenantId } = input;
  const conn = await loadWhatsAppConnection(tenantId);
  if (!conn || conn.status === 'disconnected') throw err(409, 'whatsapp_not_connected', 'WhatsApp is not connected. Connect a provider (or the sandbox) in Messaging → Settings.');

  // Resolve the recipient (tenant-scoped).
  let contact: ContactRow | undefined;
  if (input.contactId) {
    [contact] = await db.select().from(contacts).where(and(eq(contacts.id, input.contactId), eq(contacts.tenantId, tenantId)));
    if (!contact) throw notFound('Contact');
  } else {
    const phone = toE164(input.to);
    if (!phone) throw badRequest('Enter the recipient phone number in international format, e.g. +14155550100');
    contact = await findOrCreateContact(tenantId, phone);
  }
  if (contact.archivedAt) throw err(422, 'contact_archived', 'This contact is archived.');
  const block = await messagingBlock(tenantId, contact);
  if (block) throw err(422, 'messaging_blocked', block);

  // Template or free text.
  let template: typeof messageTemplates.$inferSelect | undefined;
  if (input.templateId || input.templateName) {
    [template] = await db
      .select()
      .from(messageTemplates)
      .where(and(eq(messageTemplates.tenantId, tenantId), input.templateId ? eq(messageTemplates.id, input.templateId) : eq(messageTemplates.name, String(input.templateName))));
    if (!template) throw notFound('Template');
    if (template.status !== 'approved') throw err(422, 'template_not_approved', `Template "${template.name}" is ${template.status}. Only approved templates can be sent.`);
    if (messageProviderName(conn) === 'twilio' && !template.providerTemplateId) throw err(422, 'template_missing_content_sid', `Template "${template.name}" has no Twilio Content SID.`);
  }
  const vars = await Promise.all((input.templateVars ?? []).map((v) => maskBannedWords(String(v ?? '').slice(0, 500))));
  let body: string;
  if (template) {
    const needed = templateVariableCount(template.body);
    if (vars.slice(0, needed).filter((v) => v.trim()).length < needed) throw badRequest(`Template "${template.name}" needs ${needed} variable value${needed === 1 ? '' : 's'}.`);
    body = renderTemplateBody(template.body, vars.slice(0, needed));
  } else {
    const raw = String(input.body ?? '').trim();
    if (!raw) throw badRequest('Write a message or choose a template.');
    if (raw.length > 4096) throw badRequest('Messages are limited to 4096 characters.');
    const window = await customerWindow(tenantId, contact.id);
    if (!window.open)
      throw err(
        422,
        'whatsapp_window_closed',
        `Free-form messages can only be sent within ${WHATSAPP_WINDOW_HOURS} hours of the contact's last WhatsApp message. ${window.lastInboundAt ? 'That window has closed' : 'This contact has not messaged you yet'} — send an approved template instead.`,
      );
    body = await maskBannedWords(raw);
  }

  const cfg = conn.config as { displayNumber?: string; fromNumber?: string };
  const [msg] = await db
    .insert(messages)
    .values({
      tenantId,
      direction: 'outbound',
      contactId: contact.id,
      toNumber: contact.phoneE164,
      fromNumber: cfg.fromNumber ?? cfg.displayNumber ?? null,
      body,
      templateId: template?.id ?? null,
      templateVars: template ? vars.slice(0, templateVariableCount(template.body)) : [],
      status: 'queued',
      provider: messageProviderName(conn),
      callId: input.callId ?? null,
      source: input.source,
      createdBy: input.createdBy ?? null,
    })
    .returning();
  await enqueue('messages.send', { messageId: msg!.id }, { tenantId, dedupeKey: `msg-send:${msg!.id}`, maxAttempts: 5 });
  return { messageId: msg!.id, status: 'queued' };
}

// --------------------------------------------------------------- Status updates

const RANK: Record<string, number> = { queued: 0, sent: 1, delivered: 2, read: 3 };

/** Whether moving from `current` to `next` is a forward transition (webhooks can arrive out of order). */
export function isForwardStatus(current: string, next: string): boolean {
  if (current === next) return false;
  if (current === 'failed') return false;
  if (next === 'failed') return current !== 'read';
  return (RANK[next] ?? -1) > (RANK[current] ?? -1);
}

export async function markFailed(m: MessageRow, error: string) {
  const [updated] = await db
    .update(messages)
    .set({ status: 'failed', error: error.slice(0, 1000), updatedAt: new Date() })
    .where(eq(messages.id, m.id))
    .returning();
  const [contact] = m.contactId ? await db.select().from(contacts).where(eq(contacts.id, m.contactId)) : [];
  await emitEvent(
    m.tenantId,
    'message.failed',
    { message: { id: m.id, to: m.toNumber, body: m.body, templateId: m.templateId, provider: m.provider, source: m.source, error: updated?.error ?? error }, contact: contactPayload(contact) },
    { dedupeKey: `wa-failed:${m.id}` },
  );
  await logSync(m.tenantId, 'failed', m.id, error);
}

/** Apply a provider status callback. Unknown ids are ignored (other environments / deleted rows). */
export async function applyStatusUpdate(provider: string, providerMessageId: string, status: 'sent' | 'delivered' | 'read' | 'failed', error?: string | null, tenantId?: string) {
  const [m] = await db
    .select()
    .from(messages)
    .where(and(eq(messages.provider, provider), eq(messages.providerMessageId, providerMessageId), tenantId ? eq(messages.tenantId, tenantId) : undefined));
  if (!m || m.direction !== 'outbound' || !isForwardStatus(m.status, status)) return m ?? null;
  if (status === 'failed') {
    await markFailed(m, error || 'The provider reported the message as undeliverable');
    return m;
  }
  await db.update(messages).set({ status, updatedAt: new Date() }).where(eq(messages.id, m.id));
  return m;
}

async function logSync(tenantId: string, status: 'success' | 'failed', messageId: string, message: string) {
  await db
    .insert(integrationSyncLogs)
    .values({ tenantId, provider: 'whatsapp', operation: 'whatsapp.send', status, targetRef: messageId, message: message.slice(0, 500) })
    .catch((e) => logger.warn({ e }, 'failed to write whatsapp sync log'));
}
export { logSync as logWhatsAppSync };

// --------------------------------------------------------------- Inbound

export interface InboundMessage {
  tenantId: string;
  provider: 'meta' | 'twilio' | 'simulator';
  providerMessageId: string;
  from: string;
  to: string;
  body: string;
  profileName?: string | null;
  at?: Date;
}

/** Store an inbound message (deduped by provider message id), match/create the contact, emit `message.received`. */
export async function recordInbound(m: InboundMessage): Promise<{ messageId: string; duplicate: boolean } | null> {
  const from = toE164(m.from);
  if (!from) return null;
  const contact = await findOrCreateContact(m.tenantId, from, m.profileName ?? '');
  const [row] = await db
    .insert(messages)
    .values({
      tenantId: m.tenantId,
      direction: 'inbound',
      contactId: contact.id,
      toNumber: toE164(m.to) ?? m.to,
      fromNumber: from,
      body: m.body.slice(0, 4096),
      status: 'received',
      provider: m.provider,
      providerMessageId: m.providerMessageId,
      source: 'inbound',
      ...(m.at ? { createdAt: m.at } : {}),
    })
    .onConflictDoNothing()
    .returning();
  if (!row) {
    const [dup] = await db.select({ id: messages.id }).from(messages).where(and(eq(messages.provider, m.provider), eq(messages.providerMessageId, m.providerMessageId)));
    return { messageId: dup?.id ?? '', duplicate: true };
  }
  await emitEvent(
    m.tenantId,
    'message.received',
    { message: { id: row.id, body: row.body, from, to: row.toNumber, provider: m.provider, receivedAt: row.createdAt.toISOString() }, contact: contactPayload(contact) },
    { dedupeKey: `wa-in:${row.id}` },
  );
  return { messageId: row.id, duplicate: false };
}
