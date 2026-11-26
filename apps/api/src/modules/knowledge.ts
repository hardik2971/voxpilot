import path from 'node:path';
import crypto from 'node:crypto';
import { Router } from 'express';
import multer from 'multer';
import { and, desc, eq, sql } from 'drizzle-orm';
import { createKnowledgeTextSchema, createKnowledgeUrlSchema, createKnowledgeWebsiteSchema, KNOWLEDGE_ALLOWED_EXTENSIONS, KNOWLEDGE_MAX_FILE_BYTES, KNOWLEDGE_PAGE_STATUSES, websiteCrawlOptionsSchema } from '@voxpilot/shared';
import { db } from '../db/client';
import { agents, knowledgeChunks, knowledgePages, knowledgeSources } from '../db/schema';
import { badRequest, limitReached, notFound } from '../lib/errors';
import { assertPublicUrl, SsrfError } from '../lib/ssrf';
import { requirePermission, requireTenant, tid } from '../middleware/auth';
import { paged, pagination, parse } from '../middleware/http';
import { enqueue } from '../queue/queue';
import { audit } from '../services/audit';
import { getPlanForTenant } from '../services/limits';
import { getSettings } from '../services/settings';
import { deleteObject, putObject } from '../services/storage';
import { retrieve } from '../engine/knowledge';
import { effectiveMaxPages } from '../engine/crawler';

export const knowledgeRouter = Router();
knowledgeRouter.use(requireTenant);

const upload = multer({ storage: multer.memoryStorage(), limits: { fileSize: KNOWLEDGE_MAX_FILE_BYTES, files: 1 } });

const MAGIC: Record<string, (b: Buffer) => boolean> = {
  '.pdf': (b) => b.subarray(0, 5).toString() === '%PDF-',
  '.docx': (b) => b[0] === 0x50 && b[1] === 0x4b, // ZIP container
  '.txt': (b) => !b.subarray(0, 4096).includes(0),
  '.md': (b) => !b.subarray(0, 4096).includes(0),
  '.markdown': (b) => !b.subarray(0, 4096).includes(0),
};

async function assertStorageQuota(tenantId: string, adding: number) {
  const plan = await getPlanForTenant(tenantId);
  const limitMb = plan?.limits?.knowledgeMb ?? 20;
  const [used] = await db.select({ n: sql<number>`coalesce(sum(${knowledgeSources.sizeBytes}), 0)::bigint` }).from(knowledgeSources).where(eq(knowledgeSources.tenantId, tenantId));
  if (Number(used?.n ?? 0) + adding > limitMb * 1024 * 1024) throw limitReached(`Knowledge storage limit of ${limitMb} MB reached. Remove sources or upgrade your plan.`);
}

knowledgeRouter.get('/knowledge/sources', requirePermission('knowledge.view'), async (req, res) => {
  const rows = await db
    .select({
      id: knowledgeSources.id,
      type: knowledgeSources.type,
      name: knowledgeSources.name,
      status: knowledgeSources.status,
      sourceRef: knowledgeSources.sourceRef,
      mimeType: knowledgeSources.mimeType,
      sizeBytes: knowledgeSources.sizeBytes,
      chunkCount: knowledgeSources.chunkCount,
      error: knowledgeSources.error,
      embeddingModel: knowledgeSources.embeddingModel,
      lastIndexedAt: knowledgeSources.lastIndexedAt,
      options: knowledgeSources.options,
      progress: knowledgeSources.progress,
      nextRefreshAt: knowledgeSources.nextRefreshAt,
      createdAt: knowledgeSources.createdAt,
    })
    .from(knowledgeSources)
    .where(eq(knowledgeSources.tenantId, tid(req)))
    .orderBy(desc(knowledgeSources.createdAt));
  const plan = await getPlanForTenant(tid(req));
  const used = rows.reduce((n, r) => n + r.sizeBytes, 0);
  const agentRows = await db.select({ id: agents.id, name: agents.name, config: agents.config }).from(agents).where(eq(agents.tenantId, tid(req)));
  const usage = new Map<string, string[]>();
  for (const a of agentRows) for (const sid of ((a.config as any)?.knowledgeSourceIds ?? []) as string[]) usage.set(sid, [...(usage.get(sid) ?? []), a.name]);
  res.json({
    items: rows.map((r) => ({ ...r, usedByAgents: usage.get(r.id) ?? [], sourceRef: r.type === 'file' ? null : r.sourceRef })),
    storage: { usedBytes: used, limitBytes: (plan?.limits?.knowledgeMb ?? 20) * 1024 * 1024 },
  });
});

knowledgeRouter.post('/knowledge/sources', requirePermission('knowledge.manage'), upload.single('file'), async (req, res) => {
  const tenantId = tid(req);
  let values: typeof knowledgeSources.$inferInsert;
  if (req.file) {
    const ext = path.extname(req.file.originalname).toLowerCase();
    if (!(KNOWLEDGE_ALLOWED_EXTENSIONS as readonly string[]).includes(ext)) throw badRequest(`Unsupported file type. Allowed: ${KNOWLEDGE_ALLOWED_EXTENSIONS.join(', ')}`);
    if (!MAGIC[ext]?.(req.file.buffer)) throw badRequest('File contents do not match the file extension');
    await assertStorageQuota(tenantId, req.file.size);
    const key = `tenants/${tenantId}/knowledge/${crypto.randomUUID()}${ext}`;
    await putObject(key, req.file.buffer);
    values = { tenantId, type: 'file', name: req.file.originalname.slice(0, 160), sourceRef: key, mimeType: req.file.mimetype, sizeBytes: req.file.size, createdBy: req.auth!.userId };
  } else if ((req.body as any)?.type === 'website') {
    const settings = await getSettings();
    if (!settings.featureFlags.knowledgeUrlIngestion) throw badRequest('Website crawling is disabled by the platform administrator');
    const input = parse(createKnowledgeWebsiteSchema, req.body);
    try {
      await assertPublicUrl(input.startUrl);
    } catch (err) {
      throw badRequest(err instanceof SsrfError ? err.message : 'Invalid URL');
    }
    const { type: _t, name, authorized: _a, ...crawl } = input;
    const options = { ...crawl, maxPages: await effectiveMaxPages(tenantId, crawl.maxPages) };
    values = { tenantId, type: 'website', name: name || new URL(input.startUrl).hostname, sourceRef: input.startUrl, options, progress: { phase: 'queued' }, createdBy: req.auth!.userId };
  } else if ((req.body as any)?.type === 'url') {
    const settings = await getSettings();
    if (!settings.featureFlags.knowledgeUrlIngestion) throw badRequest('URL ingestion is disabled by the platform administrator');
    const input = parse(createKnowledgeUrlSchema, req.body);
    try {
      await assertPublicUrl(input.url);
    } catch (err) {
      throw badRequest(err instanceof SsrfError ? err.message : 'Invalid URL');
    }
    values = { tenantId, type: 'url', name: input.name || new URL(input.url).hostname + new URL(input.url).pathname, sourceRef: input.url, createdBy: req.auth!.userId };
  } else {
    const input = parse(createKnowledgeTextSchema, req.body);
    const size = Buffer.byteLength(input.content);
    await assertStorageQuota(tenantId, size);
    values = { tenantId, type: 'text', name: input.name, contentText: input.content, sizeBytes: size, mimeType: 'text/plain', createdBy: req.auth!.userId };
  }
  const [src] = await db.insert(knowledgeSources).values(values).returning();
  if (src!.type === 'website') await enqueue('knowledge.crawl', { sourceId: src!.id }, { tenantId, dedupeKey: `crawl:${src!.id}:0`, maxAttempts: 1 });
  else await enqueue('knowledge.ingest', { sourceId: src!.id }, { tenantId, dedupeKey: `ingest:${src!.id}:0`, maxAttempts: 2 });
  await audit(req, 'knowledge.source_created', { type: 'knowledge_source', id: src!.id }, { type: src!.type, name: src!.name });
  res.status(201).json({ ...src, contentText: undefined });
});

knowledgeRouter.get('/knowledge/sources/:id', requirePermission('knowledge.view'), async (req, res) => {
  const [src] = await db.select().from(knowledgeSources).where(and(eq(knowledgeSources.id, String(req.params.id)), eq(knowledgeSources.tenantId, tid(req))));
  if (!src) throw notFound('Knowledge source');
  const chunks = await db
    .select({ id: knowledgeChunks.id, chunkIndex: knowledgeChunks.chunkIndex, content: knowledgeChunks.content, tokenCount: knowledgeChunks.tokenCount })
    .from(knowledgeChunks)
    .where(and(eq(knowledgeChunks.sourceId, src.id), eq(knowledgeChunks.tenantId, tid(req))))
    .orderBy(knowledgeChunks.chunkIndex)
    .limit(50);
  res.json({ ...src, contentText: src.contentText?.slice(0, 20_000), chunks });
});

knowledgeRouter.delete('/knowledge/sources/:id', requirePermission('knowledge.manage'), async (req, res) => {
  const [src] = await db.select().from(knowledgeSources).where(and(eq(knowledgeSources.id, String(req.params.id)), eq(knowledgeSources.tenantId, tid(req))));
  if (!src) throw notFound('Knowledge source');
  await db.delete(knowledgeSources).where(eq(knowledgeSources.id, src.id));
  if (src.type === 'file' && src.sourceRef) await deleteObject(src.sourceRef).catch(() => undefined);
  // Detach from agents.
  const rows = await db.select({ id: agents.id, config: agents.config }).from(agents).where(eq(agents.tenantId, tid(req)));
  for (const a of rows) {
    const ids = ((a.config as any)?.knowledgeSourceIds ?? []) as string[];
    if (ids.includes(src.id)) await db.update(agents).set({ config: { ...(a.config as object), knowledgeSourceIds: ids.filter((i) => i !== src.id) }, hasUnpublishedChanges: true }).where(eq(agents.id, a.id));
  }
  await audit(req, 'knowledge.source_deleted', { type: 'knowledge_source', id: src.id }, { name: src.name });
  res.json({ ok: true });
});

knowledgeRouter.post('/knowledge/sources/:id/reindex', requirePermission('knowledge.manage'), async (req, res) => {
  const [src] = await db.select().from(knowledgeSources).where(and(eq(knowledgeSources.id, String(req.params.id)), eq(knowledgeSources.tenantId, tid(req))));
  if (!src) throw notFound('Knowledge source');
  if (src.status === 'processing' && src.type === 'website') throw badRequest('A crawl is already running for this source');
  await db.update(knowledgeSources).set({ status: 'pending', error: null, ...(src.type === 'website' ? { progress: { phase: 'queued' } } : {}) }).where(eq(knowledgeSources.id, src.id));
  // Website sources re-crawl; only pages whose content changed are re-embedded.
  if (src.type === 'website') await enqueue('knowledge.crawl', { sourceId: src.id }, { tenantId: tid(req), dedupeKey: `crawl:${src.id}:${Date.now()}`, maxAttempts: 1 });
  else await enqueue('knowledge.ingest', { sourceId: src.id }, { tenantId: tid(req), dedupeKey: `ingest:${src.id}:${Date.now()}`, maxAttempts: 2 });
  res.json({ ok: true });
});

/** Retrieval test: shows exactly which tenant chunks an agent would see. */
knowledgeRouter.post('/knowledge/search', requirePermission('knowledge.view'), async (req, res) => {
  const query = String((req.body as any)?.query ?? '').slice(0, 500);
  let ids = Array.isArray((req.body as any)?.sourceIds) ? ((req.body as any).sourceIds as string[]) : [];
  if (!ids.length) ids = (await db.select({ id: knowledgeSources.id }).from(knowledgeSources).where(eq(knowledgeSources.tenantId, tid(req)))).map((r) => r.id);
  res.json({ items: await retrieve(tid(req), ids, query, 5) });
});

// ---------------------------------------------------------------- website sources: pages & crawl settings

knowledgeRouter.get('/knowledge/sources/:id/pages', requirePermission('knowledge.view'), async (req, res) => {
  const [src] = await db.select({ id: knowledgeSources.id }).from(knowledgeSources).where(and(eq(knowledgeSources.id, String(req.params.id)), eq(knowledgeSources.tenantId, tid(req))));
  if (!src) throw notFound('Knowledge source');
  const { page, pageSize, offset } = pagination(req.query);
  const status = String(req.query.status ?? '');
  const where = and(eq(knowledgePages.sourceId, src.id), eq(knowledgePages.tenantId, tid(req)), (KNOWLEDGE_PAGE_STATUSES as readonly string[]).includes(status) ? eq(knowledgePages.status, status) : undefined);
  const [total] = await db.select({ n: sql<number>`count(*)::int` }).from(knowledgePages).where(where);
  const items = await db
    .select({ id: knowledgePages.id, url: knowledgePages.url, canonicalUrl: knowledgePages.canonicalUrl, title: knowledgePages.title, depth: knowledgePages.depth, status: knowledgePages.status, httpStatus: knowledgePages.httpStatus, chunkCount: knowledgePages.chunkCount, sizeBytes: knowledgePages.sizeBytes, error: knowledgePages.error, lastFetchedAt: knowledgePages.lastFetchedAt, lastChangedAt: knowledgePages.lastChangedAt })
    .from(knowledgePages)
    .where(where)
    .orderBy(knowledgePages.depth, knowledgePages.canonicalUrl)
    .limit(pageSize)
    .offset(offset);
  const counts = await db.select({ status: knowledgePages.status, n: sql<number>`count(*)::int` }).from(knowledgePages).where(and(eq(knowledgePages.sourceId, src.id), eq(knowledgePages.tenantId, tid(req)))).groupBy(knowledgePages.status);
  res.json({ ...paged(items, total?.n ?? 0, page, pageSize), counts: Object.fromEntries(counts.map((c) => [c.status, c.n])) });
});

/** Update crawl settings of a website source (applies on the next crawl). */
knowledgeRouter.patch('/knowledge/sources/:id/crawl-settings', requirePermission('knowledge.manage'), async (req, res) => {
  const [src] = await db.select().from(knowledgeSources).where(and(eq(knowledgeSources.id, String(req.params.id)), eq(knowledgeSources.tenantId, tid(req))));
  if (!src) throw notFound('Knowledge source');
  if (src.type !== 'website') throw badRequest('Only website sources have crawl settings');
  const merged = parse(websiteCrawlOptionsSchema, { ...(src.options ?? {}), ...(req.body ?? {}), startUrl: (src.options as any)?.startUrl ?? src.sourceRef });
  const options = { ...merged, maxPages: await effectiveMaxPages(tid(req), merged.maxPages) };
  const nextRefreshAt = options.refreshIntervalHours > 0 ? new Date((src.lastIndexedAt?.getTime() ?? Date.now()) + options.refreshIntervalHours * 3_600_000) : null;
  const name = typeof (req.body as any)?.name === 'string' && (req.body as any).name.trim() ? String((req.body as any).name).trim().slice(0, 160) : src.name;
  const [row] = await db.update(knowledgeSources).set({ options, name, nextRefreshAt, updatedAt: new Date() }).where(eq(knowledgeSources.id, src.id)).returning();
  await audit(req, 'knowledge.crawl_settings_updated', { type: 'knowledge_source', id: src.id }, { maxPages: options.maxPages, refreshIntervalHours: options.refreshIntervalHours });
  res.json({ ...row, contentText: undefined });
});
