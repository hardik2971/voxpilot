import { and, eq, inArray } from 'drizzle-orm';
import { db } from '../db/client';
import { integrationConnections, messages, messageTemplates } from '../db/schema';
import { logger } from '../lib/logger';
import { connectionConfig, loadWhatsAppConnection, metaProviderFor, MessagingProviderError, providerForConnection } from '../providers/messaging';
import { SANDBOX_DELAYS } from '../providers/messaging/sandbox';
import { enqueue, registerJob } from '../queue/queue';
import { isForwardStatus, logWhatsAppSync, markFailed } from '../services/messaging';
import { onInterval } from './hooks';

type TemplateRow = typeof messageTemplates.$inferSelect;

// --------------------------------------------------------------- Outbound delivery

/** Durable send with retries. Permanent provider errors (or exhausted retries) mark the message failed and emit `message.failed`. */
export async function processSend(messageId: string, job?: { attempts: number; maxAttempts: number }) {
  const [m] = await db.select().from(messages).where(eq(messages.id, messageId));
  if (!m || m.direction !== 'outbound' || m.status !== 'queued') return;
  const conn = await loadWhatsAppConnection(m.tenantId);
  if (!conn || conn.status === 'disconnected') {
    await markFailed(m, 'WhatsApp was disconnected before the message could be sent');
    return;
  }
  const [template] = m.templateId ? await db.select().from(messageTemplates).where(and(eq(messageTemplates.id, m.templateId), eq(messageTemplates.tenantId, m.tenantId))) : [];
  try {
    const provider = await providerForConnection(conn);
    const res = await provider.send({
      to: m.toNumber,
      ...(template ? { template: { name: template.name, language: template.language, vars: m.templateVars ?? [], contentSid: template.providerTemplateId } } : { body: m.body }),
    });
    await db.update(messages).set({ status: 'sent', provider: provider.name, providerMessageId: res.providerMessageId, error: null, updatedAt: new Date() }).where(eq(messages.id, m.id));
    await logWhatsAppSync(m.tenantId, 'success', m.id, provider.name === 'simulator' ? 'Simulated send (sandbox — not delivered to a real phone)' : `Sent via ${provider.name}`);
    if (provider.name === 'simulator') {
      await enqueue('messages.sandbox_status', { messageId: m.id, status: 'delivered' }, { tenantId: m.tenantId, delayMs: SANDBOX_DELAYS.delivered, dedupeKey: `sbx:${m.id}:delivered` });
      await enqueue('messages.sandbox_status', { messageId: m.id, status: 'read' }, { tenantId: m.tenantId, delayMs: SANDBOX_DELAYS.read, dedupeKey: `sbx:${m.id}:read` });
    }
  } catch (e) {
    const message = (e as Error).message || 'Send failed';
    const retryable = e instanceof MessagingProviderError ? e.retryable : true;
    if (retryable && job && job.attempts < job.maxAttempts) {
      await db.update(messages).set({ error: `Retrying: ${message}`.slice(0, 1000), updatedAt: new Date() }).where(eq(messages.id, m.id));
      throw e;
    }
    await markFailed(m, message);
  }
}

async function sandboxStatus(messageId: string, status: 'delivered' | 'read') {
  const [m] = await db.select().from(messages).where(eq(messages.id, messageId));
  if (!m || m.provider !== 'simulator' || !isForwardStatus(m.status, status)) return;
  await db.update(messages).set({ status, updatedAt: new Date() }).where(eq(messages.id, m.id));
}

// --------------------------------------------------------------- Templates

/** Submit a template for review with the connected provider. Never throws; returns the resulting status. */
export async function submitTemplate(tenantId: string, t: TemplateRow): Promise<{ status: string; message: string }> {
  const conn = await loadWhatsAppConnection(tenantId);
  const set = async (patch: Partial<TemplateRow>) => {
    await db.update(messageTemplates).set({ ...patch, updatedAt: new Date() }).where(eq(messageTemplates.id, t.id));
  };
  if (!conn) {
    await set({ status: 'draft' });
    return { status: 'draft', message: 'Saved as draft — connect WhatsApp to submit it for approval.' };
  }
  const provider = connectionConfig(conn).provider;
  if (provider === 'meta') {
    try {
      const r = await metaProviderFor(conn).submitTemplate(t);
      await set({ status: r.status, providerTemplateId: r.id || null, rejectionReason: null });
      return { status: r.status, message: 'Submitted to Meta for review.' };
    } catch (e) {
      await set({ status: 'draft', rejectionReason: (e as Error).message.slice(0, 500) });
      return { status: 'draft', message: `Meta did not accept the template: ${(e as Error).message}` };
    }
  }
  if (provider === 'twilio') {
    const status = t.status === 'approved' && t.providerTemplateId ? 'approved' : 'pending';
    await set({ status });
    return { status, message: t.providerTemplateId ? 'Mark it approved once Twilio/Meta approve the Content template.' : 'Add the Twilio Content SID (HX…) for this template.' };
  }
  await set({ status: 'pending', rejectionReason: null });
  await enqueue('whatsapp.template_review', { templateId: t.id }, { tenantId, delayMs: SANDBOX_DELAYS.templateReview, dedupeKey: `tpl-review:${t.id}:${Date.now()}` });
  return { status: 'pending', message: 'Sandbox review — the template will be auto-approved in a few seconds.' };
}

/** Pull template statuses from Meta (no-op for sandbox / Twilio, whose approval is managed in VoxPilot). */
export async function syncTemplates(tenantId: string): Promise<{ provider: string; updated: number }> {
  const conn = await loadWhatsAppConnection(tenantId);
  if (!conn) return { provider: 'none', updated: 0 };
  const provider = connectionConfig(conn).provider;
  let updated = 0;
  if (provider === 'meta') {
    try {
      const remote = await metaProviderFor(conn).listTemplates();
      const local = await db.select().from(messageTemplates).where(eq(messageTemplates.tenantId, tenantId));
      for (const t of local) {
        const r = remote.find((x) => x.name === t.name && x.language === t.language);
        if (!r) continue;
        if (r.status !== t.status || r.id !== t.providerTemplateId || r.reason !== t.rejectionReason) {
          await db.update(messageTemplates).set({ status: r.status, providerTemplateId: r.id, rejectionReason: r.reason, updatedAt: new Date() }).where(eq(messageTemplates.id, t.id));
          updated++;
        }
      }
      await db.update(integrationConnections).set({ lastSyncAt: new Date(), lastError: null, updatedAt: new Date() }).where(eq(integrationConnections.id, conn.id));
    } catch (e) {
      await db.update(integrationConnections).set({ lastError: (e as Error).message.slice(0, 500), updatedAt: new Date() }).where(eq(integrationConnections.id, conn.id));
      throw e;
    }
  } else {
    await db.update(integrationConnections).set({ lastSyncAt: new Date(), updatedAt: new Date() }).where(eq(integrationConnections.id, conn.id));
  }
  return { provider, updated };
}

registerJob('messages.send', 'messaging', async (d: { messageId: string }, job) => processSend(d.messageId, job));
registerJob('messages.sandbox_status', 'messaging', async (d: { messageId: string; status: 'delivered' | 'read' }) => sandboxStatus(d.messageId, d.status));
registerJob('whatsapp.template_review', 'messaging', async (d: { templateId: string }) => {
  await db
    .update(messageTemplates)
    .set({ status: 'approved', rejectionReason: null, updatedAt: new Date() })
    .where(and(eq(messageTemplates.id, d.templateId), eq(messageTemplates.status, 'pending')));
});

/** Every 15 minutes: refresh Meta template statuses for workspaces with templates awaiting review. */
onInterval('whatsapp.template-sync', 15 * 60_000, async () => {
  const pending = await db.selectDistinct({ tenantId: messageTemplates.tenantId }).from(messageTemplates).where(inArray(messageTemplates.status, ['pending']));
  for (const { tenantId } of pending) {
    const conn = await loadWhatsAppConnection(tenantId);
    if (!conn || connectionConfig(conn).provider !== 'meta') continue;
    await syncTemplates(tenantId).catch((e) => logger.warn({ tenantId, err: (e as Error).message }, 'whatsapp template sync failed'));
  }
});
