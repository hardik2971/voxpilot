import { beforeAll, describe, expect, it } from 'vitest';
import request from 'supertest';
import { and, desc, eq } from 'drizzle-orm';
import type { Express } from 'express';
import { runMigrations } from '../src/db/migrate';
import { ensureBaseData } from '../src/db/seed/base';
import { db } from '../src/db/client';
import * as s from '../src/db/schema';
import { createApp } from '../src/app';
import '../src/engine';
import { drainQueue } from '../src/queue/queue';
import { submitForm } from '../src/services/forms';
import { extractOffline, fillFormsFromCall } from '../src/engine/forms-engine';
import { matchesEndpointFilters } from '../src/engine/automation';

let app: Express;
const PW = 'Str0ngPassw0rd!';
interface Ctx {
  token: string;
  tenantId: string;
  userId: string;
}
async function register(email: string, company: string): Promise<Ctx> {
  const res = await request(app).post('/api/v1/auth/register').send({ name: 'Test Owner', email, password: PW, companyName: company, acceptTerms: true, country: 'US', timezone: 'UTC' });
  expect(res.status).toBe(201);
  return { token: res.body.accessToken, tenantId: res.body.tenant.id, userId: res.body.user.id };
}
const auth = (c: Ctx) => ({ authorization: `Bearer ${c.token}` });

let A: Ctx;
let B: Ctx;
let contactId: string;

const SURVEY = {
  name: 'Solar site survey',
  description: 'Qualifies the roof',
  fields: [
    { key: 'roof_type', label: 'Roof type', type: 'select', required: true, options: ['Asphalt shingle', 'Metal', 'Tile'] },
    { key: 'roof_age', label: 'Roof age (years)', type: 'number', required: true },
    { key: 'monthly_bill', label: 'Monthly electricity bill', type: 'number' },
    { key: 'homeowner', label: 'Homeowner', type: 'boolean', required: true },
    { key: 'email', label: 'Email', type: 'email' },
    { key: 'notes', label: 'Notes', type: 'textarea' },
  ],
  settings: { successMessage: 'Thanks, a surveyor will call you.', addTags: ['solar-survey'], leadStage: 'qualified', createTask: true, transferNumber: '+14155550100' },
};

beforeAll(async () => {
  await runMigrations();
  await ensureBaseData();
  app = createApp();
  A = await register('forms-a@example.com', 'Forms Alpha');
  B = await register('forms-b@example.com', 'Forms Beta');
  const c = await request(app).post('/api/v1/contacts').set(auth(A)).send({ firstName: 'Rita', lastName: 'Okafor', phone: '+14155550123', consentStatus: 'granted' });
  expect(c.status).toBe(201);
  contactId = c.body.id;
});

describe('forms CRUD & validation', () => {
  let formId: string;
  it('creates, reads, updates, duplicates and deletes a form', async () => {
    const created = await request(app).post('/api/v1/forms').set(auth(A)).send(SURVEY);
    expect(created.status).toBe(201);
    formId = created.body.id;
    expect(created.body.fields).toHaveLength(6);
    expect(created.body.settings.leadStage).toBe('qualified');

    const list = await request(app).get('/api/v1/forms').set(auth(A));
    expect(list.status).toBe(200);
    expect(list.body.items.map((f: any) => f.id)).toContain(formId);

    const patched = await request(app).patch(`/api/v1/forms/${formId}`).set(auth(A)).send({ description: 'Updated' });
    expect(patched.status).toBe(200);
    expect(patched.body.description).toBe('Updated');
    expect(patched.body.fields).toHaveLength(6); // partial patch keeps fields
    expect(patched.body.settings.addTags).toEqual(['solar-survey']);

    const dup = await request(app).post(`/api/v1/forms/${formId}/duplicate`).set(auth(A));
    expect(dup.status).toBe(201);
    expect(dup.body.name).toBe('Solar site survey (copy)');
    expect(dup.body.isActive).toBe(false);
    expect((await request(app).delete(`/api/v1/forms/${dup.body.id}`).set(auth(A))).status).toBe(204);
    expect((await request(app).get(`/api/v1/forms/${dup.body.id}`).set(auth(A))).status).toBe(404);
  });

  it('rejects invalid definitions', async () => {
    const dupKeys = await request(app).post('/api/v1/forms').set(auth(A)).send({ name: 'Bad', fields: [{ key: 'a', label: 'A' }, { key: 'a', label: 'A2' }] });
    expect(dupKeys.status).toBe(400);
    const noOptions = await request(app).post('/api/v1/forms').set(auth(A)).send({ name: 'Bad', fields: [{ key: 'pick', label: 'Pick', type: 'select', options: [] }] });
    expect(noOptions.status).toBe(400);
    const badKey = await request(app).post('/api/v1/forms').set(auth(A)).send({ name: 'Bad', fields: [{ key: 'Bad Key', label: 'x' }] });
    expect(badKey.status).toBe(400);
    const badSheet = await request(app).post('/api/v1/forms').set(auth(A)).send({ ...SURVEY, googleSheet: { spreadsheetId: 'not a sheet!', sheetName: 'S' } });
    expect(badSheet.status).toBe(400);
    const pasted = await request(app)
      .post('/api/v1/forms')
      .set(auth(A))
      .send({ ...SURVEY, name: 'With sheet', googleSheet: { spreadsheetId: 'https://docs.google.com/spreadsheets/d/1AbCdEfGhIjKlMnOpQrStUvWxYz0123456789/edit#gid=0', sheetName: 'Leads' } });
    expect(pasted.status).toBe(201);
    expect(pasted.body.googleSheet.spreadsheetId).toBe('1AbCdEfGhIjKlMnOpQrStUvWxYz0123456789');
  });

  it('enforces permissions: analysts can read but not write', async () => {
    const [m] = await db.select().from(s.tenantMembers).where(eq(s.tenantMembers.tenantId, A.tenantId));
    expect(m).toBeTruthy();
    // API key with forms:read only
    const key = await request(app).post('/api/v1/api-keys').set(auth(A)).send({ name: 'forms-read', scopes: ['forms:read'], expiresInDays: 30 });
    expect(key.status).toBe(201);
    const k = key.body.key;
    expect((await request(app).get('/api/v1/forms').set({ authorization: `Bearer ${k}` })).status).toBe(200);
    expect((await request(app).post('/api/v1/forms').set({ authorization: `Bearer ${k}` }).send(SURVEY)).status).toBe(403);
  });
});

describe('submissions', () => {
  let formId: string;
  beforeAll(async () => {
    const r = await request(app).post('/api/v1/forms').set(auth(A)).send({ ...SURVEY, name: 'Routing survey' });
    formId = r.body.id;
  });

  it('coerces values by field type', async () => {
    const res = await submitForm({ tenantId: A.tenantId, formId, source: 'api', data: { roof_type: 'metal', roof_age: '12', monthly_bill: '$1,240.50', homeowner: 'Yes', email: 'Rita@Example.COM', ignored: 'x' } });
    const [sub] = await db.select().from(s.formSubmissions).where(eq(s.formSubmissions.id, res.submissionId));
    expect(sub!.data).toEqual({ roof_type: 'Metal', roof_age: 12, monthly_bill: 1240.5, homeowner: true, email: 'rita@example.com', notes: null });
    expect(res.successMessage).toBe('Thanks, a surveyor will call you.');
    expect(res.transferNumber).toBe('+14155550100');
  });

  it('rejects missing required fields and bad types with 422 details', async () => {
    const r1 = await request(app).post(`/api/v1/forms/${formId}/submissions`).set(auth(A)).send({ data: { roof_type: 'Tile' } });
    expect(r1.status).toBe(422);
    expect(r1.body.error.details.map((d: any) => d.field)).toEqual(expect.arrayContaining(['roof_age', 'homeowner']));
    const r2 = await request(app).post(`/api/v1/forms/${formId}/submissions`).set(auth(A)).send({ data: { roof_type: 'Straw', roof_age: 'old', homeowner: 'maybe' } });
    expect(r2.status).toBe(422);
    expect(r2.body.error.details).toHaveLength(3);
  });

  it('applies routing (tags, lead stage, task) and emits form.submitted with the documented payload', async () => {
    const r = await request(app).post(`/api/v1/forms/${formId}/submissions`).set(auth(A)).send({ contactId, data: { roof_type: 'Tile', roof_age: 4, homeowner: true } });
    expect(r.status).toBe(201);
    const [c] = await db.select().from(s.contacts).where(eq(s.contacts.id, contactId));
    expect(c!.tags).toContain('solar-survey');
    expect(c!.leadStage).toBe('qualified');
    const [task] = await db.select().from(s.tasks).where(eq(s.tasks.dedupeKey, `form-task:${r.body.submissionId}`));
    expect(task).toBeTruthy();
    const [f] = await db.select().from(s.forms).where(eq(s.forms.id, formId));
    expect(f!.submissionCount).toBe(2);

    const [ev] = await db.select().from(s.domainEvents).where(and(eq(s.domainEvents.tenantId, A.tenantId), eq(s.domainEvents.type, 'form.submitted'))).orderBy(desc(s.domainEvents.createdAt)).limit(1);
    const data = (ev!.payload as any).data;
    expect(data).toMatchObject({
      formId,
      nodeId: null,
      agentId: null,
      form: { id: formId, name: 'Routing survey' },
      submission: { id: r.body.submissionId, formId, nodeId: null, source: 'manual', data: { roof_type: 'Tile', roof_age: 4, homeowner: true } },
      contact: { id: contactId, phone: '+14155550123', leadStage: 'qualified' },
      call: null,
    });
    expect(typeof data.submission.createdAt).toBe('string');
    expect(matchesEndpointFilters({ formIds: [formId] }, data)).toBe(true);
    expect(matchesEndpointFilters({ formIds: ['00000000-0000-0000-0000-000000000000'] }, data)).toBe(false);
  });

  it('lists, filters, updates status and exports CSV with formula escaping', async () => {
    await submitForm({ tenantId: A.tenantId, formId, source: 'widget', data: { roof_type: 'Metal', roof_age: 1, homeowner: false, notes: '=HYPERLINK("http://evil.test","x")' } });
    const list = await request(app).get(`/api/v1/forms/${formId}/submissions`).set(auth(A)).query({ source: 'widget' });
    expect(list.status).toBe(200);
    expect(list.body.total).toBe(1);
    const id = list.body.items[0].id;
    const upd = await request(app).patch(`/api/v1/form-submissions/${id}`).set(auth(A)).send({ status: 'reviewed' });
    expect(upd.status).toBe(200);
    expect((await request(app).get(`/api/v1/forms/${formId}/submissions`).set(auth(A)).query({ status: 'reviewed' })).body.total).toBe(1);
    expect((await request(app).patch(`/api/v1/form-submissions/${id}`).set(auth(A)).send({ status: 'bogus' })).status).toBe(400);
    const detail = await request(app).get(`/api/v1/form-submissions/${id}`).set(auth(A));
    expect(detail.status).toBe(200);
    expect(detail.body.form.name).toBe('Routing survey');

    const csv = await request(app).get(`/api/v1/forms/${formId}/submissions/export.csv`).set(auth(A));
    expect(csv.status).toBe(200);
    expect(csv.headers['content-type']).toContain('text/csv');
    expect(csv.text.split('\r\n')[0]).toContain('Roof age (years)');
    expect(csv.text).toContain(`"'=HYPERLINK(""http://evil.test"",""x"")"`);
    expect(csv.text).not.toMatch(/(^|,)=HYPERLINK/m);
  });

  it('isolates tenants', async () => {
    const [sub] = await db.select().from(s.formSubmissions).where(eq(s.formSubmissions.formId, formId)).limit(1);
    expect((await request(app).get(`/api/v1/forms/${formId}`).set(auth(B))).status).toBe(404);
    expect((await request(app).patch(`/api/v1/forms/${formId}`).set(auth(B)).send({ name: 'Hacked' })).status).toBe(404);
    expect((await request(app).get(`/api/v1/forms/${formId}/submissions`).set(auth(B))).status).toBe(404);
    expect((await request(app).get(`/api/v1/forms/${formId}/submissions/export.csv`).set(auth(B))).status).toBe(404);
    expect((await request(app).post(`/api/v1/forms/${formId}/submissions`).set(auth(B)).send({ data: {} })).status).toBe(404);
    expect((await request(app).get(`/api/v1/form-submissions/${sub!.id}`).set(auth(B))).status).toBe(404);
    expect((await request(app).patch(`/api/v1/form-submissions/${sub!.id}`).set(auth(B)).send({ status: 'archived' })).status).toBe(404);
    expect((await request(app).get('/api/v1/forms').set(auth(B))).body.items).toHaveLength(0);
    // B's own form cannot link A's contact.
    const bf = await request(app).post('/api/v1/forms').set(auth(B)).send({ name: 'B form', fields: [{ key: 'name', label: 'Name' }] });
    expect((await request(app).post(`/api/v1/forms/${bf.body.id}/submissions`).set(auth(B)).send({ contactId, data: { name: 'x' } })).status).toBe(400);
  });
});

describe('filling forms from calls', () => {
  it('extracts answers offline and submits only when required fields are present', async () => {
    const form = await request(app)
      .post('/api/v1/forms')
      .set(auth(A))
      .send({
        name: 'Callback request',
        fields: [
          { key: 'callback_number', label: 'Callback number', type: 'phone', required: true },
          { key: 'homeowner', label: 'Are you the homeowner', type: 'boolean', required: true },
          { key: 'email', label: 'Email', type: 'email' },
          { key: 'monthly_bill', label: 'Monthly bill', type: 'number' },
        ],
      });
    expect(form.status).toBe(201);
    const [agent] = await db.insert(s.agents).values({ tenantId: A.tenantId, name: 'Form agent', agentType: 'prompt', status: 'published', config: { formIds: [form.body.id] } }).returning();
    const conversation = [
      { speaker: 'agent', text: 'Hi! Are you the homeowner at this address?', at: 0 },
      { speaker: 'caller', text: 'Yes I am, we bought it last year.', at: 3 },
      { speaker: 'agent', text: 'Great. What is your average monthly bill?', at: 6 },
      { speaker: 'caller', text: 'About $180 a month.', at: 9 },
      { speaker: 'agent', text: 'What number should we call you back on?', at: 12 },
      { speaker: 'caller', text: 'Call me on (415) 555-0199, or email me at rita@example.com', at: 15 },
    ];
    const extracted = extractOffline(
      form.body.fields,
      conversation.map(({ speaker, text }) => ({ speaker, text })),
      {},
    );
    expect(extracted).toMatchObject({ homeowner: true, monthly_bill: '180', email: 'rita@example.com' });

    const [call] = await db
      .insert(s.calls)
      .values({ tenantId: A.tenantId, agentId: agent!.id, contactId, direction: 'outbound', provider: 'simulator', status: 'completed', conversation, idempotencyKey: `test-form-call-${Date.now()}`, endedAt: new Date() })
      .returning();
    const submitted = await fillFormsFromCall(A.tenantId, call!.id);
    expect(submitted).toEqual([form.body.id]);
    const [sub] = await db.select().from(s.formSubmissions).where(eq(s.formSubmissions.callId, call!.id));
    expect(sub!.source).toBe('call');
    expect(sub!.agentId).toBe(agent!.id);
    expect(sub!.data).toMatchObject({ callback_number: '+14155550199', homeowner: true, monthly_bill: 180, email: 'rita@example.com' });
    // Idempotent on retry.
    expect(await fillFormsFromCall(A.tenantId, call!.id)).toEqual([]);

    // A call without the required answers is not submitted.
    const [call2] = await db
      .insert(s.calls)
      .values({ tenantId: A.tenantId, agentId: agent!.id, contactId, direction: 'outbound', provider: 'simulator', status: 'completed', conversation: [{ speaker: 'agent', text: 'Hello?', at: 0 }, { speaker: 'caller', text: 'Not interested, thanks.', at: 2 }], idempotencyKey: `test-form-call2-${Date.now()}` })
      .returning();
    expect(await fillFormsFromCall(A.tenantId, call2!.id)).toEqual([]);
    await drainQueue(20);
  });
});

describe('demo seed', () => {
  it('seeds three forms, submissions and a sandbox Google connection', async () => {
    const { seedFormsGoogleDemo } = await import('../src/db/seed/feature-forms-google');
    const C = await register('forms-seed@example.com', 'Seed Gamma');
    const [owner] = await db.select().from(s.users).where(eq(s.users.id, C.userId));
    const [agent] = await db.insert(s.agents).values({ tenantId: C.tenantId, name: 'Leo', agentType: 'incoming' }).returning();
    const people = [];
    for (let i = 0; i < 5; i++) {
      const [c] = await db.insert(s.contacts).values({ tenantId: C.tenantId, firstName: `Demo${i}`, lastName: 'Person', phoneE164: `+1415555020${i}` }).returning();
      people.push(c!);
    }
    const ago = (days: number, hour = 10, minute = 0) => {
      const d = new Date(Date.now() - days * 86_400_000);
      d.setUTCHours(hour, minute, 0, 0);
      return d;
    };
    const res = await seedFormsGoogleDemo({ tenantId: C.tenantId, timezone: 'UTC', owner: owner!, team: [owner!], ava: agent!, leo: agent!, contacts: people, mainLine: {} as any, ago });
    expect(Object.keys(res.formIds).sort()).toEqual(['callback_request', 'feedback', 'solar_survey']);
    const subs = await db.select().from(s.formSubmissions).where(eq(s.formSubmissions.tenantId, C.tenantId));
    expect(subs.length).toBeGreaterThanOrEqual(40);
    const logs = await db.select().from(s.integrationSyncLogs).where(eq(s.integrationSyncLogs.tenantId, C.tenantId));
    expect(logs.length).toBeGreaterThanOrEqual(25);
    const [conn] = await db.select().from(s.integrationConnections).where(eq(s.integrationConnections.tenantId, C.tenantId));
    expect(conn!.mode).toBe('sandbox');
    const list = await request(app).get('/api/v1/forms').set(auth(C));
    expect(list.body.items).toHaveLength(3);
  });
});
