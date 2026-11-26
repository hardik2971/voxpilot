import Papa from 'papaparse';
import { and, eq, inArray } from 'drizzle-orm';
import { bulkContactRowSchema, type BulkContactOptions, type BulkContactRow } from '@voxpilot/shared';
import { db } from '../db/client';
import { campaignContacts, contacts, suppressionEntries, tenants } from '../db/schema';
import { normalizePhone } from '../lib/phone';
import { getPlanForTenant, usageCount } from './limits';

/**
 * Bulk contact upsert shared by the public batch endpoint and async import jobs.
 * Rows are validated individually (one bad row never fails the batch), phone numbers are
 * normalized to E.164 like the single-contact API, matches are found by externalId / phone / email,
 * the do-not-call list is honoured (flagged, and `doNotCall: true` adds the number), and plan
 * contact limits apply to newly created rows only.
 */

export type RowStatus = 'created' | 'updated' | 'unchanged' | 'skipped' | 'error';
export interface RowResult {
  index: number;
  status: RowStatus;
  id?: string;
  matchedBy?: 'externalId' | 'phone' | 'email';
  phone?: string;
  suppressed?: boolean;
  errors?: { field: string; code: string; message: string }[];
}
export interface UpsertTotals {
  received: number;
  created: number;
  updated: number;
  unchanged: number;
  skipped: number;
  failed: number;
  suppressed: number;
  doNotCallAdded: number;
}

export const emptyTotals = (): UpsertTotals => ({ received: 0, created: 0, updated: 0, unchanged: 0, skipped: 0, failed: 0, suppressed: 0, doNotCallAdded: 0 });

export function addTotals(a: UpsertTotals, b: UpsertTotals): UpsertTotals {
  const out = { ...a };
  for (const k of Object.keys(out) as (keyof UpsertTotals)[]) out[k] += b[k] ?? 0;
  return out;
}

type ContactRow = typeof contacts.$inferSelect;
type Insert = typeof contacts.$inferInsert;

async function tenantCountry(tenantId: string) {
  const [t] = await db.select({ country: tenants.country }).from(tenants).where(eq(tenants.id, tenantId));
  return t?.country ?? 'US';
}

function chunks<T>(arr: T[], n: number): T[][] {
  const out: T[][] = [];
  for (let i = 0; i < arr.length; i += n) out.push(arr.slice(i, i + n));
  return out;
}

const same = (a: unknown, b: unknown) => JSON.stringify(a ?? null) === JSON.stringify(b ?? null);

export async function upsertContacts(
  tenantId: string,
  rawRows: unknown[],
  opts: BulkContactOptions,
  ctx: { userId: string | null; indexOffset?: number; sourceLabel: string },
): Promise<{ results: RowResult[]; totals: UpsertTotals }> {
  const offset = ctx.indexOffset ?? 0;
  const totals = emptyTotals();
  totals.received = rawRows.length;
  const results: RowResult[] = [];
  const defaultCountry = opts.defaultCountry ?? (await tenantCountry(tenantId));

  // 1. Validate + normalize each row.
  type Prepared = { index: number; row: BulkContactRow; phone: string | null; country: string | null };
  const prepared: Prepared[] = [];
  rawRows.forEach((raw, i) => {
    const index = offset + i;
    const parsed = bulkContactRowSchema.safeParse(raw);
    if (!parsed.success) {
      results.push({ index, status: 'error', errors: parsed.error.issues.slice(0, 5).map((iss) => ({ field: iss.path.join('.') || 'row', code: 'invalid', message: iss.message })) });
      return;
    }
    const row = parsed.data;
    let phone: string | null = null;
    let country: string | null = row.country ?? null;
    if (row.phone) {
      const p = normalizePhone(row.phone, row.country ?? defaultCountry);
      if (!p.ok) {
        results.push({ index, status: 'error', errors: [{ field: 'phone', code: 'invalid_phone', message: p.reason }] });
        return;
      }
      phone = p.e164;
      country = p.country ?? country;
    }
    if (!phone && !row.externalId && !row.email) {
      results.push({ index, status: 'error', errors: [{ field: 'phone', code: 'required', message: 'Each row needs a phone number (or an externalId/email that matches an existing contact)' }] });
      return;
    }
    prepared.push({ index, row, phone, country });
  });

  // 2. Load possible matches and the do-not-call list in bulk.
  const phones = [...new Set(prepared.map((p) => p.phone).filter((x): x is string => !!x))];
  const emails = [...new Set(prepared.map((p) => p.row.email).filter((x): x is string => !!x))];
  const exts = [...new Set(prepared.map((p) => p.row.externalId).filter((x): x is string => !!x))];
  const existing = new Map<string, ContactRow>();
  for (const part of chunks(phones, 500)) for (const c of await db.select().from(contacts).where(and(eq(contacts.tenantId, tenantId), inArray(contacts.phoneE164, part)))) existing.set(c.id, c);
  for (const part of chunks(emails, 500)) for (const c of await db.select().from(contacts).where(and(eq(contacts.tenantId, tenantId), inArray(contacts.email, part)))) existing.set(c.id, c);
  for (const part of chunks(exts, 500)) for (const c of await db.select().from(contacts).where(and(eq(contacts.tenantId, tenantId), inArray(contacts.externalId, part)))) existing.set(c.id, c);
  const byPhone = new Map<string, ContactRow>();
  const byEmail = new Map<string, ContactRow>();
  const byExt = new Map<string, ContactRow>();
  for (const c of existing.values()) {
    byPhone.set(c.phoneE164, c);
    if (c.externalId) byExt.set(c.externalId, c);
    if (c.email && (!byEmail.has(c.email) || (byEmail.get(c.email)!.archivedAt && !c.archivedAt))) byEmail.set(c.email, c);
  }
  const suppressed = new Set<string>();
  for (const part of chunks(phones, 500)) for (const s of await db.select({ p: suppressionEntries.phoneE164 }).from(suppressionEntries).where(and(eq(suppressionEntries.tenantId, tenantId), inArray(suppressionEntries.phoneE164, part)))) suppressed.add(s.p);

  // Plan limit for new contacts.
  const plan = await getPlanForTenant(tenantId);
  const limit = plan?.limits?.contacts ?? -1;
  let createAllowance = limit >= 0 ? Math.max(0, limit - (await usageCount(tenantId, 'contacts'))) : Number.POSITIVE_INFINITY;

  // 3. Decide per row.
  const seen = new Map<string, number>();
  const inserts: { index: number; values: Insert; dnc: boolean }[] = [];
  const updates: { index: number; id: string; patch: Partial<Insert>; dnc: boolean; phone: string; matchedBy: RowResult['matchedBy'] }[] = [];
  const now = new Date();
  for (const p of prepared) {
    const { row, index } = p;
    // externalId and phone are unique per workspace; email is not (households share addresses).
    const keys = [row.externalId ? `externalId:${row.externalId}` : null, p.phone ? `phone:${p.phone}` : null].filter((k): k is string => !!k);
    const dup = keys.find((k) => seen.has(k));
    if (dup) {
      results.push({ index, status: 'error', errors: [{ field: dup.split(':')[0]!, code: 'duplicate_in_batch', message: `Duplicate of row ${seen.get(dup)} in this request` }] });
      continue;
    }
    keys.forEach((k) => seen.set(k, index));

    let match: ContactRow | undefined;
    let matchedBy: RowResult['matchedBy'];
    for (const k of opts.matchBy) {
      const hit = k === 'externalId' ? (row.externalId ? byExt.get(row.externalId) : undefined) : k === 'phone' ? (p.phone ? byPhone.get(p.phone) : undefined) : row.email ? byEmail.get(row.email) : undefined;
      if (hit) {
        match = hit;
        matchedBy = k;
        break;
      }
    }
    const tagsFor = (base: string[]) => [...new Set([...(row.tags ?? base), ...opts.tags])].slice(0, 20);
    const dnc = row.doNotCall === true;
    const isSuppressed = (p.phone && suppressed.has(p.phone)) || false;

    if (match) {
      if (opts.onExisting === 'skip') {
        results.push({ index, status: 'skipped', id: match.id, matchedBy, phone: match.phoneE164, suppressed: suppressed.has(match.phoneE164) || undefined });
        continue;
      }
      const patch: Partial<Insert> = {};
      if (p.phone && p.phone !== match.phoneE164) {
        const owner = byPhone.get(p.phone);
        if (owner && owner.id !== match.id) {
          results.push({ index, status: 'error', id: match.id, matchedBy, errors: [{ field: 'phone', code: 'conflict', message: 'Another contact already uses this phone number' }] });
          continue;
        }
        patch.phoneE164 = p.phone;
        if (p.country) patch.country = p.country;
      }
      if (row.externalId && row.externalId !== match.externalId) {
        const owner = byExt.get(row.externalId);
        if (owner && owner.id !== match.id) {
          results.push({ index, status: 'error', id: match.id, matchedBy, errors: [{ field: 'externalId', code: 'conflict', message: 'Another contact already uses this externalId' }] });
          continue;
        }
        patch.externalId = row.externalId;
      }
      const simple = { firstName: row.firstName, lastName: row.lastName, company: row.company, timezone: row.timezone, consentSource: row.consentSource, consentPurpose: row.consentPurpose, consentEvidence: row.consentEvidence, leadStage: row.leadStage, notes: row.notes };
      for (const [k, v] of Object.entries(simple)) if (v !== undefined && !same(v, (match as any)[k])) (patch as any)[k] = v;
      if (row.email !== undefined && (row.email || null) !== match.email) patch.email = row.email || null;
      if (row.customFields && !same({ ...match.customFields, ...row.customFields }, match.customFields)) patch.customFields = { ...match.customFields, ...row.customFields };
      if (row.tags || opts.tags.length) {
        const t = tagsFor(match.tags);
        if (!same([...t].sort(), [...match.tags].sort())) patch.tags = t;
      }
      const consent = dnc ? 'revoked' : row.consentStatus;
      if (consent && consent !== match.consentStatus) {
        patch.consentStatus = consent;
        patch.consentAt = now;
        if (!row.consentSource && consent !== 'unknown') patch.consentSource = dnc ? 'API do-not-call' : ctx.sourceLabel;
      }
      if (match.archivedAt) patch.archivedAt = null;
      const finalPhone = patch.phoneE164 ?? match.phoneE164;
      const dncNew = dnc && !suppressed.has(finalPhone);
      if (!Object.keys(patch).length && !dncNew) {
        results.push({ index, status: 'unchanged', id: match.id, matchedBy, phone: finalPhone, suppressed: suppressed.has(finalPhone) || undefined });
        continue;
      }
      updates.push({ index, id: match.id, patch, dnc: dncNew, phone: finalPhone, matchedBy });
      // Keep lookups current for later rows in this batch.
      const merged = { ...match, ...patch } as ContactRow;
      byPhone.delete(match.phoneE164);
      byPhone.set(merged.phoneE164, merged);
      if (merged.externalId) byExt.set(merged.externalId, merged);
      continue;
    }

    if (!p.phone) {
      results.push({ index, status: 'error', errors: [{ field: 'phone', code: 'required', message: 'No existing contact matched; a phone number is required to create one' }] });
      continue;
    }
    if (createAllowance <= 0) {
      results.push({ index, status: 'error', errors: [{ field: 'row', code: 'plan_limit', message: `Your plan allows ${limit} contacts. Upgrade to add more.` }] });
      continue;
    }
    createAllowance--;
    const consentStatus = dnc ? 'revoked' : (row.consentStatus ?? 'unknown');
    inserts.push({
      index,
      dnc: dnc && !isSuppressed,
      values: {
        tenantId,
        externalId: row.externalId ?? null,
        firstName: row.firstName ?? '',
        lastName: row.lastName ?? '',
        phoneE164: p.phone,
        email: row.email || null,
        company: row.company ?? null,
        tags: tagsFor([]),
        timezone: row.timezone ?? null,
        country: p.country,
        customFields: row.customFields ?? {},
        consentStatus,
        consentSource: row.consentSource ?? (consentStatus !== 'unknown' ? (dnc ? 'API do-not-call' : ctx.sourceLabel) : null),
        consentPurpose: row.consentPurpose ?? null,
        consentEvidence: row.consentEvidence ?? null,
        consentAt: consentStatus !== 'unknown' ? now : null,
        leadStage: row.leadStage ?? 'new',
        notes: row.notes ?? null,
        ownerId: ctx.userId,
      },
    });
  }

  const dncPhones = new Set<string>();
  for (const i of inserts) if (i.dnc) dncPhones.add(i.values.phoneE164);
  for (const u of updates) if (u.dnc) dncPhones.add(u.phone);

  if (opts.dryRun) {
    for (const i of inserts) results.push({ index: i.index, status: 'created', phone: i.values.phoneE164, suppressed: suppressed.has(i.values.phoneE164) || dncPhones.has(i.values.phoneE164) || undefined });
    for (const u of updates) results.push({ index: u.index, id: u.id, status: 'updated', matchedBy: u.matchedBy, phone: u.phone, suppressed: suppressed.has(u.phone) || dncPhones.has(u.phone) || undefined });
  } else {
    await db.transaction(async (tx) => {
      for (const part of chunks(inserts, 500)) {
        const rows = await tx.insert(contacts).values(part.map((p) => p.values)).onConflictDoNothing().returning({ id: contacts.id, phone: contacts.phoneE164 });
        const idByPhone = new Map(rows.map((r) => [r.phone, r.id]));
        for (const p of part) {
          const id = idByPhone.get(p.values.phoneE164);
          if (id) results.push({ index: p.index, status: 'created', id, phone: p.values.phoneE164, suppressed: suppressed.has(p.values.phoneE164) || dncPhones.has(p.values.phoneE164) || undefined });
          else results.push({ index: p.index, status: 'error', errors: [{ field: 'phone', code: 'conflict', message: 'A contact with this phone number was created concurrently; retry the row' }] });
        }
      }
      for (const u of updates) {
        await tx.update(contacts).set({ ...u.patch, updatedAt: now }).where(and(eq(contacts.id, u.id), eq(contacts.tenantId, tenantId)));
        results.push({ index: u.index, id: u.id, status: 'updated', matchedBy: u.matchedBy, phone: u.phone, suppressed: suppressed.has(u.phone) || dncPhones.has(u.phone) || undefined });
      }
      if (dncPhones.size) {
        const list = [...dncPhones];
        await tx
          .insert(suppressionEntries)
          .values(list.map((phoneE164) => ({ tenantId, phoneE164, reason: 'Do-not-call via API import', source: 'api', createdBy: ctx.userId })))
          .onConflictDoNothing();
        await tx
          .update(campaignContacts)
          .set({ status: 'skipped', skipReason: 'Added to do-not-call list' })
          .where(and(eq(campaignContacts.tenantId, tenantId), inArray(campaignContacts.status, ['pending', 'retry_scheduled']), inArray(campaignContacts.contactId, tx.select({ id: contacts.id }).from(contacts).where(and(eq(contacts.tenantId, tenantId), inArray(contacts.phoneE164, list))))));
      }
    });
  }
  totals.doNotCallAdded = dncPhones.size;

  results.sort((a, b) => a.index - b.index);
  for (const r of results) {
    if (r.status === 'error') totals.failed++;
    else totals[r.status]++;
    if (r.suppressed) totals.suppressed++;
  }
  return { results, totals };
}

// ---------------------------------------------------------------- CSV → rows

const HEADER_ALIASES: Record<string, string> = {
  phone: 'phone', phonenumber: 'phone', mobile: 'phone', mobilephone: 'phone', tel: 'phone', telephone: 'phone', cell: 'phone',
  firstname: 'firstName', first: 'firstName', givenname: 'firstName',
  lastname: 'lastName', last: 'lastName', surname: 'lastName', familyname: 'lastName',
  name: 'name', fullname: 'name',
  email: 'email', emailaddress: 'email', mail: 'email',
  company: 'company', organization: 'company', organisation: 'company', business: 'company',
  externalid: 'externalId', crmid: 'externalId',
  tags: 'tags', tag: 'tags',
  timezone: 'timezone', tz: 'timezone',
  country: 'country', countrycode: 'country',
  consent: 'consentStatus', consentstatus: 'consentStatus',
  consentsource: 'consentSource', consentpurpose: 'consentPurpose', consentevidence: 'consentEvidence',
  donotcall: 'doNotCall', dnc: 'doNotCall',
  leadstage: 'leadStage', stage: 'leadStage',
  notes: 'notes', note: 'notes',
};
const CONSENT_WORDS: Record<string, string> = { yes: 'granted', y: 'granted', true: 'granted', granted: 'granted', opted_in: 'granted', 'opt-in': 'granted', no: 'denied', n: 'denied', false: 'denied', denied: 'denied', revoked: 'revoked', unknown: 'unknown' };

/** Parse a CSV into bulk rows. Without a mapping, common header names are detected automatically. */
export function csvToRows(csv: string, mapping?: Record<string, string>): { rows: Record<string, unknown>[]; mapping: Record<string, string> } {
  const parsed = Papa.parse<Record<string, string>>(csv, { header: true, skipEmptyLines: 'greedy', transformHeader: (h) => h.trim() });
  const headers = parsed.meta.fields ?? [];
  const map: Record<string, string> = { ...(mapping ?? {}) };
  if (!mapping) {
    for (const h of headers) {
      const field = HEADER_ALIASES[h.toLowerCase().replace(/[^a-z0-9]/g, '')];
      if (field && !map[field]) map[field] = h;
    }
  }
  const rows = parsed.data.map((r) => {
    const get = (field: string) => (map[field] ? String(r[map[field]!] ?? '').trim() : '');
    const out: Record<string, unknown> = {};
    for (const f of ['phone', 'firstName', 'lastName', 'email', 'company', 'externalId', 'timezone', 'consentSource', 'consentPurpose', 'consentEvidence', 'leadStage', 'notes']) {
      const v = get(f);
      if (v) out[f] = v;
    }
    const name = get('name');
    if (name && !out.firstName && !out.lastName) {
      out.firstName = name.split(' ')[0];
      out.lastName = name.split(' ').slice(1).join(' ');
    }
    const country = get('country');
    if (country) out.country = country.toUpperCase();
    const tags = get('tags');
    if (tags) out.tags = tags.split(/[;|,]/).map((t) => t.trim()).filter(Boolean);
    const consent = get('consentStatus').toLowerCase();
    if (consent) out.consentStatus = CONSENT_WORDS[consent] ?? consent;
    const dnc = get('doNotCall').toLowerCase();
    if (dnc) out.doNotCall = ['1', 'true', 'yes', 'y'].includes(dnc);
    const custom: Record<string, string> = {};
    for (const [field, col] of Object.entries(map)) if (field.startsWith('custom:') && col && r[col]) custom[field.slice(7)] = String(r[col]).slice(0, 500);
    if (Object.keys(custom).length) out.customFields = custom;
    return out;
  });
  return { rows, mapping: map };
}
