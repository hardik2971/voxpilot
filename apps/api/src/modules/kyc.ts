import { requirePlugin } from '../services/plugins';
import crypto from 'node:crypto';
import path from 'node:path';
import multer from 'multer';
import { Router } from 'express';
import { and, desc, eq, ilike, or, sql, type SQL } from 'drizzle-orm';
import { z } from 'zod';
import { KYC_DOC_EXTENSIONS, KYC_DOC_MAX_BYTES, KYC_DOC_MAX_COUNT, KYC_DOCUMENT_KINDS, kycBundleSchema, kycDraftSchema, kycReviewSchema, kycSubmissionSchema } from '@voxpilot/shared';
import { config } from '../config';
import { db } from '../db/client';
import { kycSubmissions, tenantMembers, tenants, users } from '../db/schema';
import { AppError, badRequest, conflict, notFound } from '../lib/errors';
import { requirePermission, requirePlatform, requireTenant, tid } from '../middleware/auth';
import { paged, pagination, parse } from '../middleware/http';
import { audit } from '../services/audit';
import { sendEmail } from '../services/email';
import { emitEvent } from '../services/events';
import { createTwilioBundle, fetchTwilioBundleStatus, kycRequiredCountries, logKycError, sandboxBundle, setKycRequiredCountries, twilioRegulatoryCreds, type RegulatoryBundle } from '../services/kyc';
import { notify } from '../services/notifications';
import { deleteObject, putObject, signedObjectUrl } from '../services/storage';

export const kycRouter = Router(); // tenant: /kyc/*
export const kycAdminRouter = Router(); // admin: /admin/kyc/*

type Submission = typeof kycSubmissions.$inferSelect;
type Doc = Submission['documents'][number];

const MIME_BY_EXT: Record<string, string> = { '.pdf': 'application/pdf', '.png': 'image/png', '.jpg': 'image/jpeg', '.jpeg': 'image/jpeg' };
const MAGIC: Record<string, (b: Buffer) => boolean> = {
  '.pdf': (b) => b.subarray(0, 5).toString('latin1') === '%PDF-',
  '.png': (b) => b.subarray(0, 8).equals(Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a])),
  '.jpg': (b) => b[0] === 0xff && b[1] === 0xd8 && b[2] === 0xff,
  '.jpeg': (b) => b[0] === 0xff && b[1] === 0xd8 && b[2] === 0xff,
};
const DOC_ID = /^[0-9a-f-]{36}\.(pdf|png|jpe?g)$/;
const docId = (d: Doc) => path.posix.basename(d.key);
/** Statuses in which the tenant may edit details and documents. */
const EDITABLE = ['draft', 'submitted', 'rejected'];

function serializeSubmission(s: Submission) {
  return {
    id: s.id,
    tenantId: s.tenantId,
    status: s.status,
    businessName: s.businessName,
    businessType: s.businessType,
    registrationNumber: s.registrationNumber,
    taxId: s.taxId,
    website: s.website,
    address: { line1: '', line2: '', city: '', region: '', postalCode: '', country: '', ...s.address },
    contact: { name: '', email: '', phone: '', ...s.contact },
    documents: s.documents.map((d) => {
      const mimeType = MIME_BY_EXT[path.extname(d.key).toLowerCase()] ?? 'application/octet-stream';
      const { url, expiresAt } = signedObjectUrl(d.key, { ttlSec: 600, mimeType, tenantId: s.tenantId });
      return { id: docId(d), key: docId(d), name: d.name, type: d.type, mimeType, sizeBytes: d.sizeBytes, uploadedAt: d.uploadedAt, url, urlExpiresAt: expiresAt };
    }),
    regulatoryBundles: s.regulatoryBundles.map((b) => ({ ...b, sandbox: b.provider === 'sandbox' })),
    reviewNotes: s.reviewNotes,
    reviewedAt: s.reviewedAt,
    submittedAt: s.submittedAt,
    createdAt: s.createdAt,
    updatedAt: s.updatedAt,
  };
}

async function loadOwn(tenantId: string) {
  const [s] = await db.select().from(kycSubmissions).where(eq(kycSubmissions.tenantId, tenantId));
  return s ?? null;
}

async function ensureOwn(tenantId: string): Promise<Submission> {
  const existing = await loadOwn(tenantId);
  if (existing) return existing;
  await db.insert(kycSubmissions).values({ tenantId, status: 'draft' }).onConflictDoNothing();
  return (await loadOwn(tenantId))!;
}

async function tenantView(tenantId: string) {
  const [t] = await db.select({ kycStatus: tenants.kycStatus, country: tenants.country }).from(tenants).where(eq(tenants.id, tenantId));
  const sub = await loadOwn(tenantId);
  return {
    status: t?.kycStatus ?? 'none',
    submission: sub ? serializeSubmission(sub) : null,
    canEdit: !sub || EDITABLE.includes(sub.status),
    requiredCountries: await kycRequiredCountries(),
    tenantCountry: t?.country ?? 'US',
  };
}

function assertEditable(sub: Submission) {
  if (!EDITABLE.includes(sub.status)) {
    throw new AppError(409, 'kyc_locked', sub.status === 'approved' ? 'Your verification is approved. Re-open it to update your details.' : 'Your verification is being reviewed and cannot be edited right now.');
  }
}

/** An edit to a submitted (not yet reviewed) verification turns it back into a draft. */
async function editedStatusPatch(sub: Submission, tenantId: string) {
  if (sub.status !== 'submitted') return {};
  await db.update(tenants).set({ kycStatus: 'none', updatedAt: new Date() }).where(and(eq(tenants.id, tenantId), eq(tenants.kycStatus, 'submitted')));
  return { status: 'draft' as const, submittedAt: null };
}

async function kycEvent(tenantId: string, sub: Submission, status: string, extra: Record<string, unknown> = {}) {
  await emitEvent(tenantId, 'kyc.updated', { submissionId: sub.id, status, ...extra }, { dedupeKey: `kyc.updated:${sub.id}:${status}:${Date.now()}` });
}

// ---------------------------------------------------------------- Tenant: /kyc

kycRouter.use(requireTenant, requirePlugin('kyc'));

kycRouter.get('/kyc', requirePermission('numbers.view'), async (req, res) => {
  res.json(await tenantView(tid(req)));
});

kycRouter.put('/kyc', requirePermission('compliance.manage'), async (req, res) => {
  const body = (req.body ?? {}) as Record<string, unknown>;
  const parsed = parse(kycDraftSchema, body);
  const sub = await ensureOwn(tid(req));
  assertEditable(sub);
  // Only fields the caller sent are applied (zod defaults must not wipe saved values).
  const patch: Partial<typeof kycSubmissions.$inferInsert> = {};
  for (const k of ['businessName', 'businessType', 'registrationNumber', 'taxId', 'website'] as const) if (k in body && parsed[k] !== undefined) patch[k] = parsed[k] as string;
  if ('address' in body && parsed.address) {
    const sent = (body.address ?? {}) as Record<string, unknown>;
    const next = { ...sub.address, ...Object.fromEntries(Object.entries(parsed.address).filter(([k]) => k in sent)) };
    if (next.country) next.country = String(next.country).toUpperCase();
    patch.address = next;
  }
  if ('contact' in body && parsed.contact) {
    const sent = (body.contact ?? {}) as Record<string, unknown>;
    patch.contact = { ...sub.contact, ...Object.fromEntries(Object.entries(parsed.contact).filter(([k]) => k in sent)) };
  }
  await db
    .update(kycSubmissions)
    .set({ ...patch, ...(await editedStatusPatch(sub, tid(req))), updatedAt: new Date() })
    .where(eq(kycSubmissions.id, sub.id));
  await audit(req, 'kyc.draft_saved', { type: 'kyc_submission', id: sub.id }, { fields: Object.keys(patch) });
  res.json(await tenantView(tid(req)));
});

kycRouter.post('/kyc/reopen', requirePermission('compliance.manage'), async (req, res) => {
  const sub = await loadOwn(tid(req));
  if (!sub) throw notFound('Verification');
  if (!['approved', 'submitted', 'rejected'].includes(sub.status)) throw conflict(sub.status === 'in_review' ? 'Your verification is being reviewed and cannot be re-opened right now.' : 'Your verification is already open for editing.');
  await db.update(kycSubmissions).set({ status: 'draft', updatedAt: new Date() }).where(eq(kycSubmissions.id, sub.id));
  // An existing approval stays valid until the updated details are reviewed.
  if (sub.status !== 'approved') await db.update(tenants).set({ kycStatus: 'none', updatedAt: new Date() }).where(and(eq(tenants.id, tid(req)), sql`${tenants.kycStatus} <> 'approved'`));
  await audit(req, 'kyc.reopened', { type: 'kyc_submission', id: sub.id }, { from: sub.status });
  res.json(await tenantView(tid(req)));
});

const upload = multer({ storage: multer.memoryStorage(), limits: { fileSize: KYC_DOC_MAX_BYTES, files: 1, fields: 5 } });

kycRouter.post('/kyc/documents', requirePermission('compliance.manage'), upload.single('file'), async (req, res) => {
  const tenantId = tid(req);
  const file = req.file;
  if (!file) throw badRequest('Attach a file in the "file" field');
  const ext = path.extname(file.originalname).toLowerCase();
  if (!(KYC_DOC_EXTENSIONS as readonly string[]).includes(ext)) throw badRequest(`Unsupported file type. Allowed: ${KYC_DOC_EXTENSIONS.join(', ')}`);
  if (file.size > KYC_DOC_MAX_BYTES) throw new AppError(413, 'too_large', 'File exceeds the 10 MB limit');
  if (!file.size || !MAGIC[ext]!(file.buffer)) throw badRequest('File contents do not match the file extension');
  if (file.mimetype && file.mimetype !== 'application/octet-stream' && file.mimetype !== MIME_BY_EXT[ext]) throw badRequest('File type does not match the file extension');
  const kind = String((req.body as any)?.type ?? 'other');
  if (!(KYC_DOCUMENT_KINDS as readonly string[]).includes(kind)) throw badRequest(`Document type must be one of: ${KYC_DOCUMENT_KINDS.join(', ')}`);
  const sub = await ensureOwn(tenantId);
  assertEditable(sub);
  if (sub.documents.length >= KYC_DOC_MAX_COUNT) throw badRequest(`You can upload at most ${KYC_DOC_MAX_COUNT} documents. Remove one first.`);
  const key = `tenants/${tenantId}/kyc/${crypto.randomUUID()}${ext === '.jpeg' ? '.jpg' : ext}`;
  await putObject(key, file.buffer);
  const name = path.basename(file.originalname).replace(/[^\w .()-]/g, '_').slice(0, 160) || `document${ext}`;
  const doc: Doc = { key, name, type: kind, sizeBytes: file.size, uploadedAt: new Date().toISOString() };
  // Append atomically so concurrent uploads never lose a document.
  const updated = await db
    .update(kycSubmissions)
    .set({ documents: sql`${kycSubmissions.documents} || ${JSON.stringify([doc])}::jsonb`, ...(await editedStatusPatch(sub, tenantId)), updatedAt: new Date() })
    .where(and(eq(kycSubmissions.id, sub.id), sql`jsonb_array_length(${kycSubmissions.documents}) < ${KYC_DOC_MAX_COUNT}`))
    .returning({ id: kycSubmissions.id });
  if (!updated.length) {
    await deleteObject(key);
    throw badRequest(`You can upload at most ${KYC_DOC_MAX_COUNT} documents. Remove one first.`);
  }
  await audit(req, 'kyc.document_uploaded', { type: 'kyc_submission', id: sub.id }, { document: docId(doc), kind, sizeBytes: file.size });
  res.status(201).json(await tenantView(tenantId));
});

kycRouter.delete('/kyc/documents/:docKey', requirePermission('compliance.manage'), async (req, res) => {
  const id = String(req.params.docKey);
  if (!DOC_ID.test(id)) throw notFound('Document');
  const sub = await loadOwn(tid(req));
  if (!sub) throw notFound('Document');
  assertEditable(sub);
  const doc = sub.documents.find((d) => docId(d) === id);
  if (!doc || !doc.key.startsWith(`tenants/${tid(req)}/kyc/`)) throw notFound('Document');
  await db
    .update(kycSubmissions)
    .set({ documents: sub.documents.filter((d) => d.key !== doc.key), ...(await editedStatusPatch(sub, tid(req))), updatedAt: new Date() })
    .where(eq(kycSubmissions.id, sub.id));
  await deleteObject(doc.key);
  await audit(req, 'kyc.document_deleted', { type: 'kyc_submission', id: sub.id }, { document: id });
  res.json(await tenantView(tid(req)));
});

kycRouter.post('/kyc/submit', requirePermission('compliance.manage'), async (req, res) => {
  const tenantId = tid(req);
  const sub = await loadOwn(tenantId);
  if (!sub) throw badRequest('Fill in your business details before submitting');
  if (!['draft', 'rejected'].includes(sub.status)) throw conflict(sub.status === 'submitted' ? 'Your verification has already been submitted' : 'Your verification cannot be submitted in its current state');
  parse(kycSubmissionSchema, {
    businessName: sub.businessName,
    businessType: sub.businessType || undefined,
    registrationNumber: sub.registrationNumber,
    taxId: sub.taxId,
    website: sub.website,
    address: sub.address,
    contact: sub.contact,
  });
  if (!sub.documents.length) throw badRequest('Upload at least one supporting document (e.g. your business registration certificate)');
  const now = new Date();
  await db.update(kycSubmissions).set({ status: 'submitted', submittedAt: now, updatedAt: now }).where(eq(kycSubmissions.id, sub.id));
  // A previously approved workspace keeps its approval while the updated details are reviewed.
  await db.update(tenants).set({ kycStatus: 'submitted', updatedAt: now }).where(and(eq(tenants.id, tenantId), sql`${tenants.kycStatus} <> 'approved'`));
  const [t] = await db.select({ name: tenants.name }).from(tenants).where(eq(tenants.id, tenantId));
  const admins = await db.select({ id: users.id }).from(users).where(and(eq(users.platformRole, 'super_admin'), eq(users.status, 'active')));
  for (const a of admins) {
    await notify({ tenantId: null, userId: a.id, type: 'kyc_submitted', level: 'info', title: `Business verification submitted: ${t?.name ?? 'workspace'}`, body: `${sub.businessName} is waiting for KYC review.`, link: `/admin/kyc?id=${sub.id}`, dedupeKey: `kyc-submitted:${sub.id}:${a.id}:${now.getTime()}` });
  }
  await kycEvent(tenantId, sub, 'submitted');
  await audit(req, 'kyc.submitted', { type: 'kyc_submission', id: sub.id }, { documents: sub.documents.length });
  res.json(await tenantView(tenantId));
});

// ---------------------------------------------------------------- Admin: /admin/kyc

kycAdminRouter.use(requirePlatform('super_admin'));

async function adminDetail(id: string) {
  const [sub] = await db.select().from(kycSubmissions).where(eq(kycSubmissions.id, id));
  if (!sub) throw notFound('Verification');
  const [tenant] = await db.select({ id: tenants.id, name: tenants.name, slug: tenants.slug, country: tenants.country, kycStatus: tenants.kycStatus, status: tenants.status }).from(tenants).where(eq(tenants.id, sub.tenantId));
  const [reviewer] = sub.reviewedBy ? await db.select({ id: users.id, name: users.name, email: users.email }).from(users).where(eq(users.id, sub.reviewedBy)) : [];
  return { submission: serializeSubmission(sub), tenant: tenant ?? null, reviewer: reviewer ?? null, twilioConfigured: !!(await twilioRegulatoryCreds(sub.tenantId)), requiredCountries: await kycRequiredCountries() };
}

kycAdminRouter.get('/admin/kyc/settings', async (_req, res) => {
  res.json({ requiredCountries: await kycRequiredCountries() });
});

kycAdminRouter.put('/admin/kyc/settings', async (req, res) => {
  const input = parse(z.object({ requiredCountries: z.array(z.string().trim().regex(/^[A-Za-z]{2}$/, 'Use 2-letter ISO country codes')).max(250) }), req.body);
  const requiredCountries = await setKycRequiredCountries(input.requiredCountries, req.auth!.userId);
  await audit(req, 'kyc.settings_updated', { type: 'platform_setting', id: 'kyc', tenantId: null }, { requiredCountries });
  res.json({ requiredCountries });
});

kycAdminRouter.get('/admin/kyc', async (req, res) => {
  const { page, pageSize, offset } = pagination(req.query);
  const w: SQL[] = [];
  const status = String(req.query.status ?? '');
  if (status && status !== 'all') w.push(eq(kycSubmissions.status, status));
  const q = String(req.query.q ?? '').trim().slice(0, 100);
  if (q) {
    const like = `%${q.replace(/[\\%_]/g, (m) => '\\' + m)}%`;
    w.push(or(ilike(kycSubmissions.businessName, like), ilike(tenants.name, like), ilike(tenants.slug, like), ilike(kycSubmissions.registrationNumber, like))!);
  }
  const where = w.length ? and(...w) : undefined;
  const [total] = await db.select({ n: sql<number>`count(*)::int` }).from(kycSubmissions).innerJoin(tenants, eq(tenants.id, kycSubmissions.tenantId)).where(where);
  const rows = await db
    .select({
      id: kycSubmissions.id,
      tenantId: kycSubmissions.tenantId,
      tenantName: tenants.name,
      tenantSlug: tenants.slug,
      status: kycSubmissions.status,
      businessName: kycSubmissions.businessName,
      country: sql<string | null>`${kycSubmissions.address}->>'country'`,
      documentsCount: sql<number>`jsonb_array_length(${kycSubmissions.documents})::int`,
      submittedAt: kycSubmissions.submittedAt,
      reviewedAt: kycSubmissions.reviewedAt,
      updatedAt: kycSubmissions.updatedAt,
    })
    .from(kycSubmissions)
    .innerJoin(tenants, eq(tenants.id, kycSubmissions.tenantId))
    .where(where)
    .orderBy(sql`case ${kycSubmissions.status} when 'submitted' then 0 when 'in_review' then 1 else 2 end`, desc(kycSubmissions.submittedAt), desc(kycSubmissions.updatedAt))
    .limit(pageSize)
    .offset(offset);
  const countRows = await db.select({ status: kycSubmissions.status, n: sql<number>`count(*)::int` }).from(kycSubmissions).groupBy(kycSubmissions.status);
  const counts = { draft: 0, submitted: 0, in_review: 0, approved: 0, rejected: 0 } as Record<string, number>;
  for (const r of countRows) counts[r.status] = r.n;
  res.json({ ...paged(rows, total?.n ?? 0, page, pageSize), counts });
});

kycAdminRouter.get('/admin/kyc/:id', async (req, res) => {
  const detail = await adminDetail(String(req.params.id));
  await audit(req, 'kyc.viewed', { type: 'kyc_submission', id: detail.submission.id, tenantId: detail.submission.tenantId });
  res.json(detail);
});

const DECISION_STATUS = { approve: 'approved', reject: 'rejected', in_review: 'in_review' } as const;

kycAdminRouter.post('/admin/kyc/:id/review', async (req, res) => {
  const input = parse(kycReviewSchema, req.body);
  const [sub] = await db.select().from(kycSubmissions).where(eq(kycSubmissions.id, String(req.params.id)));
  if (!sub) throw notFound('Verification');
  if (sub.status === 'draft') throw conflict('This verification has not been submitted yet');
  const status = DECISION_STATUS[input.decision];
  const now = new Date();
  await db.transaction(async (tx) => {
    await tx
      .update(kycSubmissions)
      .set({ status, reviewNotes: input.notes || null, reviewedBy: req.auth!.userId, reviewedAt: now, updatedAt: now })
      .where(eq(kycSubmissions.id, sub.id));
    await tx.update(tenants).set({ kycStatus: status, updatedAt: now }).where(eq(tenants.id, sub.tenantId));
  });
  const copy = {
    approved: { level: 'success' as const, title: 'Business verification approved', body: 'Your business is verified. You can now buy phone numbers in regulated countries.' },
    rejected: { level: 'warning' as const, title: 'Business verification needs changes', body: input.notes },
    in_review: { level: 'info' as const, title: 'Business verification in review', body: 'Our compliance team is reviewing your documents.' },
  }[status];
  await notify({ tenantId: sub.tenantId, type: 'kyc_updated', level: copy.level, title: copy.title, body: copy.body, link: '/app/verification', dedupeKey: `kyc:${sub.id}:${status}:${now.getTime()}` });
  if (status !== 'in_review') {
    const owners = await db
      .select({ email: users.email })
      .from(tenantMembers)
      .innerJoin(users, eq(users.id, tenantMembers.userId))
      .where(and(eq(tenantMembers.tenantId, sub.tenantId), eq(tenantMembers.role, 'owner'), eq(tenantMembers.status, 'active')));
    const to = [...new Set([...owners.map((o) => o.email), ...(sub.contact?.email ? [sub.contact.email] : [])])];
    const esc = (v: string) => v.replace(/[&<>"']/g, (c) => `&#${c.charCodeAt(0)};`);
    const html = status === 'approved' ? esc(copy.body) : `We reviewed your business verification for <b>${esc(sub.businessName)}</b> and need a few changes:<br><br><i>${esc(input.notes)}</i><br><br>Update your details and re-submit from Business Verification.`;
    for (const email of to) await sendEmail(email, copy.title, copy.title, html, { label: 'Open Business Verification', url: `${config.APP_URL}/app/verification` }).catch(() => undefined);
  }
  await kycEvent(sub.tenantId, sub, status, { notes: status === 'rejected' ? input.notes : undefined });
  await audit(req, `kyc.${status === 'approved' ? 'approved' : status === 'rejected' ? 'rejected' : 'marked_in_review'}`, { type: 'kyc_submission', id: sub.id, tenantId: sub.tenantId }, { notes: input.notes || undefined });
  res.json(await adminDetail(sub.id));
});

kycAdminRouter.post('/admin/kyc/:id/regulatory-bundles', async (req, res) => {
  const input = parse(kycBundleSchema, req.body);
  const [sub] = await db.select().from(kycSubmissions).where(eq(kycSubmissions.id, String(req.params.id)));
  if (!sub) throw notFound('Verification');
  if (!['approved', 'in_review'].includes(sub.status)) throw conflict('Approve the verification (or mark it in review) before creating regulatory bundles');
  const creds = await twilioRegulatoryCreds(sub.tenantId);
  let bundle: RegulatoryBundle;
  if (creds) {
    try {
      bundle = await createTwilioBundle(creds, sub, input.country, input.numberType);
    } catch (err) {
      logKycError(err, { submissionId: sub.id, country: input.country });
      throw err instanceof AppError ? err : new AppError(502, 'provider_error', 'Twilio could not create the regulatory bundle');
    }
  } else {
    bundle = sandboxBundle(input.country, input.numberType);
  }
  await db
    .update(kycSubmissions)
    .set({ regulatoryBundles: sql`${kycSubmissions.regulatoryBundles} || ${JSON.stringify([bundle])}::jsonb`, updatedAt: new Date() })
    .where(eq(kycSubmissions.id, sub.id));
  await audit(req, 'kyc.bundle_created', { type: 'kyc_submission', id: sub.id, tenantId: sub.tenantId }, { sid: bundle.sid, country: bundle.country, numberType: bundle.numberType, provider: bundle.provider });
  await kycEvent(sub.tenantId, sub, sub.status, { bundle: { sid: bundle.sid, country: bundle.country, numberType: bundle.numberType, status: bundle.status, sandbox: bundle.provider === 'sandbox' } });
  res.status(201).json(await adminDetail(sub.id));
});

kycAdminRouter.post('/admin/kyc/:id/regulatory-bundles/:sid/refresh', async (req, res) => {
  const sid = String(req.params.sid);
  if (!/^BU[0-9a-f]{32}$/i.test(sid)) throw notFound('Bundle');
  const [sub] = await db.select().from(kycSubmissions).where(eq(kycSubmissions.id, String(req.params.id)));
  if (!sub) throw notFound('Verification');
  const bundle = sub.regulatoryBundles.find((b) => b.sid === sid);
  if (!bundle) throw notFound('Bundle');
  let status = bundle.status;
  if (bundle.provider === 'twilio') {
    const creds = await twilioRegulatoryCreds(sub.tenantId);
    if (!creds) throw new AppError(503, 'telephony_unavailable', 'Twilio credentials are no longer configured');
    status = await fetchTwilioBundleStatus(creds, sid);
  }
  const bundles = sub.regulatoryBundles.map((b) => (b.sid === sid ? { ...b, status, updatedAt: new Date().toISOString() } : b));
  await db.update(kycSubmissions).set({ regulatoryBundles: bundles, updatedAt: new Date() }).where(eq(kycSubmissions.id, sub.id));
  if (status !== bundle.status) {
    await audit(req, 'kyc.bundle_status_changed', { type: 'kyc_submission', id: sub.id, tenantId: sub.tenantId }, { sid, from: bundle.status, to: status });
    await kycEvent(sub.tenantId, sub, sub.status, { bundle: { sid, status } });
  }
  res.json(await adminDetail(sub.id));
});

