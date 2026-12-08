import { beforeAll, describe, expect, it } from 'vitest';
import request from 'supertest';
import { and, eq } from 'drizzle-orm';
import type { Express } from 'express';
import { runMigrations } from '../src/db/migrate';
import { ensureBaseData } from '../src/db/seed/base';
import { db } from '../src/db/client';
import * as s from '../src/db/schema';
import { createApp } from '../src/app';
import '../src/engine';
import { drainQueue } from '../src/queue/queue';

let app: Express;
const PW = 'Str0ngPassw0rd!';

interface Ctx {
  token: string;
  tenantId: string;
  userId: string;
}

async function register(email: string, company: string): Promise<Ctx> {
  const res = await request(app).post('/api/v1/auth/register').send({ name: 'Dev Owner', email, password: PW, companyName: company, acceptTerms: true, country: 'US', timezone: 'UTC' });
  expect(res.status).toBe(201);
  return { token: res.body.accessToken, tenantId: res.body.tenant.id, userId: res.body.user.id };
}

const auth = (c: Ctx | string) => ({ authorization: `Bearer ${typeof c === 'string' ? c : c.token}` });

async function makeKey(c: Ctx, scopes: string[], extra: Record<string, unknown> = {}) {
  const r = await request(app).post('/api/v1/api-keys').set(auth(c)).send({ name: `key ${scopes.join(' ')}`, expiresInDays: 30, scopes, ...extra });
  expect(r.status).toBe(201);
  return r.body.key as string;
}

async function knowledgeSource(c: Ctx, name: string) {
  const [row] = await db.insert(s.knowledgeSources).values({ tenantId: c.tenantId, type: 'text', name, status: 'ready', contentText: 'Opening hours are 9 to 5.' }).returning();
  return row!.id;
}
async function form(c: Ctx, name: string) {
  const [row] = await db.insert(s.forms).values({ tenantId: c.tenantId, name, fields: [{ key: 'email', label: 'Email', type: 'email', required: true }] }).returning();
  return row!.id;
}
const agentCount = async (c: Ctx) => (await db.select().from(s.agents).where(eq(s.agents.tenantId, c.tenantId))).length;

let A: Ctx;
let B: Ctx;
let agentId: string;

beforeAll(async () => {
  await runMigrations();
  await ensureBaseData();
  app = createApp();
  A = await register('dev-owner-a@example.com', 'Dev Alpha');
  B = await register('dev-owner-b@example.com', 'Dev Beta');
  const [scale] = await db.select().from(s.plans).where(eq(s.plans.slug, 'scale'));
  for (const t of [A, B]) await db.update(s.tenants).set({ planId: scale!.id }).where(eq(s.tenants.id, t.tenantId));
  const ks = await knowledgeSource(A, 'Pricing FAQ');
  const fm = await form(A, 'Lead capture');
  const create = await request(app)
    .post('/api/v1/agents')
    .set(auth(A))
    .send({ name: 'Export Me', direction: 'outbound', config: { greeting: 'Hi there', systemPrompt: 'Be helpful.', knowledgeSourceIds: [ks], formIds: [fm] } });
  expect(create.status).toBe(201);
  agentId = create.body.id;
});

describe('agent export / import via API keys', () => {
  it('enforces agents:read for export and agents:write for import', async () => {
    const read = await makeKey(A, ['agents:read']);
    const exp = await request(app).get(`/api/v1/agents/${agentId}/export`).set(auth(read));
    expect(exp.status).toBe(200);
    expect((await request(app).post('/api/v1/agents/import').set(auth(read)).send(exp.body)).status).toBe(403);
    const calls = await makeKey(A, ['calls:read']);
    expect((await request(app).get(`/api/v1/agents/${agentId}/export`).set(auth(calls))).status).toBe(403);
    const write = await makeKey(A, ['agents:write']);
    const imp = await request(app).post('/api/v1/agents/import').set(auth(write)).send(exp.body);
    expect(imp.status).toBe(201);
    expect(imp.body.status).toBe('draft');
  });

  it('exports a stable v2 document with references by name and re-links them on import', async () => {
    const exp = await request(app).get(`/api/v1/agents/${agentId}/export`).set(auth(A));
    expect(exp.body).toMatchObject({ format: 'voxpilot.agent', version: 2, agent: { name: 'Export Me' } });
    expect(exp.body.agent.config.knowledgeSourceIds).toEqual([]);
    expect(exp.body.agent.config.formIds).toEqual([]);
    expect(exp.body.references.knowledgeSources).toEqual([{ name: 'Pricing FAQ', type: 'text' }]);
    expect(exp.body.references.forms).toEqual([{ name: 'Lead capture', at: 'config' }]);
    expect(JSON.stringify(exp.body)).not.toContain(A.tenantId);

    // Workspace B has a knowledge source with the same name (different case) but no such form.
    const bKs = await knowledgeSource(B, 'pricing faq');
    const keyB = await makeKey(B, ['agents:write']);
    const imp = await request(app).post('/api/v1/agents/import').set(auth(keyB)).send(exp.body);
    expect(imp.status).toBe(201);
    expect(imp.body.config.knowledgeSourceIds).toEqual([bKs]);
    expect(imp.body.config.formIds).toEqual([]);
    expect(imp.body.import.references.unresolved).toEqual([{ kind: 'form', name: 'Lead capture', at: 'config' }]);
    // v1 documents still import.
    const v1 = { format: 'voxpilot.agent', version: 1, agent: { name: 'Legacy v1', config: { greeting: 'Hello' } } };
    expect((await request(app).post('/api/v1/agents/import').set(auth(keyB)).send(v1)).status).toBe(201);
  });

  it('dry run reports what would change without writing', async () => {
    const exp = await request(app).get(`/api/v1/agents/${agentId}/export`).set(auth(A));
    const before = await agentCount(A);
    const dry = await request(app).post('/api/v1/agents/import?dryRun=true').set(auth(A)).send(exp.body);
    expect(dry.status).toBe(200);
    expect(dry.body).toMatchObject({ dryRun: true, valid: true, action: 'create', problems: [] });
    expect(await agentCount(A)).toBe(before);

    const doc = { ...exp.body, agent: { ...exp.body.agent, name: 'Export Me v2', config: { ...exp.body.agent.config, greeting: 'Hello again' } } };
    const dryUpd = await request(app).post('/api/v1/agents/import').set(auth(A)).send({ ...doc, mode: 'update', targetAgentId: agentId, dryRun: true });
    expect(dryUpd.status).toBe(200);
    expect(dryUpd.body.action).toBe('update');
    expect(dryUpd.body.changes).toEqual(expect.arrayContaining([{ field: 'name', from: 'Export Me', to: 'Export Me v2' }, { field: 'config.greeting', from: 'Hi there', to: 'Hello again' }]));
    // Knowledge/form links re-resolve to the same ids, so they are not reported as changes.
    expect(dryUpd.body.changes.map((c: any) => c.field)).not.toContain('config.knowledgeSourceIds');
    const [row] = await db.select().from(s.agents).where(eq(s.agents.id, agentId));
    expect(row!.name).toBe('Export Me');

    // An unknown (or foreign) target agent is a 404, even for a dry run.
    const bad = await request(app).post('/api/v1/agents/import?dryRun=true').set(auth(A)).send({ ...doc, mode: 'update', targetAgentId: '00000000-0000-4000-8000-000000000000' });
    expect(bad.status).toBe(404);

    const upd = await request(app).post('/api/v1/agents/import').set(auth(A)).send({ ...doc, mode: 'update', targetAgentId: agentId });
    expect(upd.status).toBe(200);
    expect(upd.body).toMatchObject({ id: agentId, name: 'Export Me v2', hasUnpublishedChanges: true });
    expect(upd.body.config.greeting).toBe('Hello again');
    expect(upd.body.config.knowledgeSourceIds).toHaveLength(1);
    expect((await request(app).post('/api/v1/agents/import').set(auth(A)).send({ ...doc, mode: 'update' })).status).toBe(400);
  });

  it('is tenant-isolated for update mode', async () => {
    const exp = await request(app).get(`/api/v1/agents/${agentId}/export`).set(auth(A));
    const keyB = await makeKey(B, ['agents:write']);
    const r = await request(app).post('/api/v1/agents/import').set(auth(keyB)).send({ ...exp.body, mode: 'update', targetAgentId: agentId });
    expect(r.status).toBe(404);
    const [row] = await db.select().from(s.agents).where(eq(s.agents.id, agentId));
    expect(row!.tenantId).toBe(A.tenantId);
  });

  it('honours Idempotency-Key', async () => {
    const exp = await request(app).get(`/api/v1/agents/${agentId}/export`).set(auth(A));
    const key = await makeKey(A, ['agents:write']);
    const doc = { ...exp.body, agent: { ...exp.body.agent, name: 'Idem agent' } };
    const before = await agentCount(A);
    const first = await request(app).post('/api/v1/agents/import').set(auth(key)).set('Idempotency-Key', 'import-0001-abc').send(doc);
    expect(first.status).toBe(201);
    const again = await request(app).post('/api/v1/agents/import').set(auth(key)).set('Idempotency-Key', 'import-0001-abc').send(doc);
    expect(again.status).toBe(201);
    expect(again.headers['idempotent-replayed']).toBe('true');
    expect(again.body.id).toBe(first.body.id);
    expect(await agentCount(A)).toBe(before + 1);
    const reused = await request(app).post('/api/v1/agents/import').set(auth(key)).set('Idempotency-Key', 'import-0001-abc').send({ ...doc, agent: { ...doc.agent, name: 'Different' } });
    expect(reused.status).toBe(422);
    expect(reused.body.error.code).toBe('idempotency_key_reused');
    // Keys are per workspace: B can use the same key string independently.
    const keyB = await makeKey(B, ['agents:write']);
    const other = await request(app).post('/api/v1/agents/import').set(auth(keyB)).set('Idempotency-Key', 'import-0001-abc').send(doc);
    expect(other.status).toBe(201);
    expect(other.body.id).not.toBe(first.body.id);
    expect((await request(app).post('/api/v1/agents/import').set(auth(key)).set('Idempotency-Key', 'bad key!').send(doc)).status).toBe(400);
  });
});

describe('bulk contact import', () => {
  it('requires contacts:write and returns per-row results', async () => {
    const readKey = await makeKey(A, ['contacts:read']);
    expect((await request(app).post('/api/v1/contacts/batch').set(auth(readKey)).send({ contacts: [{ phone: '+14155550201' }] })).status).toBe(403);
    const key = await makeKey(A, ['contacts:write']);
    await request(app).post('/api/v1/suppression').set(auth(key)).send({ phone: '+14155550205', reason: 'asked' });
    const r = await request(app)
      .post('/api/v1/contacts/batch')
      .set(auth(key))
      .send({
        tags: ['api-import'],
        contacts: [
          { externalId: 'crm-1', firstName: 'Ada', phone: '(415) 555-0201', email: 'ada@example.com', consentStatus: 'granted', consentSource: 'web form' },
          { firstName: 'Bad', phone: '12' },
          { firstName: 'Dup', phone: '+1 415 555 0201' },
          { firstName: 'Dnc', phone: '+14155550202', doNotCall: true },
          { externalId: 'unknown-ext' },
          { firstName: 'Supp', phone: '+14155550205' },
          { firstName: 'Email bad', phone: '+14155550206', email: 'not-an-email' },
          { firstName: 'UK', phone: '020 7183 8750', country: 'GB' },
        ],
      });
    expect(r.status).toBe(200);
    const st = r.body.results.map((x: any) => x.status);
    expect(st).toEqual(['created', 'error', 'error', 'created', 'error', 'created', 'error', 'created']);
    expect(r.body.results[0]).toMatchObject({ index: 0, phone: '+14155550201' });
    expect(r.body.results[1].errors[0]).toMatchObject({ field: 'phone', code: 'invalid' });
    expect(r.body.results[2].errors[0].code).toBe('duplicate_in_batch');
    expect(r.body.results[4].errors[0].code).toBe('required');
    expect(r.body.results[5].suppressed).toBe(true);
    expect(r.body.results[6].errors[0].field).toBe('email');
    expect(r.body.results[7].phone).toBe('+442071838750');
    expect(r.body.totals).toMatchObject({ received: 8, created: 4, failed: 4, doNotCallAdded: 1 });
    const [ada] = await db.select().from(s.contacts).where(and(eq(s.contacts.tenantId, A.tenantId), eq(s.contacts.externalId, 'crm-1')));
    expect(ada).toMatchObject({ phoneE164: '+14155550201', consentStatus: 'granted', consentSource: 'web form', tags: ['api-import'] });
    const dnc = await db.select().from(s.suppressionEntries).where(and(eq(s.suppressionEntries.tenantId, A.tenantId), eq(s.suppressionEntries.phoneE164, '+14155550202')));
    expect(dnc[0]?.source).toBe('api');
    const [dncContact] = await db.select().from(s.contacts).where(and(eq(s.contacts.tenantId, A.tenantId), eq(s.contacts.phoneE164, '+14155550202')));
    expect(dncContact!.consentStatus).toBe('revoked');

    // Upsert: externalId match updates, unchanged rows are reported, skip mode leaves rows alone.
    const up = await request(app)
      .post('/api/v1/contacts/batch')
      .set(auth(key))
      .send({ contacts: [{ externalId: 'crm-1', lastName: 'Lovelace' }, { phone: '+14155550202' }, { email: 'ada@example.com', company: 'Engines Ltd' }] , matchBy: ['externalId', 'phone'] });
    expect(up.body.results.map((x: any) => x.status)).toEqual(['updated', 'unchanged', 'error']);
    expect(up.body.results[0]).toMatchObject({ matchedBy: 'externalId', id: ada!.id });
    const byEmail = await request(app).post('/api/v1/contacts/batch').set(auth(key)).send({ contacts: [{ email: 'ada@example.com', company: 'Engines Ltd' }], matchBy: ['email'] });
    expect(byEmail.body.results[0]).toMatchObject({ status: 'updated', matchedBy: 'email', id: ada!.id });
    const skip = await request(app).post('/api/v1/contacts/batch').set(auth(key)).send({ contacts: [{ externalId: 'crm-1', lastName: 'Byron' }], onExisting: 'skip' });
    expect(skip.body.results[0].status).toBe('skipped');
    const [ada2] = await db.select().from(s.contacts).where(eq(s.contacts.id, ada!.id));
    expect(ada2).toMatchObject({ lastName: 'Lovelace', company: 'Engines Ltd' });
  });

  it('dry run writes nothing and batches are capped at 1,000 rows', async () => {
    const key = await makeKey(A, ['contacts:write']);
    const dry = await request(app).post('/api/v1/contacts/batch').set(auth(key)).send({ dryRun: true, contacts: [{ phone: '+14155550231' }] });
    expect(dry.body).toMatchObject({ dryRun: true, totals: { created: 1 } });
    expect(await db.select().from(s.contacts).where(and(eq(s.contacts.tenantId, A.tenantId), eq(s.contacts.phoneE164, '+14155550231')))).toHaveLength(0);
    const big = Array.from({ length: 1001 }, (_, i) => ({ phone: `+1415555${String(1000 + i).padStart(4, '0')}` }));
    const r = await request(app).post('/api/v1/contacts/batch').set(auth(key)).send({ contacts: big });
    expect(r.status).toBe(400);
  });

  it('counts a batch once against the per-key rate limit and supports Idempotency-Key', async () => {
    const key = await makeKey(A, ['contacts:write'], { rateLimitPerMin: 10 });
    const rows = Array.from({ length: 50 }, (_, i) => ({ phone: `+1415555${String(3000 + i)}` }));
    const r = await request(app).post('/api/v1/contacts/batch').set(auth(key)).set('Idempotency-Key', 'batch-rl-0001').send({ contacts: rows });
    expect(r.status).toBe(200);
    expect(r.body.totals.created).toBe(50);
    expect(String(r.headers['ratelimit'])).toMatch(/remaining=9\b/);
    const again = await request(app).post('/api/v1/contacts/batch').set(auth(key)).set('Idempotency-Key', 'batch-rl-0001').send({ contacts: rows });
    expect(again.headers['idempotent-replayed']).toBe('true');
    expect(again.body.totals.created).toBe(50);
  });

  it('applies the plan contact limit to new rows only', async () => {
    const [starter] = await db.select().from(s.plans).limit(1);
    const [tiny] = await db.insert(s.plans).values({ name: 'Tiny', slug: 'tiny-devapi', limits: { ...(starter!.limits as Record<string, number>), contacts: 2 } }).returning();
    const C = await register('dev-owner-c@example.com', 'Dev Gamma');
    await db.update(s.tenants).set({ planId: tiny!.id }).where(eq(s.tenants.id, C.tenantId));
    const key = await makeKey(C, ['contacts:write']);
    const r = await request(app).post('/api/v1/contacts/batch').set(auth(key)).send({ contacts: [{ phone: '+14155550301' }, { phone: '+14155550302' }, { phone: '+14155550303' }] });
    expect(r.body.results.map((x: any) => x.status)).toEqual(['created', 'created', 'error']);
    expect(r.body.results[2].errors[0].code).toBe('plan_limit');
    const upd = await request(app).post('/api/v1/contacts/batch').set(auth(key)).send({ contacts: [{ phone: '+14155550301', firstName: 'Still updatable' }] });
    expect(upd.body.results[0].status).toBe('updated');
  });

  it('keeps tenants isolated', async () => {
    const keyB = await makeKey(B, ['contacts:write']);
    // Same phone/externalId as a contact of A: B gets its own contact, A's is untouched.
    const r = await request(app).post('/api/v1/contacts/batch').set(auth(keyB)).send({ contacts: [{ externalId: 'crm-1', phone: '+14155550201', firstName: 'Bee' }] });
    expect(r.body.results[0].status).toBe('created');
    const [a] = await db.select().from(s.contacts).where(and(eq(s.contacts.tenantId, A.tenantId), eq(s.contacts.externalId, 'crm-1')));
    expect(a!.firstName).toBe('Ada');
    expect(r.body.results[0].id).not.toBe(a!.id);
    expect(r.body.results[0].suppressed).toBeUndefined(); // A's DNC list does not leak into B
  });

  it('runs async JSON and CSV import jobs with a status endpoint', async () => {
    const key = await makeKey(A, ['contacts:write']);
    const csv = ['First Name,Last Name,Phone,Email,External ID,Tags,Consent,Do Not Call', 'Grace,Hopper,415-555-0401,grace@example.com,crm-9,vip;navy,yes,', 'Bad,Row,abc,,,,,', 'Alan,Turing,415-555-0402,,,,,yes'].join('\n');
    const job = await request(app).post('/api/v1/contacts/import-jobs').set(auth(key)).send({ format: 'csv', csv, fileName: 'crm.csv' });
    expect(job.status).toBe(202);
    expect(job.body).toMatchObject({ status: 'queued', totalRows: 3 });
    const readKey = await makeKey(A, ['contacts:read']);
    await drainQueue();
    const st = await request(app).get(`/api/v1/contacts/import-jobs/${job.body.id}`).set(auth(readKey));
    expect(st.status).toBe(200);
    expect(st.body).toMatchObject({ status: 'completed', processedRows: 3, progressPercent: 100, totals: { created: 2, failed: 1, doNotCallAdded: 1 } });
    expect(st.body.errors[0].row).toBe(2);
    const [grace] = await db.select().from(s.contacts).where(and(eq(s.contacts.tenantId, A.tenantId), eq(s.contacts.externalId, 'crm-9')));
    expect(grace).toMatchObject({ phoneE164: '+14155550401', consentStatus: 'granted', tags: ['vip', 'navy'] });

    const rows = Array.from({ length: 1200 }, (_, i) => ({ phone: `+1415556${String(1000 + i).padStart(4, '0')}`, firstName: `Bulk ${i}` }));
    const j2 = await request(app).post('/api/v1/contacts/import-jobs').set(auth(key)).send({ format: 'json', contacts: rows, tags: ['bulk'] });
    expect(j2.status).toBe(202);
    await drainQueue();
    const st2 = await request(app).get(`/api/v1/contacts/import-jobs/${j2.body.id}`).set(auth(key));
    expect(st2.body).toMatchObject({ status: 'completed', processedRows: 1200, totals: { created: 1200 } });
    const list = await request(app).get('/api/v1/contacts/import-jobs').set(auth(key));
    expect(list.body.items.length).toBeGreaterThanOrEqual(2);
    // Other tenants cannot read the job.
    const keyB = await makeKey(B, ['contacts:read']);
    expect((await request(app).get(`/api/v1/contacts/import-jobs/${j2.body.id}`).set(auth(keyB))).status).toBe(404);
    // CSV without a phone column is rejected up front.
    expect((await request(app).post('/api/v1/contacts/import-jobs').set(auth(key)).send({ format: 'csv', csv: 'name\nX' })).status).toBe(400);
  });

  it('documents the new endpoints in OpenAPI', async () => {
    const doc = (await request(app).get('/api/v1/openapi.json')).body;
    for (const [p, m] of [
      ['/agents/{id}/export', 'get'],
      ['/agents/import', 'post'],
      ['/contacts/batch', 'post'],
      ['/contacts/import-jobs', 'post'],
      ['/contacts/import-jobs/{id}', 'get'],
    ] as const) {
      expect(doc.paths[p]?.[m], `${m} ${p}`).toBeTruthy();
      expect(doc.paths[p][m].security[0].apiKey.length).toBeGreaterThan(0);
    }
    expect(doc.paths['/contacts/batch'].post['x-required-scopes']).toEqual(['contacts:write']);
    expect(doc.components.schemas.BulkContactRow.properties.externalId).toBeTruthy();
  });
});
