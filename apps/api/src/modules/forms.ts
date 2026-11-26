import { Router, type Request } from 'express';
import { and, desc, eq, gte, lte, sql, type SQL } from 'drizzle-orm';
import { FORM_SUBMISSION_SOURCES, FORM_SUBMISSION_STATUSES, formSchema, formSubmissionInputSchema, formSubmissionUpdateSchema, parseSpreadsheetId } from '@voxpilot/shared';
import { db } from '../db/client';
import { agents, calls, contacts, formSubmissions, forms } from '../db/schema';
import { toCsv } from '../lib/csv';
import { badRequest, notFound } from '../lib/errors';
import { requirePermission, requireTenant, tid } from '../middleware/auth';
import { paged, pagination, parse } from '../middleware/http';
import { audit } from '../services/audit';
import { submitForm } from '../services/forms';
import { requirePlugin } from '../services/plugins';

// Mounted for /forms and /form-submissions (tenant scoped).
export const formsRouter = Router();
formsRouter.use(requireTenant, requirePlugin('forms'));

type FormRow = typeof forms.$inferSelect;

function normalizeSheet(sheet: { spreadsheetId: string; spreadsheetName?: string; sheetName: string } | null) {
  if (!sheet || !sheet.spreadsheetId.trim()) return null;
  const id = parseSpreadsheetId(sheet.spreadsheetId);
  if (!id) throw badRequest('googleSheet.spreadsheetId: paste a Google Sheets URL or spreadsheet id');
  return { spreadsheetId: id, ...(sheet.spreadsheetName ? { spreadsheetName: sheet.spreadsheetName } : {}), sheetName: sheet.sheetName.trim() || 'Sheet1' };
}

function parseForm(body: unknown) {
  const input = parse(formSchema, body);
  return { ...input, fields: input.fields.map((f) => ({ ...f, options: f.type === 'select' ? (f.options ?? []).filter(Boolean) : undefined, prompt: f.prompt || undefined })), googleSheet: normalizeSheet(input.googleSheet) };
}

async function loadForm(req: Request): Promise<FormRow> {
  const [f] = await db.select().from(forms).where(and(eq(forms.id, String(req.params.id)), eq(forms.tenantId, tid(req))));
  if (!f) throw notFound('Form');
  return f;
}

const lastSubmission = sql<string | null>`(select max(${formSubmissions.createdAt}) from ${formSubmissions} where ${formSubmissions.formId} = ${forms.id})`;
const submissions30d = sql<number>`(select count(*)::int from ${formSubmissions} where ${formSubmissions.formId} = ${forms.id} and ${formSubmissions.createdAt} > now() - interval '30 days')`;
const newCount = sql<number>`(select count(*)::int from ${formSubmissions} where ${formSubmissions.formId} = ${forms.id} and ${formSubmissions.status} = 'new')`;

// ---------------------------------------------------------------- Forms CRUD

formsRouter.get('/forms', requirePermission('forms.view'), async (req, res) => {
  const rows = await db
    .select({ form: forms, lastSubmissionAt: lastSubmission, submissions30d, newCount })
    .from(forms)
    .where(eq(forms.tenantId, tid(req)))
    .orderBy(desc(forms.updatedAt));
  res.json({ items: rows.map((r) => ({ ...r.form, lastSubmissionAt: r.lastSubmissionAt, submissions30d: r.submissions30d, newCount: r.newCount })) });
});

formsRouter.post('/forms', requirePermission('forms.manage'), async (req, res) => {
  const input = parseForm(req.body);
  const [f] = await db.insert(forms).values({ tenantId: tid(req), ...input, createdBy: req.auth!.userId }).returning();
  await audit(req, 'forms.created', { type: 'form', id: f!.id }, { name: f!.name });
  res.status(201).json(f);
});

formsRouter.get('/forms/:id', requirePermission('forms.view'), async (req, res) => {
  const f = await loadForm(req);
  const usedBy = await db
    .select({ id: agents.id, name: agents.name })
    .from(agents)
    .where(and(eq(agents.tenantId, tid(req)), sql`${agents.config}->'formIds' ? ${f.id}`));
  res.json({ ...f, usedByAgents: usedBy });
});

/** Partial updates are merged onto the stored form, then validated as a whole. */
formsRouter.patch('/forms/:id', requirePermission('forms.manage'), async (req, res) => {
  const cur = await loadForm(req);
  const body = (req.body ?? {}) as Record<string, unknown>;
  const merged = {
    name: body.name ?? cur.name,
    description: body.description ?? cur.description,
    fields: body.fields ?? cur.fields,
    settings: body.settings !== undefined ? { ...cur.settings, ...(body.settings as object) } : cur.settings,
    googleSheet: body.googleSheet !== undefined ? body.googleSheet : cur.googleSheet,
    isActive: body.isActive ?? cur.isActive,
  };
  const input = parseForm(merged);
  const [f] = await db
    .update(forms)
    .set({ ...input, updatedAt: new Date() })
    .where(and(eq(forms.id, cur.id), eq(forms.tenantId, tid(req))))
    .returning();
  await audit(req, 'forms.updated', { type: 'form', id: cur.id }, { fields: Object.keys(body) });
  res.json(f);
});

formsRouter.delete('/forms/:id', requirePermission('forms.manage'), async (req, res) => {
  const f = await loadForm(req);
  await db.delete(forms).where(and(eq(forms.id, f.id), eq(forms.tenantId, tid(req))));
  await audit(req, 'forms.deleted', { type: 'form', id: f.id }, { name: f.name, submissions: f.submissionCount });
  res.status(204).end();
});

formsRouter.post('/forms/:id/duplicate', requirePermission('forms.manage'), async (req, res) => {
  const f = await loadForm(req);
  const [copy] = await db
    .insert(forms)
    .values({ tenantId: tid(req), name: `${f.name} (copy)`.slice(0, 120), description: f.description, fields: f.fields, settings: f.settings, googleSheet: f.googleSheet, isActive: false, createdBy: req.auth!.userId })
    .returning();
  await audit(req, 'forms.duplicated', { type: 'form', id: copy!.id }, { from: f.id });
  res.status(201).json(copy);
});

// ---------------------------------------------------------------- Submissions

function submissionFilters(req: Request, formId: string): SQL | undefined {
  const q = req.query as Record<string, string | undefined>;
  const from = q.from ? new Date(q.from) : null;
  const to = q.to ? new Date(q.to) : null;
  if ((from && Number.isNaN(from.getTime())) || (to && Number.isNaN(to.getTime()))) throw badRequest('Invalid date filter');
  if (q.status && !(FORM_SUBMISSION_STATUSES as readonly string[]).includes(q.status)) throw badRequest('Unknown status');
  if (q.source && !(FORM_SUBMISSION_SOURCES as readonly string[]).includes(q.source)) throw badRequest('Unknown source');
  return and(
    eq(formSubmissions.tenantId, tid(req)),
    eq(formSubmissions.formId, formId),
    from ? gte(formSubmissions.createdAt, from) : undefined,
    to ? lte(formSubmissions.createdAt, to) : undefined,
    q.status ? eq(formSubmissions.status, q.status) : undefined,
    q.source ? eq(formSubmissions.source, q.source) : undefined,
  );
}

const contactCols = { firstName: contacts.firstName, lastName: contacts.lastName, phone: contacts.phoneE164, email: contacts.email };

formsRouter.get('/forms/:id/submissions', requirePermission('forms.view'), async (req, res) => {
  const f = await loadForm(req);
  const { page, pageSize, offset } = pagination(req.query as Record<string, unknown>);
  const where = submissionFilters(req, f.id);
  const [count] = await db.select({ n: sql<number>`count(*)::int` }).from(formSubmissions).where(where);
  const rows = await db
    .select({ s: formSubmissions, ...contactCols })
    .from(formSubmissions)
    .leftJoin(contacts, eq(contacts.id, formSubmissions.contactId))
    .where(where)
    .orderBy(desc(formSubmissions.createdAt))
    .limit(pageSize)
    .offset(offset);
  const items = rows.map((r) => ({ ...r.s, contact: r.s.contactId && r.phone ? { id: r.s.contactId, firstName: r.firstName, lastName: r.lastName, phone: r.phone, email: r.email } : null }));
  res.json(paged(items, count?.n ?? 0, page, pageSize));
});

formsRouter.get('/forms/:id/submissions/export.csv', requirePermission('forms.view'), async (req, res) => {
  const f = await loadForm(req);
  const rows = await db
    .select({ s: formSubmissions, ...contactCols })
    .from(formSubmissions)
    .leftJoin(contacts, eq(contacts.id, formSubmissions.contactId))
    .where(submissionFilters(req, f.id))
    .orderBy(desc(formSubmissions.createdAt))
    .limit(20_000);
  const headers = ['Submission ID', 'Submitted at', 'Source', 'Status', 'Contact', 'Phone', 'Email', ...f.fields.map((x) => x.label), 'Call ID', 'Node ID'];
  const body = rows.map((r) => [
    r.s.id,
    r.s.createdAt,
    r.s.source,
    r.s.status,
    r.phone ? `${r.firstName ?? ''} ${r.lastName ?? ''}`.trim() : '',
    r.phone ?? '',
    r.email ?? '',
    ...f.fields.map((x) => (r.s.data as Record<string, unknown>)[x.key] ?? ''),
    r.s.callId ?? '',
    r.s.nodeId ?? '',
  ]);
  await audit(req, 'forms.exported', { type: 'form', id: f.id }, { rows: body.length });
  const safeName = f.name.replace(/[^a-z0-9]+/gi, '-').replace(/^-|-$/g, '').toLowerCase() || 'form';
  res.setHeader('content-type', 'text/csv; charset=utf-8');
  res.setHeader('content-disposition', `attachment; filename="${safeName}-submissions.csv"`);
  res.send(toCsv(headers, body));
});

formsRouter.post('/forms/:id/submissions', requirePermission('forms.manage'), async (req, res) => {
  const f = await loadForm(req);
  const input = parse(formSubmissionInputSchema, req.body);
  const result = await submitForm({
    tenantId: tid(req),
    formId: f.id,
    data: input.data,
    source: req.auth?.apiKeyId ? 'api' : 'manual',
    contactId: input.contactId ?? null,
    callId: input.callId ?? null,
    createdBy: req.auth!.userId,
  });
  await audit(req, 'forms.submission_created', { type: 'form_submission', id: result.submissionId }, { formId: f.id });
  res.status(201).json(result);
});

formsRouter.get('/form-submissions/:id', requirePermission('forms.view'), async (req, res) => {
  const [row] = await db
    .select({ s: formSubmissions, formName: forms.name, fields: forms.fields, ...contactCols, callStatus: calls.status, callDirection: calls.direction, callStartedAt: calls.startedAt, agentName: agents.name })
    .from(formSubmissions)
    .innerJoin(forms, eq(forms.id, formSubmissions.formId))
    .leftJoin(contacts, eq(contacts.id, formSubmissions.contactId))
    .leftJoin(calls, eq(calls.id, formSubmissions.callId))
    .leftJoin(agents, eq(agents.id, formSubmissions.agentId))
    .where(and(eq(formSubmissions.id, String(req.params.id)), eq(formSubmissions.tenantId, tid(req))));
  if (!row) throw notFound('Submission');
  res.json({
    ...row.s,
    form: { id: row.s.formId, name: row.formName, fields: row.fields },
    contact: row.s.contactId && row.phone ? { id: row.s.contactId, firstName: row.firstName, lastName: row.lastName, phone: row.phone, email: row.email } : null,
    call: row.s.callId && row.callStatus ? { id: row.s.callId, status: row.callStatus, direction: row.callDirection, startedAt: row.callStartedAt } : null,
    agent: row.s.agentId && row.agentName ? { id: row.s.agentId, name: row.agentName } : null,
  });
});

formsRouter.patch('/form-submissions/:id', requirePermission('forms.manage'), async (req, res) => {
  const input = parse(formSubmissionUpdateSchema, req.body);
  const [s] = await db
    .update(formSubmissions)
    .set({ status: input.status })
    .where(and(eq(formSubmissions.id, String(req.params.id)), eq(formSubmissions.tenantId, tid(req))))
    .returning();
  if (!s) throw notFound('Submission');
  await audit(req, 'forms.submission_status', { type: 'form_submission', id: s.id }, { status: input.status });
  res.json(s);
});
