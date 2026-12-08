import { beforeAll, describe, expect, it } from 'vitest';
import request from 'supertest';
import { and, eq } from 'drizzle-orm';
import type { Express } from 'express';
import { runMigrations } from '../src/db/migrate';
import { ensureBaseData, SUPER_ADMIN } from '../src/db/seed/base';
import { db } from '../src/db/client';
import * as s from '../src/db/schema';
import { createApp } from '../src/app';
import '../src/engine';
import { assertKycForNumber, bundleSidForCountry, kycRequiredCountries } from '../src/services/kyc';

let app: Express;
const PW = 'Str0ngPassw0rd!';

interface Ctx {
  token: string;
  tenantId: string;
  userId: string;
}

async function register(email: string, company: string): Promise<Ctx> {
  const res = await request(app).post('/api/v1/auth/register').send({ name: 'Test Owner', email, password: PW, companyName: company, acceptTerms: true, country: 'GB', timezone: 'UTC' });
  expect(res.status).toBe(201);
  return { token: res.body.accessToken, tenantId: res.body.tenant.id, userId: res.body.user.id };
}

const auth = (c: Ctx | string) => ({ authorization: `Bearer ${typeof c === 'string' ? c : c.token}` });

const PDF = Buffer.from('%PDF-1.4\n1 0 obj<<>>endobj\ntrailer<<>>\n%%EOF\n');
const PNG = Buffer.concat([Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]), Buffer.alloc(32)]);

const DETAILS = {
  businessName: 'Kestrel Analytics Ltd',
  businessType: 'llc',
  registrationNumber: 'KA-000123',
  website: 'https://kestrel.example',
  address: { line1: '1 Example Street', city: 'Exampleton', postalCode: 'EX1 1AA', country: 'gb' },
  contact: { name: 'Kim Example', email: 'kim@kestrel.example', phone: '+447700900123' },
};

let A: Ctx;
let B: Ctx;
let admin: string;
let submissionId: string;

beforeAll(async () => {
  await runMigrations();
  await ensureBaseData();
  app = createApp();
  A = await register('kyc-a@example.com', 'Kestrel Analytics');
  B = await register('kyc-b@example.com', 'Other Tenant');
  const login = await request(app).post('/api/v1/auth/login').send({ email: SUPER_ADMIN.email, password: SUPER_ADMIN.password });
  expect(login.status).toBe(200);
  admin = login.body.accessToken;
});

describe('tenant verification', () => {
  it('starts empty with the required-country list', async () => {
    const r = await request(app).get('/api/v1/kyc').set(auth(A));
    expect(r.status).toBe(200);
    expect(r.body).toMatchObject({ status: 'none', submission: null, canEdit: true });
    expect(r.body.requiredCountries).toContain('GB');
    expect(r.body.requiredCountries).not.toContain('US');
    expect(await kycRequiredCountries()).not.toContain('CA');
  });

  it('saves partial drafts without wiping earlier fields', async () => {
    const r1 = await request(app).put('/api/v1/kyc').set(auth(A)).send({ businessName: DETAILS.businessName, address: { line1: DETAILS.address.line1 } });
    expect(r1.status).toBe(200);
    expect(r1.body.submission).toMatchObject({ status: 'draft', businessName: DETAILS.businessName });
    submissionId = r1.body.submission.id;
    const r2 = await request(app).put('/api/v1/kyc').set(auth(A)).send({ contact: { name: DETAILS.contact.name }, address: { city: 'Exampleton' } });
    expect(r2.body.submission.businessName).toBe(DETAILS.businessName);
    expect(r2.body.submission.address).toMatchObject({ line1: DETAILS.address.line1, city: 'Exampleton' });
    expect((await request(app).put('/api/v1/kyc').set(auth(A)).send({ businessType: 'pirate_ship' })).status).toBe(400);
    expect((await request(app).put('/api/v1/kyc').set(auth(A)).send({ contact: { email: 'not-an-email' } })).status).toBe(400);
  });

  it('rejects incomplete submissions', async () => {
    const r = await request(app).post('/api/v1/kyc/submit').set(auth(A));
    expect(r.status).toBe(400);
    await request(app).put('/api/v1/kyc').set(auth(A)).send(DETAILS);
    const noDocs = await request(app).post('/api/v1/kyc/submit').set(auth(A));
    expect(noDocs.status).toBe(400);
    expect(noDocs.body.error.message).toMatch(/document/i);
  });

  it('validates uploads (extension, magic bytes, size)', async () => {
    expect((await request(app).post('/api/v1/kyc/documents').set(auth(A)).attach('file', Buffer.from('hello'), 'notes.txt')).status).toBe(400);
    expect((await request(app).post('/api/v1/kyc/documents').set(auth(A)).attach('file', Buffer.from('MZ fake binary'), 'cert.pdf')).status).toBe(400);
    expect((await request(app).post('/api/v1/kyc/documents').set(auth(A)).attach('file', PDF, 'cert.png')).status).toBe(400);
    expect((await request(app).post('/api/v1/kyc/documents').set(auth(A)).field('type', 'selfie').attach('file', PDF, 'cert.pdf')).status).toBe(400);
    const big = Buffer.concat([PDF, Buffer.alloc(10 * 1024 * 1024 + 10)]);
    expect((await request(app).post('/api/v1/kyc/documents').set(auth(A)).attach('file', big, 'big.pdf')).status).toBe(413);

    const ok = await request(app).post('/api/v1/kyc/documents').set(auth(A)).field('type', 'business_registration').attach('file', PDF, 'certificate.pdf');
    expect(ok.status).toBe(201);
    const png = await request(app).post('/api/v1/kyc/documents').set(auth(A)).field('type', 'proof_of_address').attach('file', PNG, 'bill.png');
    expect(png.status).toBe(201);
    const docs = png.body.submission.documents;
    expect(docs).toHaveLength(2);
    expect(docs[0]).toMatchObject({ name: 'certificate.pdf', type: 'business_registration', mimeType: 'application/pdf' });
    // Stored under a tenant-prefixed key and served only through a short-lived signed URL.
    const [row] = await db.select().from(s.kycSubmissions).where(eq(s.kycSubmissions.tenantId, A.tenantId));
    expect(row!.documents.every((d) => d.key.startsWith(`tenants/${A.tenantId}/kyc/`))).toBe(true);
    const file = await request(app).get(docs[0].url);
    expect(file.status).toBe(200);
    expect(file.headers['content-type']).toContain('application/pdf');

    const del = await request(app).delete(`/api/v1/kyc/documents/${docs[1].id}`).set(auth(A));
    expect(del.status).toBe(200);
    expect(del.body.submission.documents).toHaveLength(1);
  });

  it('isolates tenants', async () => {
    const b = await request(app).get('/api/v1/kyc').set(auth(B));
    expect(b.body.submission).toBeNull();
    const [row] = await db.select().from(s.kycSubmissions).where(eq(s.kycSubmissions.tenantId, A.tenantId));
    const docId = row!.documents[0]!.key.split('/').pop();
    expect((await request(app).delete(`/api/v1/kyc/documents/${docId}`).set(auth(B))).status).toBe(404);
    // Regular tenant members cannot reach the admin queue.
    expect((await request(app).get('/api/v1/admin/kyc').set(auth(A))).status).toBe(403);
    expect((await request(app).post(`/api/v1/admin/kyc/${submissionId}/review`).set(auth(A)).send({ decision: 'approve' })).status).toBe(403);
  });

  it('submits, notifies super admins and locks review', async () => {
    const r = await request(app).post('/api/v1/kyc/submit').set(auth(A));
    expect(r.status).toBe(200);
    expect(r.body).toMatchObject({ status: 'submitted', submission: { status: 'submitted' } });
    expect(r.body.submission.address.country).toBe('GB');
    const [adminUser] = await db.select().from(s.users).where(eq(s.users.email, SUPER_ADMIN.email));
    const notes = await db.select().from(s.notifications).where(and(eq(s.notifications.userId, adminUser!.id), eq(s.notifications.type, 'kyc_submitted')));
    expect(notes.length).toBeGreaterThan(0);
    const events = await db.select().from(s.domainEvents).where(and(eq(s.domainEvents.tenantId, A.tenantId), eq(s.domainEvents.type, 'kyc.updated')));
    expect(events.length).toBeGreaterThan(0);
    await expect(assertKycForNumber(A.tenantId, 'GB')).rejects.toMatchObject({ status: 403, code: 'kyc_required' });
    await expect(assertKycForNumber(A.tenantId, 'US')).resolves.toBeUndefined();
  });
});

describe('admin review', () => {
  it('lists and shows submissions with signed document links', async () => {
    const list = await request(app).get('/api/v1/admin/kyc?status=submitted&q=kestrel').set(auth(admin));
    expect(list.status).toBe(200);
    expect(list.body.items.map((i: any) => i.id)).toContain(submissionId);
    expect(list.body.counts.submitted).toBeGreaterThan(0);
    const detail = await request(app).get(`/api/v1/admin/kyc/${submissionId}`).set(auth(admin));
    expect(detail.status).toBe(200);
    expect(detail.body.tenant.id).toBe(A.tenantId);
    expect(detail.body.twilioConfigured).toBe(false);
    expect(detail.body.submission.documents[0].url).toMatch(/^\/api\/v1\/files\//);
  });

  it('requires notes to reject and updates tenant status, notification and email', async () => {
    expect((await request(app).post(`/api/v1/admin/kyc/${submissionId}/review`).set(auth(admin)).send({ decision: 'reject' })).status).toBe(400);
    const r = await request(app).post(`/api/v1/admin/kyc/${submissionId}/review`).set(auth(admin)).send({ decision: 'reject', notes: 'The registration certificate is unreadable.' });
    expect(r.status).toBe(200);
    expect(r.body.submission).toMatchObject({ status: 'rejected', reviewNotes: 'The registration certificate is unreadable.' });
    const [t] = await db.select().from(s.tenants).where(eq(s.tenants.id, A.tenantId));
    expect(t!.kycStatus).toBe('rejected');
    const tn = await db.select().from(s.notifications).where(and(eq(s.notifications.tenantId, A.tenantId), eq(s.notifications.type, 'kyc_updated')));
    expect(tn.length).toBe(1);
    const mails = await db.select().from(s.emailOutbox).where(eq(s.emailOutbox.to, 'kyc-a@example.com'));
    expect(mails.some((m) => m.subject.includes('needs changes'))).toBe(true);
    const audit = await db.select().from(s.auditLogs).where(eq(s.auditLogs.action, 'kyc.rejected'));
    expect(audit[0]!.tenantId).toBe(A.tenantId);
  });

  it('lets the tenant fix and resubmit, then locks edits during review and approves', async () => {
    const view = await request(app).get('/api/v1/kyc').set(auth(A));
    expect(view.body).toMatchObject({ status: 'rejected', canEdit: true });
    expect(view.body.submission.reviewNotes).toContain('unreadable');
    expect((await request(app).put('/api/v1/kyc').set(auth(A)).send({ taxId: 'GB123456789' })).status).toBe(200);
    expect((await request(app).post('/api/v1/kyc/submit').set(auth(A))).status).toBe(200);

    const inReview = await request(app).post(`/api/v1/admin/kyc/${submissionId}/review`).set(auth(admin)).send({ decision: 'in_review' });
    expect(inReview.body.tenant.kycStatus).toBe('in_review');
    const locked = await request(app).put('/api/v1/kyc').set(auth(A)).send({ website: 'https://changed.example' });
    expect(locked.status).toBe(409);
    expect(locked.body.error.code).toBe('kyc_locked');
    expect((await request(app).post('/api/v1/kyc/documents').set(auth(A)).attach('file', PDF, 'x.pdf')).status).toBe(409);

    const approved = await request(app).post(`/api/v1/admin/kyc/${submissionId}/review`).set(auth(admin)).send({ decision: 'approve', notes: '' });
    expect(approved.status).toBe(200);
    expect(approved.body.tenant.kycStatus).toBe('approved');
    expect(approved.body.reviewer.email).toBe(SUPER_ADMIN.email);
    await expect(assertKycForNumber(A.tenantId, 'GB')).resolves.toBeUndefined();
    await expect(assertKycForNumber(B.tenantId, 'GB')).rejects.toMatchObject({ code: 'kyc_required' });
    expect((await request(app).put('/api/v1/kyc').set(auth(A)).send({ website: 'https://changed.example' })).status).toBe(409);
  });

  it('creates and refreshes sandbox regulatory bundles', async () => {
    expect(await bundleSidForCountry(A.tenantId, 'GB')).toBeNull();
    expect((await request(app).post(`/api/v1/admin/kyc/${submissionId}/regulatory-bundles`).set(auth(admin)).send({ country: 'GB', numberType: 'satellite' })).status).toBe(400);
    const r = await request(app).post(`/api/v1/admin/kyc/${submissionId}/regulatory-bundles`).set(auth(admin)).send({ country: 'gb', numberType: 'local' });
    expect(r.status).toBe(201);
    const bundle = r.body.submission.regulatoryBundles[0];
    expect(bundle).toMatchObject({ country: 'GB', numberType: 'local', provider: 'sandbox', status: 'twilio-approved', sandbox: true });
    expect(bundle.sid).toMatch(/^BU[0-9a-f]{32}$/);
    expect(await bundleSidForCountry(A.tenantId, 'GB')).toBe(bundle.sid);
    expect(await bundleSidForCountry(B.tenantId, 'GB')).toBeNull();
    const refreshed = await request(app).post(`/api/v1/admin/kyc/${submissionId}/regulatory-bundles/${bundle.sid}/refresh`).set(auth(admin));
    expect(refreshed.status).toBe(200);
    expect((await request(app).post(`/api/v1/admin/kyc/${submissionId}/regulatory-bundles/BU${'0'.repeat(32)}/refresh`).set(auth(admin))).status).toBe(404);
    const tenantView = await request(app).get('/api/v1/kyc').set(auth(A));
    expect(tenantView.body.submission.regulatoryBundles).toHaveLength(1);
  });

  it('reopening an approved verification keeps the approval until re-review', async () => {
    const r = await request(app).post('/api/v1/kyc/reopen').set(auth(A));
    expect(r.status).toBe(200);
    expect(r.body).toMatchObject({ status: 'approved', canEdit: true, submission: { status: 'draft' } });
    await expect(assertKycForNumber(A.tenantId, 'GB')).resolves.toBeUndefined();
  });

  it('manages the required-country setting', async () => {
    expect((await request(app).put('/api/v1/admin/kyc/settings').set(auth(A)).send({ requiredCountries: ['GB'] })).status).toBe(403);
    const r = await request(app).put('/api/v1/admin/kyc/settings').set(auth(admin)).send({ requiredCountries: ['gb', 'de', 'GB'] });
    expect(r.status).toBe(200);
    expect(r.body.requiredCountries).toEqual(['DE', 'GB']);
    expect(await kycRequiredCountries()).toEqual(['DE', 'GB']);
    await expect(assertKycForNumber(B.tenantId, 'FR')).resolves.toBeUndefined();
    expect((await request(app).put('/api/v1/admin/kyc/settings').set(auth(admin)).send({ requiredCountries: ['GBR'] })).status).toBe(400);
  });
});
