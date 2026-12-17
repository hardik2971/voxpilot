import { Router } from 'express';
import Papa from 'papaparse';
import { and, asc, desc, eq, ilike, inArray, isNotNull, isNull, or, sql, type SQL } from 'drizzle-orm';
import { contactImportSchema, contactInputSchema, suppressionInputSchema, updateContactSchema } from '@voxpilot/shared';
import { db } from '../db/client';
import { appointments, callInsights, calls, campaignContacts, campaigns, contactImports, contacts, suppressionEntries, tasks, tenants } from '../db/schema';
import { toCsv } from '../lib/csv';
import { badRequest, conflict, notFound } from '../lib/errors';
import { normalizePhone } from '../lib/phone';
import { requirePermission, requireTenant, tid } from '../middleware/auth';
import { paged, pagination, parse, parsePatch } from '../middleware/http';
import { audit } from '../services/audit';
import { emitEvent } from '../services/events';
import { assertWithinLimit, getPlanForTenant, usageCount } from '../services/limits';

export const contactsRouter = Router();
contactsRouter.use(requireTenant);

async function tenantCountry(tenantId: string) {
  const [t] = await db.select({ country: tenants.country }).from(tenants).where(eq(tenants.id, tenantId));
  return t?.country ?? 'US';
}

export function contactFilters(tenantId: string, q: Record<string, unknown>): SQL[] {
  const where: SQL[] = [eq(contacts.tenantId, tenantId)];
  if (q.archived === 'true') where.push(isNotNull(contacts.archivedAt));
  else where.push(isNull(contacts.archivedAt));
  const search = String(q.q ?? '').trim();
  if (search) {
    const like = `%${search}%`;
    where.push(or(ilike(contacts.firstName, like), ilike(contacts.lastName, like), ilike(contacts.email, like), ilike(contacts.company, like), ilike(contacts.phoneE164, `%${search.replace(/[^\d+]/g, '')}%`))!);
  }
  if (q.tag) where.push(sql`${contacts.tags} @> ${JSON.stringify([String(q.tag)])}::jsonb`);
  if (q.stage) where.push(eq(contacts.leadStage, String(q.stage)));
  if (q.consent) where.push(eq(contacts.consentStatus, String(q.consent)));
  if (q.temperature) where.push(eq(contacts.leadTemperature, String(q.temperature)));
  return where;
}

contactsRouter.get('/contacts', requirePermission('contacts.view'), async (req, res) => {
  const { page, pageSize, offset } = pagination(req.query);
  const where = and(...contactFilters(tid(req), req.query));
  const sort = String(req.query.sort ?? 'created');
  const order = sort === 'name' ? asc(contacts.firstName) : sort === 'score' ? sql`${contacts.leadScore} desc nulls last` : sort === 'lastCalled' ? sql`${contacts.lastCalledAt} desc nulls last` : desc(contacts.createdAt);
  const [total] = await db.select({ n: sql<number>`count(*)::int` }).from(contacts).where(where);
  const items = await db.select().from(contacts).where(where).orderBy(order).limit(pageSize).offset(offset);
  const supp = items.length
    ? new Set((await db.select({ p: suppressionEntries.phoneE164 }).from(suppressionEntries).where(and(eq(suppressionEntries.tenantId, tid(req)), inArray(suppressionEntries.phoneE164, items.map((i) => i.phoneE164))))).map((r) => r.p))
    : new Set<string>();
  res.json(paged(items.map((c) => ({ ...c, suppressed: supp.has(c.phoneE164) })), total?.n ?? 0, page, pageSize));
});

contactsRouter.get('/contacts/tags', requirePermission('contacts.view'), async (req, res) => {
  const rows = await db.execute(sql`SELECT tag, count(*)::int AS n FROM contacts, jsonb_array_elements_text(tags) AS tag WHERE tenant_id = ${tid(req)} AND archived_at IS NULL GROUP BY tag ORDER BY n DESC LIMIT 100`);
  res.json({ items: ((rows as any).rows ?? rows) as { tag: string; n: number }[] });
});

contactsRouter.post('/contacts', requirePermission('contacts.manage'), async (req, res) => {
  const input = parse(contactInputSchema, req.body);
  const phone = normalizePhone(input.phone, input.country ?? (await tenantCountry(tid(req))));
  if (!phone.ok) throw badRequest(phone.reason);
  await assertWithinLimit(tid(req), 'contacts');
  const [dup] = await db.select({ id: contacts.id }).from(contacts).where(and(eq(contacts.tenantId, tid(req)), eq(contacts.phoneE164, phone.e164)));
  if (dup) throw conflict('A contact with this phone number already exists', { contactId: dup.id });
  const [c] = await db
    .insert(contacts)
    .values({
      tenantId: tid(req),
      firstName: input.firstName,
      lastName: input.lastName,
      phoneE164: phone.e164,
      email: input.email || null,
      company: input.company ?? null,
      tags: input.tags ?? [],
      timezone: input.timezone ?? null,
      country: phone.country ?? input.country ?? null,
      customFields: input.customFields ?? {},
      consentStatus: input.consentStatus ?? 'unknown',
      consentSource: input.consentSource ?? null,
      consentPurpose: input.consentPurpose ?? null,
      consentEvidence: input.consentEvidence ?? null,
      consentAt: input.consentStatus === 'granted' ? new Date() : null,
      leadStage: input.leadStage ?? 'new',
      notes: input.notes ?? null,
      ownerId: req.auth!.userId,
    })
    .returning();
  await audit(req, 'contacts.created', { type: 'contact', id: c!.id });
  res.status(201).json(c);
});

contactsRouter.get('/contacts/:id', requirePermission('contacts.view'), async (req, res) => {
  const [c] = await db.select().from(contacts).where(and(eq(contacts.id, String(req.params.id)), eq(contacts.tenantId, tid(req))));
  if (!c) throw notFound('Contact');
  const history = await db
    .select({ id: calls.id, status: calls.status, disposition: calls.disposition, direction: calls.direction, durationSec: calls.durationSec, createdAt: calls.createdAt, campaignName: campaigns.name, summary: callInsights.summary, sentiment: callInsights.sentiment, leadScore: callInsights.leadScore })
    .from(calls)
    .leftJoin(campaigns, eq(campaigns.id, calls.campaignId))
    .leftJoin(callInsights, eq(callInsights.callId, calls.id))
    .where(and(eq(calls.contactId, c.id), eq(calls.tenantId, tid(req))))
    .orderBy(desc(calls.createdAt))
    .limit(50);
  const appts = await db.select().from(appointments).where(and(eq(appointments.contactId, c.id), eq(appointments.tenantId, tid(req)))).orderBy(desc(appointments.startsAt));
  const openTasks = await db.select().from(tasks).where(and(eq(tasks.contactId, c.id), eq(tasks.tenantId, tid(req)))).orderBy(desc(tasks.createdAt));
  const [supp] = await db.select().from(suppressionEntries).where(and(eq(suppressionEntries.tenantId, tid(req)), eq(suppressionEntries.phoneE164, c.phoneE164)));
  const camps = await db.select({ id: campaigns.id, name: campaigns.name, status: campaignContacts.status, attempts: campaignContacts.attempts }).from(campaignContacts).innerJoin(campaigns, eq(campaigns.id, campaignContacts.campaignId)).where(eq(campaignContacts.contactId, c.id));
  res.json({ ...c, calls: history, appointments: appts, tasks: openTasks, suppression: supp ?? null, campaigns: camps });
});

contactsRouter.patch('/contacts/:id', requirePermission('contacts.manage'), async (req, res) => {
  const [c] = await db.select().from(contacts).where(and(eq(contacts.id, String(req.params.id)), eq(contacts.tenantId, tid(req))));
  if (!c) throw notFound('Contact');
  const input = parsePatch(updateContactSchema, req.body);
  const patch: Partial<typeof contacts.$inferInsert> = { updatedAt: new Date() };
  if (input.phone) {
    const phone = normalizePhone(input.phone, input.country ?? c.country ?? (await tenantCountry(tid(req))));
    if (!phone.ok) throw badRequest(phone.reason);
    patch.phoneE164 = phone.e164;
    patch.country = phone.country ?? c.country;
  }
  for (const k of ['firstName', 'lastName', 'company', 'tags', 'timezone', 'customFields', 'consentSource', 'consentPurpose', 'consentEvidence', 'leadStage', 'notes', 'leadTemperature', 'leadScore'] as const) {
    if (input[k] !== undefined) (patch as any)[k] = input[k];
  }
  if (input.email !== undefined) patch.email = input.email || null;
  if (input.consentStatus && input.consentStatus !== c.consentStatus) {
    patch.consentStatus = input.consentStatus;
    patch.consentAt = new Date();
  }
  if (input.archived !== undefined) patch.archivedAt = input.archived ? new Date() : null;
  const [updated] = await db.update(contacts).set(patch).where(eq(contacts.id, c.id)).returning();
  await audit(req, input.consentStatus ? 'contacts.consent_changed' : 'contacts.updated', { type: 'contact', id: c.id }, { fields: Object.keys(input), consent: input.consentStatus });
  await emitEvent(tid(req), 'contact.updated', { contactId: c.id, fields: Object.keys(input), contact: { id: c.id, phone: updated!.phoneE164, leadStage: updated!.leadStage, tags: updated!.tags } });
  res.json(updated);
});

contactsRouter.post('/contacts/bulk', requirePermission('contacts.manage'), async (req, res) => {
  const body = req.body as { ids?: string[]; action?: string; value?: string };
  const ids = (body.ids ?? []).slice(0, 5000);
  if (!ids.length) throw badRequest('No contacts selected');
  const scope = and(eq(contacts.tenantId, tid(req)), inArray(contacts.id, ids));
  switch (body.action) {
    case 'archive':
      await db.update(contacts).set({ archivedAt: new Date() }).where(scope);
      break;
    case 'unarchive':
      await db.update(contacts).set({ archivedAt: null }).where(scope);
      break;
    case 'stage':
      await db.update(contacts).set({ leadStage: String(body.value), updatedAt: new Date() }).where(scope);
      break;
    case 'consent':
      await db.update(contacts).set({ consentStatus: String(body.value), consentAt: new Date(), consentSource: 'bulk update' }).where(scope);
      break;
    case 'tag':
      await db.update(contacts).set({ tags: sql`(SELECT jsonb_agg(DISTINCT x) FROM jsonb_array_elements(${contacts.tags} || ${JSON.stringify([String(body.value).slice(0, 40)])}::jsonb) x)` }).where(scope);
      break;
    default:
      throw badRequest('Unknown bulk action');
  }
  await audit(req, `contacts.bulk_${body.action}`, { type: 'contact', id: null }, { count: ids.length, value: body.value });
  res.json({ ok: true, count: ids.length });
});

/** CSV import with mapping, validation, dedupe, consent flagging and a full report. `dryRun` returns the preview. */
contactsRouter.post('/contacts/imports', requirePermission('contacts.manage'), async (req, res) => {
  const input = parse(contactImportSchema, req.body);
  const parsed = Papa.parse<Record<string, string>>(input.csv, { header: true, skipEmptyLines: 'greedy', transformHeader: (h) => h.trim() });
  if (!parsed.data.length) throw badRequest('The CSV file has no data rows');
  if (parsed.data.length > 50_000) throw badRequest('Import up to 50,000 rows at a time');
  const m = input.mapping;
  if (!m.phone) throw badRequest('Map a column to Phone');
  const tenantId = tid(req);
  const suppressed = new Set((await db.select({ p: suppressionEntries.phoneE164 }).from(suppressionEntries).where(eq(suppressionEntries.tenantId, tenantId))).map((r) => r.p));
  const existing = new Map((await db.select({ id: contacts.id, p: contacts.phoneE164 }).from(contacts).where(eq(contacts.tenantId, tenantId))).map((r) => [r.p, r.id]));
  const seen = new Set<string>();
  const issues: { row: number; reason: string; value?: string }[] = [];
  const totals = { rows: parsed.data.length, valid: 0, created: 0, updated: 0, duplicates: 0, invalid: 0, suppressed: 0, consentUnknown: 0 };
  const toInsert: (typeof contacts.$inferInsert)[] = [];
  const toUpdate: { id: string; values: Partial<typeof contacts.$inferInsert> }[] = [];
  const preview: Record<string, unknown>[] = [];
  const get = (row: Record<string, string>, key: string) => (m[key] ? String(row[m[key]!] ?? '').trim() : '');
  const consentMap: Record<string, string> = { yes: 'granted', y: 'granted', true: 'granted', granted: 'granted', opted_in: 'granted', 'opt-in': 'granted', no: 'denied', n: 'denied', false: 'denied', denied: 'denied', revoked: 'revoked' };

  parsed.data.forEach((row, i) => {
    const rowNo = i + 2;
    const rawPhone = get(row, 'phone');
    const phone = normalizePhone(rawPhone, get(row, 'country') || input.defaultCountry);
    if (!phone.ok) {
      totals.invalid++;
      issues.push({ row: rowNo, reason: phone.reason, value: rawPhone.slice(0, 40) });
      return;
    }
    if (seen.has(phone.e164)) {
      totals.duplicates++;
      issues.push({ row: rowNo, reason: 'Duplicate phone within file', value: phone.e164 });
      return;
    }
    seen.add(phone.e164);
    totals.valid++;
    const consentRaw = get(row, 'consent').toLowerCase();
    const consentStatus = consentMap[consentRaw] ?? input.defaultConsent;
    if (consentStatus === 'unknown') totals.consentUnknown++;
    if (suppressed.has(phone.e164)) {
      totals.suppressed++;
      issues.push({ row: rowNo, reason: 'On do-not-call list (kept, but will never be dialed)', value: phone.e164 });
    }
    const custom: Record<string, string> = {};
    for (const [field, col] of Object.entries(m)) if (field.startsWith('custom:') && col) custom[field.slice(7)] = String(row[col] ?? '').slice(0, 500);
    const tagsCol = get(row, 'tags');
    const values = {
      tenantId,
      firstName: get(row, 'firstName') || (get(row, 'name').split(' ')[0] ?? ''),
      lastName: get(row, 'lastName') || get(row, 'name').split(' ').slice(1).join(' '),
      phoneE164: phone.e164,
      email: get(row, 'email').toLowerCase() || null,
      company: get(row, 'company') || null,
      tags: [...new Set([...input.tags, ...(tagsCol ? tagsCol.split(/[;|,]/).map((t) => t.trim()).filter(Boolean) : [])])].slice(0, 20),
      timezone: get(row, 'timezone') || null,
      country: phone.country ?? null,
      customFields: custom,
      consentStatus,
      consentSource: consentStatus !== 'unknown' ? input.consentSource || `CSV import: ${input.fileName}` : null,
      consentAt: consentStatus === 'granted' ? new Date() : null,
    };
    if (preview.length < 10) preview.push({ row: rowNo, ...values, suppressed: suppressed.has(phone.e164), exists: existing.has(phone.e164) });
    const existingId = existing.get(phone.e164);
    if (existingId) {
      totals.duplicates++;
      if (input.duplicateStrategy === 'update') {
        totals.updated++;
        const { tenantId: _t, phoneE164: _p, ...rest } = values;
        toUpdate.push({ id: existingId, values: rest });
      } else issues.push({ row: rowNo, reason: 'Already exists in contacts (skipped)', value: phone.e164 });
      return;
    }
    totals.created++;
    toInsert.push(values);
  });

  if (input.dryRun) return res.json({ dryRun: true, totals, issues: issues.slice(0, 200), preview });

  const plan = await getPlanForTenant(tenantId);
  const limit = plan?.limits?.contacts ?? -1;
  if (limit >= 0 && (await usageCount(tenantId, 'contacts')) + toInsert.length > limit) throw badRequest(`This import would exceed your plan's ${limit} contact limit. Upgrade or import fewer rows.`);

  await db.transaction(async (tx) => {
    for (let i = 0; i < toInsert.length; i += 500) await tx.insert(contacts).values(toInsert.slice(i, i + 500)).onConflictDoNothing();
    for (const u of toUpdate) await tx.update(contacts).set({ ...u.values, updatedAt: new Date() }).where(and(eq(contacts.id, u.id), eq(contacts.tenantId, tenantId)));
  });
  const [imp] = await db.insert(contactImports).values({ tenantId, fileName: input.fileName, status: 'completed', mapping: m, totals, issues: issues.slice(0, 500), createdBy: req.auth!.userId }).returning();
  await audit(req, 'contacts.imported', { type: 'contact_import', id: imp!.id }, totals);
  res.status(201).json({ ...imp, preview });
});

contactsRouter.get('/contacts/imports', requirePermission('contacts.view'), async (req, res) => {
  res.json({ items: await db.select().from(contactImports).where(eq(contactImports.tenantId, tid(req))).orderBy(desc(contactImports.createdAt)).limit(50) });
});

contactsRouter.get('/contacts/imports/:importId', requirePermission('contacts.view'), async (req, res) => {
  const [imp] = await db.select().from(contactImports).where(and(eq(contactImports.id, String(req.params.importId)), eq(contactImports.tenantId, tid(req))));
  if (!imp) throw notFound('Import');
  res.json(imp);
});

/** Export is permission-checked, audited and formula-escaped. */
contactsRouter.get('/contacts/export/csv', requirePermission('contacts.export'), async (req, res) => {
  const rows = await db.select().from(contacts).where(and(...contactFilters(tid(req), req.query))).orderBy(desc(contacts.createdAt)).limit(100_000);
  await audit(req, 'contacts.exported', { type: 'contact', id: null }, { count: rows.length, filters: req.query });
  res.setHeader('content-type', 'text/csv; charset=utf-8');
  res.setHeader('content-disposition', `attachment; filename="contacts-${new Date().toISOString().slice(0, 10)}.csv"`);
  res.send(
    toCsv(
      ['First name', 'Last name', 'Phone', 'Email', 'Company', 'Tags', 'Lead stage', 'Lead score', 'Temperature', 'Consent', 'Consent source', 'Last called', 'Created'],
      rows.map((c) => [c.firstName, c.lastName, c.phoneE164, c.email, c.company, c.tags.join('; '), c.leadStage, c.leadScore, c.leadTemperature, c.consentStatus, c.consentSource, c.lastCalledAt, c.createdAt]),
    ),
  );
});

// ---- Do-not-call / suppression list
contactsRouter.get('/suppression', requirePermission('contacts.view'), async (req, res) => {
  const { page, pageSize, offset } = pagination(req.query);
  const q = String(req.query.q ?? '').replace(/[^\d+]/g, '');
  const where = and(eq(suppressionEntries.tenantId, tid(req)), q ? ilike(suppressionEntries.phoneE164, `%${q}%`) : undefined);
  const [total] = await db.select({ n: sql<number>`count(*)::int` }).from(suppressionEntries).where(where);
  const items = await db.select().from(suppressionEntries).where(where).orderBy(desc(suppressionEntries.createdAt)).limit(pageSize).offset(offset);
  res.json(paged(items, total?.n ?? 0, page, pageSize));
});

contactsRouter.post('/suppression', requirePermission('contacts.manage'), async (req, res) => {
  const input = parse(suppressionInputSchema, req.body);
  const phone = normalizePhone(input.phone, await tenantCountry(tid(req)));
  if (!phone.ok) throw badRequest(phone.reason);
  const [row] = await db.insert(suppressionEntries).values({ tenantId: tid(req), phoneE164: phone.e164, reason: input.reason, source: 'manual', createdBy: req.auth!.userId }).onConflictDoNothing().returning();
  await db.update(contacts).set({ consentStatus: 'revoked', updatedAt: new Date() }).where(and(eq(contacts.tenantId, tid(req)), eq(contacts.phoneE164, phone.e164)));
  await db
    .update(campaignContacts)
    .set({ status: 'skipped', skipReason: 'Added to do-not-call list' })
    .where(and(eq(campaignContacts.tenantId, tid(req)), inArray(campaignContacts.status, ['pending', 'retry_scheduled']), inArray(campaignContacts.contactId, db.select({ id: contacts.id }).from(contacts).where(and(eq(contacts.tenantId, tid(req)), eq(contacts.phoneE164, phone.e164))))));
  await audit(req, 'suppression.added', { type: 'suppression', id: row?.id ?? null }, { phone: phone.e164 });
  res.status(201).json(row ?? { phoneE164: phone.e164, existing: true });
});

contactsRouter.delete('/suppression/:id', requirePermission('contacts.manage'), async (req, res) => {
  const [row] = await db.delete(suppressionEntries).where(and(eq(suppressionEntries.id, String(req.params.id)), eq(suppressionEntries.tenantId, tid(req)))).returning();
  if (!row) throw notFound('Suppression entry');
  await audit(req, 'suppression.removed', { type: 'suppression', id: row.id }, { phone: row.phoneE164 });
  res.json({ ok: true });
});
