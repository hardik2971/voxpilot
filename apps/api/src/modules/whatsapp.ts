import { Router, type Request, type Response } from 'express';
import { and, asc, desc, eq, inArray, sql } from 'drizzle-orm';
import { messageTemplateInputSchema, sendMessageSchema, templateVariableCount, whatsappConnectSchema, WHATSAPP_WINDOW_HOURS } from '@voxpilot/shared';
import { z } from 'zod';
import { config } from '../config';
import { db } from '../db/client';
import { contacts, integrationConnections, messages, messageTemplates } from '../db/schema';
import { encryptJson, randomToken, secretHint } from '../lib/crypto';
import { AppError, badRequest, conflict, notFound, unprocessable } from '../lib/errors';
import { logger } from '../lib/logger';
import { requirePermission, requireTenant, tid } from '../middleware/auth';
import { paged, pagination, parse } from '../middleware/http';
import { resolveCredential } from '../providers/credentials';
import { connectionConfig, loadWhatsAppConnection, metaProviderFor, metaSecrets, providerForConnection, whatsappWebhookUrls, type WhatsAppConnectionConfig, type WhatsAppConnectionRow } from '../providers/messaging';
import { MetaWhatsAppProvider, mapMetaMessageStatus, verifyMetaSignature } from '../providers/messaging/meta';
import { TwilioWhatsAppProvider, mapTwilioMessageStatus, stripWhatsAppPrefix, verifyTwilioWhatsAppSignature } from '../providers/messaging/twilio';
import { audit } from '../services/audit';
import { applyStatusUpdate, customerWindow, messagingBlock, recordInbound, sendWhatsApp, toE164 } from '../services/messaging';
import { requirePlugin } from '../services/plugins';
import { submitTemplate, syncTemplates } from '../engine/messaging-engine';

export const whatsappRouter = Router(); // tenant: /whatsapp/*, /messages/*
export const whatsappWebhooksRouter = Router(); // public: /webhooks/whatsapp/*

whatsappRouter.use(requireTenant, requirePlugin('whatsapp'));

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const uuidParam = (v: unknown, what: string) => {
  const s = String(v ?? '');
  if (!UUID.test(s)) throw notFound(what);
  return s;
};

// =============================================================== Connection

function publicConnection(row: WhatsAppConnectionRow | null) {
  const urls = whatsappWebhookUrls();
  if (!row) return { connected: false, connection: null, webhooks: { metaUrl: urls.meta, twilioUrl: urls.twilio, verifyToken: null } };
  const cfg = connectionConfig(row);
  return {
    connected: row.status !== 'disconnected',
    connection: {
      id: row.id,
      provider: cfg.provider,
      mode: row.mode,
      status: row.status,
      accountLabel: row.accountLabel,
      displayNumber: cfg.displayNumber ?? '',
      phoneNumberId: cfg.phoneNumberId ?? null,
      businessAccountId: cfg.businessAccountId ?? null,
      fromNumber: cfg.fromNumber ?? null,
      tokenHint: cfg.tokenHint ?? null,
      hasAppSecret: !!cfg.hasAppSecret,
      lastSyncAt: row.lastSyncAt,
      lastError: row.lastError,
      createdAt: row.createdAt,
      updatedAt: row.updatedAt,
    },
    webhooks: { metaUrl: urls.meta, twilioUrl: urls.twilio, verifyToken: cfg.verifyToken ?? null },
  };
}

whatsappRouter.get('/whatsapp/connection', requirePermission('messaging.view'), async (req, res) => {
  const row = await loadWhatsAppConnection(tid(req));
  const twilio = await resolveCredential('twilio', tid(req));
  res.json({ ...publicConnection(row), available: { twilioCredentials: !!twilio, platformMetaAppSecret: !!config.META_APP_SECRET, platformVerifyToken: !!config.WHATSAPP_VERIFY_TOKEN }, windowHours: WHATSAPP_WINDOW_HOURS });
});

/** A phone number may only be connected to one workspace (it is how inbound webhooks are routed). */
async function assertNumberFree(tenantId: string, key: 'phoneNumberId' | 'fromNumber', value: string) {
  const rows = await db
    .select({ tenantId: integrationConnections.tenantId })
    .from(integrationConnections)
    .where(and(eq(integrationConnections.provider, 'whatsapp'), sql`${integrationConnections.config}->>${key} = ${value}`));
  if (rows.some((r) => r.tenantId !== tenantId)) throw conflict('This WhatsApp number is already connected to another workspace.');
}

/** PUT (canonical) and POST (for clients without PUT helpers) both create or replace the connection. */
const saveConnection = async (req: Request, res: Response) => {
  const input = parse(whatsappConnectSchema, req.body);
  const tenantId = tid(req);
  const existing = await loadWhatsAppConnection(tenantId);
  const prevCfg = existing ? connectionConfig(existing) : null;
  const verifyToken = prevCfg?.verifyToken || randomToken(18);
  let cfg: WhatsAppConnectionConfig;
  let encryptedTokens: string | null = null;
  let label: string;

  if (input.provider === 'meta') {
    await assertNumberFree(tenantId, 'phoneNumberId', input.phoneNumberId);
    const probe = await new MetaWhatsAppProvider({ phoneNumberId: input.phoneNumberId, businessAccountId: input.businessAccountId, accessToken: input.accessToken }).healthCheck();
    if (!probe.ok) throw unprocessable(`Could not verify the WhatsApp Cloud API credentials: ${probe.message}`);
    const display = input.displayNumber || probe.displayNumber || '';
    cfg = { provider: 'meta', phoneNumberId: input.phoneNumberId, businessAccountId: input.businessAccountId, displayNumber: display, verifyToken, tokenHint: secretHint(input.accessToken), hasAppSecret: !!input.appSecret };
    encryptedTokens = encryptJson({ accessToken: input.accessToken, ...(input.appSecret ? { appSecret: input.appSecret } : {}) });
    label = display || `Phone number ${input.phoneNumberId}`;
  } else if (input.provider === 'twilio') {
    await assertNumberFree(tenantId, 'fromNumber', input.fromNumber);
    const cred = await resolveCredential('twilio', tenantId);
    if (!cred?.secrets.accountSid || !cred.secrets.authToken) throw unprocessable('Add Twilio credentials (Integrations → Providers) before connecting Twilio WhatsApp.');
    const probe = await new TwilioWhatsAppProvider({ accountSid: cred.secrets.accountSid, authToken: cred.secrets.authToken, fromNumber: input.fromNumber }).healthCheck();
    if (!probe.ok) throw unprocessable(`Could not verify the Twilio account: ${probe.message}`);
    cfg = { provider: 'twilio', fromNumber: input.fromNumber, displayNumber: input.fromNumber, verifyToken };
    label = `whatsapp:${input.fromNumber}`;
  } else {
    cfg = { provider: 'sandbox', displayNumber: input.displayNumber, verifyToken };
    label = `Sandbox ${input.displayNumber}`;
  }

  const values = { mode: input.provider === 'sandbox' ? 'sandbox' : 'live', status: 'connected', accountLabel: label, encryptedTokens, config: cfg as Record<string, any>, lastError: null, updatedAt: new Date() };
  if (existing) await db.update(integrationConnections).set(values).where(eq(integrationConnections.id, existing.id));
  else await db.insert(integrationConnections).values({ tenantId, provider: 'whatsapp', createdBy: req.auth?.userId ?? null, ...values });
  await audit(req, existing ? 'whatsapp.connection.update' : 'whatsapp.connect', { type: 'integration_connection', id: existing?.id ?? null }, { provider: input.provider, previousProvider: prevCfg?.provider ?? null });
  res.json(publicConnection(await loadWhatsAppConnection(tenantId)));
};
whatsappRouter.put('/whatsapp/connection', requirePermission('integrations.manage'), saveConnection);
whatsappRouter.post('/whatsapp/connection', requirePermission('integrations.manage'), saveConnection);

whatsappRouter.delete('/whatsapp/connection', requirePermission('integrations.manage'), async (req, res) => {
  const row = await loadWhatsAppConnection(tid(req));
  if (!row) throw notFound('WhatsApp connection');
  await db.delete(integrationConnections).where(and(eq(integrationConnections.id, row.id), eq(integrationConnections.tenantId, tid(req))));
  await audit(req, 'whatsapp.disconnect', { type: 'integration_connection', id: row.id }, { provider: connectionConfig(row).provider });
  res.status(204).end();
});

whatsappRouter.post('/whatsapp/connection/test', requirePermission('integrations.manage'), async (req, res) => {
  const row = await loadWhatsAppConnection(tid(req));
  if (!row) throw notFound('WhatsApp connection');
  let result: { ok: boolean; message: string };
  try {
    result = await (await providerForConnection(row)).healthCheck();
  } catch (e) {
    result = { ok: false, message: (e as Error).message };
  }
  await db
    .update(integrationConnections)
    .set({ status: result.ok ? 'connected' : 'error', lastError: result.ok ? null : result.message.slice(0, 500), updatedAt: new Date() })
    .where(eq(integrationConnections.id, row.id));
  await audit(req, 'whatsapp.connection.test', { type: 'integration_connection', id: row.id }, { ok: result.ok });
  res.json({ ...result, mode: row.mode });
});

// =============================================================== Templates

function publicTemplate(t: typeof messageTemplates.$inferSelect) {
  return { ...t, variableCount: templateVariableCount(t.body), contentSid: t.providerTemplateId?.startsWith('HX') ? t.providerTemplateId : null };
}

async function loadTemplate(req: Request) {
  const id = uuidParam(req.params.id, 'Template');
  const [t] = await db.select().from(messageTemplates).where(and(eq(messageTemplates.id, id), eq(messageTemplates.tenantId, tid(req))));
  if (!t) throw notFound('Template');
  return t;
}

whatsappRouter.get('/whatsapp/templates', requirePermission('messaging.view'), async (req, res) => {
  const status = typeof req.query.status === 'string' ? req.query.status : '';
  const rows = await db
    .select()
    .from(messageTemplates)
    .where(and(eq(messageTemplates.tenantId, tid(req)), eq(messageTemplates.channel, 'whatsapp'), status ? eq(messageTemplates.status, status) : undefined))
    .orderBy(asc(messageTemplates.name));
  res.json({ items: rows.map(publicTemplate) });
});

whatsappRouter.post('/whatsapp/templates', requirePermission('integrations.manage'), async (req, res) => {
  const input = parse(messageTemplateInputSchema, req.body);
  const tenantId = tid(req);
  const conn = await loadWhatsAppConnection(tenantId);
  if (conn && connectionConfig(conn).provider === 'twilio' && !input.contentSid) throw badRequest('Twilio templates need the Content SID (HX…) of the approved Content template.');
  const [dup] = await db
    .select({ id: messageTemplates.id })
    .from(messageTemplates)
    .where(and(eq(messageTemplates.tenantId, tenantId), eq(messageTemplates.channel, 'whatsapp'), eq(messageTemplates.name, input.name), eq(messageTemplates.language, input.language)));
  if (dup) throw conflict(`A template named "${input.name}" (${input.language}) already exists.`);
  const [t] = await db
    .insert(messageTemplates)
    .values({ tenantId, name: input.name, language: input.language, category: input.category, body: input.body, headerText: input.headerText ?? null, footerText: input.footerText ?? null, buttons: input.buttons, status: 'draft', providerTemplateId: input.contentSid ?? null })
    .returning();
  const submitted = await submitTemplate(tenantId, t!);
  await audit(req, 'whatsapp.template.create', { type: 'message_template', id: t!.id }, { name: t!.name, status: submitted.status });
  const [fresh] = await db.select().from(messageTemplates).where(eq(messageTemplates.id, t!.id));
  res.status(201).json({ ...publicTemplate(fresh!), notice: submitted.message });
});

whatsappRouter.patch('/whatsapp/templates/:id', requirePermission('integrations.manage'), async (req, res) => {
  const t = await loadTemplate(req);
  const input = parse(messageTemplateInputSchema, { ...publicTemplate(t), contentSid: t.providerTemplateId?.startsWith('HX') ? t.providerTemplateId : undefined, ...(req.body ?? {}) });
  const conn = await loadWhatsAppConnection(tid(req));
  const provider = conn ? connectionConfig(conn).provider : null;
  const contentChanged = input.body !== t.body || (input.headerText ?? null) !== t.headerText || (input.footerText ?? null) !== t.footerText || input.category !== t.category || JSON.stringify(input.buttons) !== JSON.stringify(t.buttons);
  if (provider === 'meta' && contentChanged && !['draft', 'rejected'].includes(t.status)) throw conflict('Meta templates can only be edited while in draft or rejected. Create a new template instead.');
  if (input.name !== t.name || input.language !== t.language) {
    const [dup] = await db
      .select({ id: messageTemplates.id })
      .from(messageTemplates)
      .where(and(eq(messageTemplates.tenantId, tid(req)), eq(messageTemplates.name, input.name), eq(messageTemplates.language, input.language)));
    if (dup && dup.id !== t.id) throw conflict(`A template named "${input.name}" (${input.language}) already exists.`);
  }
  const contentSid = input.contentSid ?? null;
  const reReview = contentChanged || input.name !== t.name || (provider === 'twilio' && contentSid !== t.providerTemplateId);
  const [u] = await db
    .update(messageTemplates)
    .set({ name: input.name, language: input.language, category: input.category, body: input.body, headerText: input.headerText ?? null, footerText: input.footerText ?? null, buttons: input.buttons, ...(provider === 'twilio' ? { providerTemplateId: contentSid } : {}), ...(reReview ? { status: 'draft' } : {}), updatedAt: new Date() })
    .where(eq(messageTemplates.id, t.id))
    .returning();
  const submitted = reReview ? await submitTemplate(tid(req), u!) : null;
  await audit(req, 'whatsapp.template.update', { type: 'message_template', id: t.id }, { name: input.name, resubmitted: reReview });
  const [fresh] = await db.select().from(messageTemplates).where(eq(messageTemplates.id, t.id));
  res.json({ ...publicTemplate(fresh!), notice: submitted?.message ?? null });
});

whatsappRouter.delete('/whatsapp/templates/:id', requirePermission('integrations.manage'), async (req, res) => {
  const t = await loadTemplate(req);
  const conn = await loadWhatsAppConnection(tid(req));
  if (conn && connectionConfig(conn).provider === 'meta' && t.providerTemplateId) {
    await metaProviderFor(conn)
      .deleteTemplate(t.name)
      .catch((e) => logger.warn({ err: (e as Error).message, templateId: t.id }, 'meta template delete failed; removing locally'));
  }
  await db.delete(messageTemplates).where(eq(messageTemplates.id, t.id));
  await audit(req, 'whatsapp.template.delete', { type: 'message_template', id: t.id }, { name: t.name });
  res.status(204).end();
});

whatsappRouter.post('/whatsapp/templates/:id/submit', requirePermission('integrations.manage'), async (req, res) => {
  const t = await loadTemplate(req);
  if (t.status === 'approved') throw conflict('This template is already approved.');
  const r = await submitTemplate(tid(req), t);
  await audit(req, 'whatsapp.template.submit', { type: 'message_template', id: t.id }, { status: r.status });
  const [fresh] = await db.select().from(messageTemplates).where(eq(messageTemplates.id, t.id));
  res.json({ ...publicTemplate(fresh!), notice: r.message });
});

/** Twilio: Content templates are approved in the Twilio console; the user confirms approval here. */
whatsappRouter.post('/whatsapp/templates/:id/approve', requirePermission('integrations.manage'), async (req, res) => {
  const t = await loadTemplate(req);
  const conn = await loadWhatsAppConnection(tid(req));
  if (!conn || connectionConfig(conn).provider !== 'twilio') throw conflict('Only Twilio templates are approved manually. Meta and sandbox templates are reviewed automatically.');
  if (!t.providerTemplateId) throw badRequest('Add the Twilio Content SID before marking the template approved.');
  await db.update(messageTemplates).set({ status: 'approved', rejectionReason: null, updatedAt: new Date() }).where(eq(messageTemplates.id, t.id));
  await audit(req, 'whatsapp.template.approve', { type: 'message_template', id: t.id }, { name: t.name });
  const [fresh] = await db.select().from(messageTemplates).where(eq(messageTemplates.id, t.id));
  res.json(publicTemplate(fresh!));
});

whatsappRouter.post('/whatsapp/templates/sync', requirePermission('integrations.manage'), async (req, res) => {
  try {
    const r = await syncTemplates(tid(req));
    await audit(req, 'whatsapp.template.sync', { type: 'integration_connection' }, r);
    res.json(r);
  } catch (e) {
    throw new AppError(502, 'provider_error', `Template sync failed: ${(e as Error).message}`);
  }
});

// =============================================================== Messages

const listQuery = z.object({
  contactId: z.string().uuid().optional(),
  direction: z.enum(['inbound', 'outbound']).optional(),
  status: z.enum(['queued', 'sent', 'delivered', 'read', 'failed', 'received']).optional(),
});

const publicMessage = (m: typeof messages.$inferSelect) => ({
  id: m.id,
  direction: m.direction,
  contactId: m.contactId,
  to: m.toNumber,
  from: m.fromNumber,
  body: m.body,
  templateId: m.templateId,
  templateVars: m.templateVars,
  status: m.status,
  provider: m.provider,
  simulated: m.provider === 'simulator',
  providerMessageId: m.providerMessageId,
  error: m.error,
  callId: m.callId,
  source: m.source,
  createdAt: m.createdAt,
  updatedAt: m.updatedAt,
});

whatsappRouter.post('/messages', requirePermission('messaging.view', 'messaging.send'), async (req, res) => {
  const input = parse(sendMessageSchema, req.body);
  const r = await sendWhatsApp({
    tenantId: tid(req),
    contactId: input.contactId ?? null,
    to: input.to ?? null,
    templateId: input.templateId ?? null,
    templateVars: input.templateVars,
    body: input.body ?? null,
    source: req.auth?.apiKeyId ? 'api' : 'manual',
    createdBy: req.auth?.userId ?? null,
  });
  const [m] = await db.select().from(messages).where(eq(messages.id, r.messageId));
  await audit(req, 'message.send', { type: 'message', id: r.messageId }, { contactId: m?.contactId, templateId: m?.templateId ?? null, via: req.auth?.apiKeyId ? 'api_key' : 'app' });
  res.status(202).json(publicMessage(m!));
});

whatsappRouter.get('/messages', requirePermission('messaging.view'), async (req, res) => {
  const q = parse(listQuery, req.query);
  const { page, pageSize, offset } = pagination(req.query);
  const where = and(
    eq(messages.tenantId, tid(req)),
    q.contactId ? eq(messages.contactId, q.contactId) : undefined,
    q.direction ? eq(messages.direction, q.direction) : undefined,
    q.status ? eq(messages.status, q.status) : undefined,
  );
  const [total] = await db.select({ n: sql<number>`count(*)::int` }).from(messages).where(where);
  const rows = await db.select().from(messages).where(where).orderBy(desc(messages.createdAt)).limit(pageSize).offset(offset);
  res.json(paged(rows.map(publicMessage), total?.n ?? 0, page, pageSize));
});

whatsappRouter.get('/messages/:id', requirePermission('messaging.view'), async (req, res) => {
  const id = uuidParam(req.params.id, 'Message');
  const [m] = await db.select().from(messages).where(and(eq(messages.id, id), eq(messages.tenantId, tid(req))));
  if (!m) throw notFound('Message');
  res.json(publicMessage(m));
});

// =============================================================== Conversations

whatsappRouter.get('/whatsapp/conversations', requirePermission('messaging.view'), async (req, res) => {
  const tenantId = tid(req);
  const search = typeof req.query.q === 'string' ? req.query.q.trim().slice(0, 80) : '';
  const like = `%${search.replace(/[%_\\]/g, (c) => `\\${c}`)}%`;
  const result = await db.execute(sql`
    select c.id as "contactId", c.first_name as "firstName", c.last_name as "lastName", c.phone_e164 as "phone", c.company as "company",
           last.id as "messageId", last.body as "body", last.direction as "direction", last.status as "status", last.provider as "provider", last.created_at as "lastMessageAt",
           coalesce(u.unread, 0)::int as "unread", li.last_inbound_at as "lastInboundAt"
    from (
      select distinct on (m.contact_id) m.contact_id, m.id, m.body, m.direction, m.status, m.provider, m.created_at
      from messages m
      where m.tenant_id = ${tenantId} and m.contact_id is not null
      order by m.contact_id, m.created_at desc
    ) last
    join contacts c on c.id = last.contact_id and c.tenant_id = ${tenantId}
    left join (select contact_id, count(*) as unread from messages where tenant_id = ${tenantId} and direction = 'inbound' and status = 'received' group by contact_id) u on u.contact_id = last.contact_id
    left join (select contact_id, max(created_at) as last_inbound_at from messages where tenant_id = ${tenantId} and direction = 'inbound' group by contact_id) li on li.contact_id = last.contact_id
    ${search ? sql`where (c.first_name || ' ' || c.last_name) ilike ${like} or c.phone_e164 ilike ${like} or coalesce(c.company, '') ilike ${like}` : sql``}
    order by last.created_at desc
    limit 200`);
  const rows = ((result as any).rows ?? result) as any[];
  const now = Date.now();
  res.json({
    items: rows.map((r) => {
      const lastInboundAt = r.lastInboundAt ? new Date(r.lastInboundAt) : null;
      return { ...r, lastMessageAt: new Date(r.lastMessageAt).toISOString(), lastInboundAt: lastInboundAt?.toISOString() ?? null, windowOpen: !!lastInboundAt && lastInboundAt.getTime() + WHATSAPP_WINDOW_HOURS * 3600_000 > now };
    }),
    totalUnread: rows.reduce((s, r) => s + Number(r.unread ?? 0), 0),
  });
});

async function loadContact(req: Request) {
  const id = uuidParam(req.params.contactId, 'Contact');
  const [c] = await db.select().from(contacts).where(and(eq(contacts.id, id), eq(contacts.tenantId, tid(req))));
  if (!c) throw notFound('Contact');
  return c;
}

whatsappRouter.get('/whatsapp/conversations/:contactId', requirePermission('messaging.view'), async (req, res) => {
  const c = await loadContact(req);
  const rows = await db
    .select()
    .from(messages)
    .where(and(eq(messages.tenantId, tid(req)), eq(messages.contactId, c.id)))
    .orderBy(desc(messages.createdAt))
    .limit(200);
  const window = await customerWindow(tid(req), c.id);
  const blocked = await messagingBlock(tid(req), c);
  res.json({
    contact: { id: c.id, firstName: c.firstName, lastName: c.lastName, phone: c.phoneE164, company: c.company, consentStatus: c.consentStatus, archived: !!c.archivedAt },
    messages: rows.reverse().map(publicMessage),
    window: { open: window.open, lastInboundAt: window.lastInboundAt, expiresAt: window.expiresAt, hours: WHATSAPP_WINDOW_HOURS },
    blocked,
    unread: rows.filter((m) => m.direction === 'inbound' && m.status === 'received').length,
  });
});

/** Mark a conversation's inbound messages as read by the team (drives unread counts). */
whatsappRouter.post('/whatsapp/conversations/:contactId/read', requirePermission('messaging.view'), async (req, res) => {
  const c = await loadContact(req);
  const updated = await db
    .update(messages)
    .set({ status: 'read', updatedAt: new Date() })
    .where(and(eq(messages.tenantId, tid(req)), eq(messages.contactId, c.id), eq(messages.direction, 'inbound'), eq(messages.status, 'received')))
    .returning({ id: messages.id });
  res.json({ marked: updated.length });
});

/** Sandbox only: simulate the contact replying, so inbox, 24h window and `message.received` workflows can be tried without Meta. */
whatsappRouter.post('/whatsapp/sandbox/inbound', requirePermission('messaging.send'), async (req, res) => {
  const input = parse(z.object({ contactId: z.string().uuid(), body: z.string().trim().min(1).max(1000) }), req.body);
  const conn = await loadWhatsAppConnection(tid(req));
  if (!conn || connectionConfig(conn).provider !== 'sandbox') throw conflict('Simulated replies are only available with the sandbox connection.');
  const [c] = await db.select().from(contacts).where(and(eq(contacts.id, input.contactId), eq(contacts.tenantId, tid(req))));
  if (!c) throw notFound('Contact');
  const r = await recordInbound({ tenantId: tid(req), provider: 'simulator', providerMessageId: `sandbox_in_${randomToken(12)}`, from: c.phoneE164, to: connectionConfig(conn).displayNumber ?? '', body: input.body });
  await audit(req, 'whatsapp.sandbox.inbound', { type: 'message', id: r?.messageId ?? null }, { contactId: c.id });
  res.status(201).json({ messageId: r?.messageId, simulated: true });
});

// =============================================================== Public webhooks

/** Meta webhook verification handshake. */
whatsappWebhooksRouter.get('/webhooks/whatsapp/meta', async (req, res) => {
  const mode = String(req.query['hub.mode'] ?? '');
  const token = String(req.query['hub.verify_token'] ?? '');
  const challenge = String(req.query['hub.challenge'] ?? '');
  if (mode !== 'subscribe' || !token || token.length > 200 || !/^[\w.-]{1,200}$/.test(challenge)) return res.status(403).send('Forbidden');
  let ok = !!config.WHATSAPP_VERIFY_TOKEN && token === config.WHATSAPP_VERIFY_TOKEN;
  if (!ok) {
    const [row] = await db
      .select({ id: integrationConnections.id })
      .from(integrationConnections)
      .where(and(eq(integrationConnections.provider, 'whatsapp'), sql`${integrationConnections.config}->>'verifyToken' = ${token}`))
      .limit(1);
    ok = !!row;
  }
  if (!ok) return res.status(403).send('Forbidden');
  res.type('text/plain').send(challenge);
});

function metaMessageBody(m: any): string {
  switch (m?.type) {
    case 'text':
      return String(m.text?.body ?? '');
    case 'button':
      return String(m.button?.text ?? m.button?.payload ?? '');
    case 'interactive':
      return String(m.interactive?.button_reply?.title ?? m.interactive?.list_reply?.title ?? '[interactive reply]');
    case 'image':
    case 'video':
    case 'document':
    case 'audio':
    case 'sticker': {
      const caption = m[m.type]?.caption;
      return `[${m.type}]${caption ? ` ${caption}` : ''}`;
    }
    case 'location':
      return `[location] ${m.location?.name ?? ''} ${m.location?.latitude ?? ''},${m.location?.longitude ?? ''}`.trim();
    case 'reaction':
      return `[reaction] ${m.reaction?.emoji ?? ''}`.trim();
    default:
      return `[${m?.type ?? 'unsupported'} message]`;
  }
}

whatsappWebhooksRouter.post('/webhooks/whatsapp/meta', async (req, res) => {
  const body = req.body as any;
  const signature = req.get('x-hub-signature-256');
  const changes: any[] = (Array.isArray(body?.entry) ? body.entry : []).flatMap((e: any) => (Array.isArray(e?.changes) ? e.changes : []));
  const phoneIds = [...new Set(changes.map((c) => String(c?.value?.metadata?.phone_number_id ?? '')).filter(Boolean))];
  const conns = phoneIds.length
    ? await db
        .select()
        .from(integrationConnections)
        .where(and(eq(integrationConnections.provider, 'whatsapp'), sql`${integrationConnections.config}->>'provider' = 'meta'`, inArray(sql<string>`${integrationConnections.config}->>'phoneNumberId'`, phoneIds)))
    : [];
  // Signature: the platform Meta app secret covers every number; a workspace's own app secret covers only its number.
  const platformOk = !!config.META_APP_SECRET && verifyMetaSignature(config.META_APP_SECRET, req.rawBody, signature);
  const allowed = new Map<string, WhatsAppConnectionRow>();
  for (const c of conns) {
    const secret = metaSecrets(c)?.appSecret;
    if (platformOk || (secret && verifyMetaSignature(secret, req.rawBody, signature))) allowed.set(String(connectionConfig(c).phoneNumberId), c);
  }
  if (!platformOk && !allowed.size) return res.status(401).json({ error: { code: 'invalid_signature', message: 'Invalid X-Hub-Signature-256' } });

  for (const change of changes) {
    const v = change?.value ?? {};
    const conn = allowed.get(String(v?.metadata?.phone_number_id ?? ''));
    if (!conn) continue;
    const names = new Map<string, string>((v.contacts ?? []).map((c: any) => [String(c.wa_id), String(c.profile?.name ?? '')]));
    for (const m of v.messages ?? []) {
      if (!m?.id || !m?.from) continue;
      await recordInbound({
        tenantId: conn.tenantId,
        provider: 'meta',
        providerMessageId: String(m.id),
        from: String(m.from),
        to: String(v.metadata?.display_phone_number ?? connectionConfig(conn).displayNumber ?? ''),
        body: metaMessageBody(m),
        profileName: names.get(String(m.from)) ?? null,
        at: m.timestamp ? new Date(Number(m.timestamp) * 1000) : undefined,
      });
    }
    for (const s of v.statuses ?? []) {
      const status = mapMetaMessageStatus(String(s?.status ?? ''));
      if (!s?.id || !status) continue;
      const e = s.errors?.[0];
      await applyStatusUpdate('meta', String(s.id), status, e ? `${e.title ?? 'Error'}${e.error_data?.details ? `: ${e.error_data.details}` : ''} (${e.code ?? 'n/a'})` : null, conn.tenantId);
    }
  }
  res.status(200).json({ ok: true });
});

whatsappWebhooksRouter.post('/webhooks/whatsapp/twilio', async (req, res) => {
  const p = (req.body && typeof req.body === 'object' ? req.body : {}) as Record<string, string>;
  const status = String(p.MessageStatus ?? p.SmsStatus ?? '');
  const inbound = status === 'received' || (!status && !!p.Body);
  const ourNumber = toE164(stripWhatsAppPrefix(inbound ? p.To : p.From));
  if (!ourNumber || !p.MessageSid) return res.status(400).type('text/plain').send('Bad request');
  const [conn] = await db
    .select()
    .from(integrationConnections)
    .where(and(eq(integrationConnections.provider, 'whatsapp'), sql`${integrationConnections.config}->>'provider' = 'twilio'`, sql`${integrationConnections.config}->>'fromNumber' = ${ourNumber}`));
  if (!conn) return res.status(404).type('text/plain').send('Unknown number');
  const cred = await resolveCredential('twilio', conn.tenantId);
  const url = `${config.webhookBaseUrl}${req.originalUrl}`;
  if (!cred?.secrets.authToken || !verifyTwilioWhatsAppSignature(cred.secrets.authToken, req.get('x-twilio-signature'), url, p)) return res.status(403).type('text/plain').send('Invalid signature');

  if (inbound) {
    const media = Number(p.NumMedia ?? 0);
    await recordInbound({
      tenantId: conn.tenantId,
      provider: 'twilio',
      providerMessageId: String(p.MessageSid),
      from: stripWhatsAppPrefix(p.From),
      to: ourNumber,
      body: `${media > 0 ? `[${media} attachment${media > 1 ? 's' : ''}] ` : ''}${p.Body ?? ''}`.trim(),
      profileName: p.ProfileName ?? null,
    });
  } else {
    const mapped = mapTwilioMessageStatus(status);
    if (mapped) await applyStatusUpdate('twilio', String(p.MessageSid), mapped, p.ErrorCode ? `Twilio error ${p.ErrorCode}${p.ErrorMessage ? `: ${p.ErrorMessage}` : ''}` : null, conn.tenantId);
  }
  res.type('text/xml').send('<?xml version="1.0" encoding="UTF-8"?><Response></Response>');
});
