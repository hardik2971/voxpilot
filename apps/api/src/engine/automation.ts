import { and, eq, sql } from 'drizzle-orm';
import { appendSheetActionSchema, sendWhatsAppActionSchema, WEBHOOK_PAYLOAD_VERSION, type WorkflowConditionOp } from '@voxpilot/shared';
import { db } from '../db/client';
import { contacts, domainEvents, suppressionEntries, tasks, tenants, webhookDeliveries, webhookEndpoints, workflowRuns, workflows } from '../db/schema';
import { decrypt, hmacSha256Hex } from '../lib/crypto';
import { logger } from '../lib/logger';
import { SsrfError, assertPublicUrl } from '../lib/ssrf';
import { addMinutes } from '../lib/time';
import { enqueue, registerJob } from '../queue/queue';
import { emitEvent, MAX_EVENT_DEPTH } from '../services/events';
import { appendSheetRow } from '../services/google';
import { contactPayload, sendWhatsApp } from '../services/messaging';
import { enqueueEventHooks } from './hooks';

// --------------------------------------------------------------- Outbound webhook signing

/** Header: VoxPilot-Signature: t=<unix>,v1=<hex HMAC-SHA256(secret, `${t}.${body}`)> */
export function signWebhook(secret: string, body: string, t = Math.floor(Date.now() / 1000)) {
  return `t=${t},v1=${hmacSha256Hex(secret, `${t}.${body}`)}`;
}

export function buildEnvelope(event: typeof domainEvents.$inferSelect) {
  return {
    id: event.id,
    type: event.type,
    version: (event.payload as any)?.version ?? WEBHOOK_PAYLOAD_VERSION,
    createdAt: event.createdAt.toISOString(),
    tenantId: event.tenantId,
    data: (event.payload as any)?.data ?? {},
  };
}

// --------------------------------------------------------------- Fan-out

export async function dispatchEvent(eventId: string) {
  const [event] = await db.select().from(domainEvents).where(eq(domainEvents.id, eventId));
  if (!event || event.processedAt || !event.tenantId) {
    if (event && !event.processedAt) await db.update(domainEvents).set({ processedAt: new Date() }).where(eq(domainEvents.id, eventId));
    return;
  }
  const envelope = buildEnvelope(event);
  const endpoints = await db.select().from(webhookEndpoints).where(and(eq(webhookEndpoints.tenantId, event.tenantId), eq(webhookEndpoints.isActive, true)));
  for (const ep of endpoints) {
    if (!(ep.enabledEvents ?? []).includes(event.type)) continue;
    if (!matchesEndpointFilters(ep.filters, envelope.data as Record<string, any>)) continue;
    const [d] = await db
      .insert(webhookDeliveries)
      .values({ tenantId: event.tenantId, endpointId: ep.id, eventId: event.id, eventType: event.type, payload: envelope, dedupeKey: `${ep.id}:${event.id}`, status: 'pending' })
      .onConflictDoNothing()
      .returning({ id: webhookDeliveries.id });
    if (d) await enqueue('webhooks.deliver', { deliveryId: d.id }, { tenantId: event.tenantId, dedupeKey: `deliver:${d.id}:1`, maxAttempts: 1 });
  }
  if (event.depth < MAX_EVENT_DEPTH) {
    const flows = await db.select().from(workflows).where(and(eq(workflows.tenantId, event.tenantId), eq(workflows.trigger, event.type), eq(workflows.isActive, true)));
    for (const wf of flows) await enqueue('workflows.run', { workflowId: wf.id, eventId: event.id }, { tenantId: event.tenantId, dedupeKey: `wf:${wf.id}:${event.id}`, maxAttempts: 3 });
  }
  await enqueueEventHooks(event);
  await db.update(domainEvents).set({ processedAt: new Date() }).where(eq(domainEvents.id, eventId));
}

/** Endpoints may narrow delivery to specific forms, flow nodes or agents (empty list = no filter). */
export function matchesEndpointFilters(filters: { formIds?: string[]; nodeIds?: string[]; agentIds?: string[] } | null | undefined, data: Record<string, any>): boolean {
  if (!filters) return true;
  const formId = data.form?.id ?? data.formId ?? data.submission?.formId;
  const nodeId = data.nodeId ?? data.submission?.nodeId ?? data.flow?.nodeId;
  const agentId = data.agent?.id ?? data.agentId ?? data.call?.agentId;
  if (filters.formIds?.length && !(formId && filters.formIds.includes(formId))) return false;
  if (filters.nodeIds?.length && !(nodeId && filters.nodeIds.includes(nodeId))) return false;
  if (filters.agentIds?.length && !(agentId && filters.agentIds.includes(agentId))) return false;
  return true;
}

// --------------------------------------------------------------- Delivery with retries

const MAX_DELIVERY_ATTEMPTS = 6;

export async function deliverWebhook(deliveryId: string) {
  const [d] = await db.select().from(webhookDeliveries).where(eq(webhookDeliveries.id, deliveryId));
  if (!d || d.status === 'succeeded') return;
  const [ep] = await db.select().from(webhookEndpoints).where(eq(webhookEndpoints.id, d.endpointId));
  if (!ep) return;
  const body = JSON.stringify(d.payload);
  const attempt = d.attemptCount + 1;
  let status: number | null = null;
  let respBody = '';
  let error: string | null = null;
  try {
    await assertPublicUrl(ep.url);
    const secret = decrypt(ep.encryptedSecret);
    const ctrl = new AbortController();
    const timer = setTimeout(() => ctrl.abort(), 10_000);
    try {
      const res = await fetch(ep.url, {
        method: 'POST',
        redirect: 'manual',
        signal: ctrl.signal,
        headers: {
          'content-type': 'application/json',
          'user-agent': 'VoxPilot-Webhooks/1.0',
          'voxpilot-event-id': d.eventId,
          'voxpilot-event-type': d.eventType,
          'voxpilot-delivery-id': d.id,
          'voxpilot-signature': signWebhook(secret, body),
        },
        body,
      });
      status = res.status;
      respBody = (await res.text()).slice(0, 1000);
    } finally {
      clearTimeout(timer);
    }
    if (status < 200 || status >= 300) error = `Endpoint responded with HTTP ${status}`;
  } catch (err) {
    error = err instanceof SsrfError ? `Blocked: ${err.message}` : (err as Error).name === 'AbortError' ? 'Timed out after 10s' : (err as Error).message;
  }
  const ok = !error;
  const retry = !ok && attempt < MAX_DELIVERY_ATTEMPTS && !(error ?? '').startsWith('Blocked');
  const nextAt = retry ? addMinutes(new Date(), Math.min(360, 2 ** attempt)) : null;
  await db
    .update(webhookDeliveries)
    .set({ status: ok ? 'succeeded' : retry ? 'retrying' : 'failed', attemptCount: attempt, responseStatus: status, responseBody: respBody, error, lastAttemptAt: new Date(), nextAttemptAt: nextAt })
    .where(eq(webhookDeliveries.id, d.id));
  await db
    .update(webhookEndpoints)
    .set({ lastDeliveryAt: new Date(), failureCount: ok ? 0 : sql`${webhookEndpoints.failureCount} + 1` })
    .where(eq(webhookEndpoints.id, ep.id));
  if (retry) await enqueue('webhooks.deliver', { deliveryId: d.id }, { tenantId: d.tenantId, runAt: nextAt!, dedupeKey: `deliver:${d.id}:${attempt + 1}`, maxAttempts: 1 });
}

// --------------------------------------------------------------- Workflows

export function getPath(obj: unknown, path: string): unknown {
  return path.split('.').reduce<any>((o, k) => (o == null ? undefined : o[k]), obj);
}

export function evalCondition(actual: unknown, op: WorkflowConditionOp, expected: unknown): boolean {
  const num = (v: unknown) => (typeof v === 'number' ? v : Number(v));
  switch (op) {
    case 'exists':
      return actual !== undefined && actual !== null && actual !== '';
    case 'eq':
      return String(actual) === String(expected);
    case 'neq':
      return String(actual) !== String(expected);
    case 'gt':
      return num(actual) > num(expected);
    case 'gte':
      return num(actual) >= num(expected);
    case 'lt':
      return num(actual) < num(expected);
    case 'lte':
      return num(actual) <= num(expected);
    case 'contains':
      return Array.isArray(actual) ? actual.map(String).includes(String(expected)) : String(actual ?? '').toLowerCase().includes(String(expected ?? '').toLowerCase());
  }
}

export async function runWorkflow(workflowId: string, eventId: string) {
  const [wf] = await db.select().from(workflows).where(eq(workflows.id, workflowId));
  const [event] = await db.select().from(domainEvents).where(eq(domainEvents.id, eventId));
  if (!wf || !event || wf.tenantId !== event.tenantId) return;
  const data = (event.payload as any)?.data ?? {};
  const def = wf.definition as { match: 'all' | 'any'; conditions: { field: string; op: WorkflowConditionOp; value?: unknown }[]; actions: { type: string; config: Record<string, any> }[] };
  // Idempotency: a workflow runs at most once per event.
  const [run] = await db
    .insert(workflowRuns)
    .values({ workflowId, tenantId: wf.tenantId, workflowVersion: wf.version, eventId, status: 'running', input: data })
    .onConflictDoNothing()
    .returning();
  if (!run) return;
  const results = (def.conditions ?? []).map((c) => evalCondition(getPath(data, c.field), c.op, c.value));
  const pass = !results.length || (def.match === 'any' ? results.some(Boolean) : results.every(Boolean));
  if (!pass) {
    await db.update(workflowRuns).set({ status: 'skipped', output: { conditions: results }, finishedAt: new Date() }).where(eq(workflowRuns.id, run.id));
    return;
  }
  const outputs: Record<string, unknown>[] = [];
  try {
    for (const action of def.actions ?? []) outputs.push({ type: action.type, ...(await runAction(wf.tenantId, action, data, event)) });
    await db.update(workflowRuns).set({ status: 'succeeded', output: { conditions: results, actions: outputs }, finishedAt: new Date() }).where(eq(workflowRuns.id, run.id));
  } catch (err) {
    await db.update(workflowRuns).set({ status: 'failed', error: (err as Error).message, output: { conditions: results, actions: outputs }, finishedAt: new Date() }).where(eq(workflowRuns.id, run.id));
    logger.warn({ workflowId, err: (err as Error).message }, 'workflow failed');
  }
}

async function runAction(tenantId: string, action: { type: string; config: Record<string, any> }, data: any, event: typeof domainEvents.$inferSelect): Promise<Record<string, unknown>> {
  const contactId: string | undefined = data?.contact?.id ?? data?.contactId;
  switch (action.type) {
    case 'send_webhook': {
      const url = String(action.config.url ?? '');
      await assertPublicUrl(url).catch((e) => {
        throw new Error(`Webhook action blocked: ${(e as Error).message}`);
      });
      const body = JSON.stringify(buildEnvelope(event));
      const post = await fetch(url, { method: 'POST', headers: { 'content-type': 'application/json', 'voxpilot-event-id': event.id }, body, redirect: 'manual', signal: AbortSignal.timeout(10_000) });
      if (!post.ok) throw new Error(`Webhook action got HTTP ${post.status}`);
      return { status: post.status };
    }
    case 'create_task': {
      if (!contactId) return { skipped: 'no contact in event' };
      const dueInHours = Number(action.config.dueInHours ?? 24);
      const [t] = await db
        .insert(tasks)
        .values({
          tenantId,
          contactId,
          callId: data?.call?.id ?? null,
          type: action.config.taskType ?? 'callback',
          title: String(action.config.title ?? 'Follow up with {{name}}').replace('{{name}}', `${data?.contact?.firstName ?? ''} ${data?.contact?.lastName ?? ''}`.trim() || 'contact'),
          dueAt: new Date(Date.now() + dueInHours * 3600_000),
          source: 'workflow',
          dedupeKey: `wf-task:${event.id}:${action.config.title ?? ''}`,
        })
        .onConflictDoNothing()
        .returning({ id: tasks.id });
      return { taskId: t?.id ?? 'duplicate' };
    }
    case 'update_lead_stage': {
      if (!contactId) return { skipped: 'no contact in event' };
      await db.update(contacts).set({ leadStage: String(action.config.stage ?? 'qualified'), updatedAt: new Date() }).where(and(eq(contacts.id, contactId), eq(contacts.tenantId, tenantId)));
      await emitEvent(tenantId, 'contact.updated', { contactId, change: 'lead_stage', stage: action.config.stage, source: 'workflow' }, { depth: event.depth + 1, dedupeKey: `wf-stage:${event.id}:${contactId}` });
      return { stage: action.config.stage };
    }
    case 'add_tag': {
      if (!contactId) return { skipped: 'no contact in event' };
      const tag = String(action.config.tag ?? '').trim().slice(0, 40);
      if (!tag) return { skipped: 'empty tag' };
      const [c] = await db.select({ tags: contacts.tags }).from(contacts).where(and(eq(contacts.id, contactId), eq(contacts.tenantId, tenantId)));
      if (c && !c.tags.includes(tag)) await db.update(contacts).set({ tags: [...c.tags, tag], updatedAt: new Date() }).where(eq(contacts.id, contactId));
      return { tag };
    }
    case 'add_to_suppression': {
      const phone = data?.contact?.phone;
      if (!phone) return { skipped: 'no phone in event' };
      await db.insert(suppressionEntries).values({ tenantId, phoneE164: phone, reason: String(action.config.reason ?? 'Added by workflow'), source: 'workflow' }).onConflictDoNothing();
      return { suppressed: phone };
    }
    case 'send_whatsapp': {
      const cfg = sendWhatsAppActionSchema.safeParse(action.config ?? {});
      if (!cfg.success) throw new Error(`WhatsApp action is misconfigured: ${cfg.error.issues[0]?.message ?? 'invalid config'}`);
      if (!contactId) return { skipped: 'no contact in event' };
      const [c] = await db.select().from(contacts).where(and(eq(contacts.id, contactId), eq(contacts.tenantId, tenantId)));
      if (!c) return { skipped: 'contact not found' };
      const scope = await actionScope(tenantId, data, event, c);
      const templateId = cfg.data.templateId || null;
      const r = await sendWhatsApp({
        tenantId,
        contactId: c.id,
        templateId,
        templateVars: templateId ? cfg.data.templateVars.map((v) => fillPlaceholders(v, scope)) : [],
        body: templateId ? null : fillPlaceholders(cfg.data.body ?? '', scope),
        source: 'workflow',
        callId: data?.call?.id ?? null,
      });
      return { messageId: r.messageId, status: r.status };
    }
    case 'append_google_sheet': {
      const cfg = appendSheetActionSchema.safeParse(action.config ?? {});
      if (!cfg.success) throw new Error(`Google Sheet action is misconfigured: ${cfg.error.issues[0]?.message ?? 'invalid config'}`);
      const [c] = contactId ? await db.select().from(contacts).where(and(eq(contacts.id, contactId), eq(contacts.tenantId, tenantId))) : [];
      const scope = await actionScope(tenantId, data, event, c ?? null);
      const values = cfg.data.columns.map((col) => sheetCell(resolveScopePath(scope, col.path)));
      const r = await appendSheetRow(tenantId, { spreadsheetId: cfg.data.spreadsheetId, sheetName: cfg.data.sheetName, header: cfg.data.columns.map((col) => col.header), values, operation: 'workflow' });
      if (!r.ok) throw new Error(`Google Sheet append failed: ${r.message}`);
      return { mode: r.mode, columns: values.length, message: r.message };
    }
    default:
      return { skipped: `unknown action ${action.type}` };
  }
}

// --------------------------------------------------------------- Action templating helpers

interface ActionScope {
  data: Record<string, any>;
  event: { id: string; type: string; createdAt: string };
  timezone: string;
}

/** Event data plus the contact record (some events only carry contactId) and tenant timezone for date formatting. */
async function actionScope(tenantId: string, data: any, event: typeof domainEvents.$inferSelect, contact: typeof contacts.$inferSelect | null): Promise<ActionScope> {
  const [t] = await db.select({ timezone: tenants.timezone }).from(tenants).where(eq(tenants.id, tenantId));
  const base = data && typeof data === 'object' ? data : {};
  return {
    data: { ...base, contact: { ...(contactPayload(contact) ?? {}), ...(base.contact ?? {}) } },
    event: { id: event.id, type: event.type, createdAt: event.createdAt.toISOString() },
    timezone: t?.timezone || 'UTC',
  };
}

function resolveScopePath(scope: ActionScope, path: string): unknown {
  if (path.startsWith('$event.')) return (scope.event as Record<string, unknown>)[path.slice(7)];
  return getPath(scope.data, path);
}

const ISO_DATE = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}/;

function displayValue(v: unknown, timezone: string): string {
  if (v === undefined || v === null) return '';
  if (Array.isArray(v)) return v.map(String).join(', ');
  if (typeof v === 'object') return JSON.stringify(v);
  const s = String(v);
  if (ISO_DATE.test(s) && !Number.isNaN(Date.parse(s))) {
    try {
      return new Date(s).toLocaleString('en-US', { dateStyle: 'medium', timeStyle: 'short', timeZone: timezone }).replace(/[  ]/g, ' ');
    } catch {
      return s;
    }
  }
  return s;
}

/**
 * Replace {{name}}, {{first_name}}, {{last_name}}, {{phone}}, {{email}}, {{company}} and any event path
 * ({{call.disposition}}, {{startsAt}}, {{$event.type}}). Positional template markers ({{1}}) are left alone.
 */
export function fillPlaceholders(text: string, scope: ActionScope): string {
  const c = scope.data.contact ?? {};
  const aliases: Record<string, unknown> = {
    name: `${c.firstName ?? ''} ${c.lastName ?? ''}`.trim() || 'there',
    first_name: c.firstName || 'there',
    last_name: c.lastName ?? '',
    phone: c.phone ?? '',
    email: c.email ?? '',
    company: c.company ?? '',
  };
  return text.replace(/\{\{\s*([\w$.-]+)\s*\}\}/g, (whole, key: string) => {
    if (/^\d+$/.test(key)) return whole;
    const v = key in aliases ? aliases[key] : resolveScopePath(scope, key);
    return displayValue(v, scope.timezone);
  });
}

function sheetCell(v: unknown): string | number | boolean | null {
  if (v === undefined || v === null) return null;
  if (typeof v === 'number' || typeof v === 'boolean') return v;
  if (Array.isArray(v)) return v.map(String).join(', ');
  if (typeof v === 'object') return JSON.stringify(v);
  return String(v);
}

registerJob('events.dispatch', 'events', async (d: { eventId: string }) => dispatchEvent(d.eventId));
registerJob('webhooks.deliver', 'webhooks', async (d: { deliveryId: string }) => deliverWebhook(d.deliveryId));
registerJob('workflows.run', 'workflows', async (d: { workflowId: string; eventId: string }) => runWorkflow(d.workflowId, d.eventId));
