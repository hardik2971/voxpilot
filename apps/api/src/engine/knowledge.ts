import { createRequire } from 'node:module';
import { and, eq, inArray, sql } from 'drizzle-orm';
import mammoth from 'mammoth';
import { db } from '../db/client';
import { knowledgeChunks, knowledgeSources } from '../db/schema';
import { logger } from '../lib/logger';
import { safeFetch } from '../lib/ssrf';
import { embed } from '../providers/llm';
import { localEmbed } from '../providers/llm/local';
import { emitEvent } from '../services/events';
import { getObject } from '../services/storage';
import { enqueue, registerJob } from '../queue/queue';

const require = createRequire(import.meta.url);
// Import the library entry directly (the package index runs debug code under ESM).
const pdfParse = require('pdf-parse/lib/pdf-parse.js') as (b: Buffer) => Promise<{ text: string }>;

const MAX_TEXT_CHARS = 400_000;

export function htmlToText(html: string): string {
  return html
    .replace(/<(script|style|noscript|svg|nav|footer|header|form|iframe)[\s\S]*?<\/\1>/gi, ' ')
    .replace(/<\/(p|div|li|h[1-6]|section|article|br|tr)>/gi, '\n')
    .replace(/<br\s*\/?>/gi, '\n')
    .replace(/<[^>]+>/g, ' ')
    .replace(/&nbsp;/g, ' ')
    .replace(/&amp;/g, '&')
    .replace(/&lt;/g, '<')
    .replace(/&gt;/g, '>')
    .replace(/&quot;/g, '"')
    .replace(/&#39;|&apos;/g, "'")
    .replace(/[ \t]+/g, ' ')
    .replace(/\n\s*\n+/g, '\n\n')
    .trim();
}

export function normalizeText(t: string): string {
  return t
    .replace(/\r\n/g, '\n')
    .replace(/\u0000/g, '')
    .replace(/[ \t]+/g, ' ')
    .replace(/\n{3,}/g, '\n\n')
    .trim()
    .slice(0, MAX_TEXT_CHARS);
}

/** Paragraph-aware chunking with overlap. */
export function chunkText(text: string, size = 900, overlap = 150): string[] {
  const paras = text.split(/\n\s*\n/).map((p) => p.trim()).filter(Boolean);
  const chunks: string[] = [];
  let cur = '';
  const push = () => {
    if (cur.trim().length > 30) chunks.push(cur.trim());
  };
  for (const p of paras) {
    if (p.length > size) {
      push();
      cur = '';
      for (let i = 0; i < p.length; i += size - overlap) chunks.push(p.slice(i, i + size).trim());
      continue;
    }
    if ((cur + '\n\n' + p).length > size) {
      push();
      cur = cur.slice(-overlap) + '\n\n' + p;
    } else cur = cur ? `${cur}\n\n${p}` : p;
  }
  push();
  return chunks;
}

export async function extractText(source: typeof knowledgeSources.$inferSelect): Promise<string> {
  if (source.type === 'text') return source.contentText ?? '';
  if (source.type === 'url') {
    const res = await safeFetch(source.sourceRef!, { maxBytes: 5 * 1024 * 1024, timeoutMs: 15_000 });
    if (res.status >= 400) throw new Error(`URL returned HTTP ${res.status}`);
    if (res.contentType.includes('pdf')) return (await pdfParse(res.body)).text;
    const body = res.body.toString('utf8');
    return res.contentType.includes('html') || /<html/i.test(body) ? htmlToText(body) : body;
  }
  const buf = await getObject(source.sourceRef!);
  const name = source.name.toLowerCase();
  if (source.mimeType === 'application/pdf' || name.endsWith('.pdf')) return (await pdfParse(buf)).text;
  if (name.endsWith('.docx')) return (await mammoth.extractRawText({ buffer: buf })).value;
  return buf.toString('utf8');
}

/** Ingestion worker: extract → normalize → chunk → embed → store (tenant-scoped). */
export async function ingestSource(sourceId: string) {
  const [source] = await db.select().from(knowledgeSources).where(eq(knowledgeSources.id, sourceId));
  if (!source) return;
  // Website sources are crawled page by page (engine/crawler.ts).
  if (source.type === 'website') {
    await enqueue('knowledge.crawl', { sourceId }, { tenantId: source.tenantId, dedupeKey: `crawl:${sourceId}:${Date.now()}`, maxAttempts: 1 });
    return;
  }
  await db.update(knowledgeSources).set({ status: 'processing', error: null, updatedAt: new Date() }).where(eq(knowledgeSources.id, sourceId));
  try {
    const text = normalizeText(await extractText(source));
    if (text.length < 20) throw new Error('No readable text was found in this source');
    const chunks = chunkText(text);
    const vectors: number[][] = [];
    let model = 'local-hash-1536';
    for (let i = 0; i < chunks.length; i += 64) {
      const r = await embed(source.tenantId, chunks.slice(i, i + 64));
      vectors.push(...r.vectors);
      model = r.model;
    }
    await db.transaction(async (tx) => {
      await tx.delete(knowledgeChunks).where(eq(knowledgeChunks.sourceId, sourceId));
      for (let i = 0; i < chunks.length; i += 100) {
        await tx.insert(knowledgeChunks).values(
          chunks.slice(i, i + 100).map((content, j) => ({
            sourceId,
            tenantId: source.tenantId,
            chunkIndex: i + j,
            content,
            tokenCount: Math.ceil(content.length / 4),
            embedding: vectors[i + j]!,
            metadata: { sourceName: source.name, sourceType: source.type },
          })),
        );
      }
      await tx
        .update(knowledgeSources)
        .set({
          status: 'ready',
          chunkCount: chunks.length,
          embeddingModel: model,
          contentText: source.type === 'text' ? source.contentText : text.slice(0, 20_000),
          sizeBytes: source.sizeBytes || Buffer.byteLength(text),
          lastIndexedAt: new Date(),
          updatedAt: new Date(),
        })
        .where(eq(knowledgeSources.id, sourceId));
      await emitEvent(source.tenantId, 'knowledge_source.ready', { sourceId, name: source.name, chunks: chunks.length }, { tx });
    });
    logger.info({ sourceId, chunks: chunks.length, model }, 'knowledge source indexed');
  } catch (err) {
    await db
      .update(knowledgeSources)
      .set({ status: 'failed', error: (err as Error).message.slice(0, 500), updatedAt: new Date() })
      .where(eq(knowledgeSources.id, sourceId));
    logger.warn({ sourceId, err: (err as Error).message }, 'knowledge ingestion failed');
  }
}

export interface RetrievedChunk {
  chunkId: string;
  sourceId: string;
  sourceName: string;
  content: string;
  score: number;
}

/** Retrieve the most relevant chunks for a query, strictly filtered to the tenant and selected sources. */
export async function retrieve(tenantId: string, sourceIds: string[], query: string, k = 4): Promise<RetrievedChunk[]> {
  if (!sourceIds.length || !query.trim()) return [];
  const sources = await db
    .select({ id: knowledgeSources.id, model: knowledgeSources.embeddingModel })
    .from(knowledgeSources)
    .where(and(eq(knowledgeSources.tenantId, tenantId), inArray(knowledgeSources.id, sourceIds), eq(knowledgeSources.status, 'ready')));
  if (!sources.length) return [];
  const byModel = new Map<string, string[]>();
  for (const s of sources) byModel.set(s.model ?? 'local-hash-1536', [...(byModel.get(s.model ?? 'local-hash-1536') ?? []), s.id]);
  const results: RetrievedChunk[] = [];
  for (const [model, ids] of byModel) {
    const vec = model.startsWith('local') ? localEmbed(query) : (await embed(tenantId, [query])).vectors[0]!;
    const literal = `[${vec.join(',')}]`;
    const rows = await db
      .select({
        chunkId: knowledgeChunks.id,
        sourceId: knowledgeChunks.sourceId,
        sourceName: knowledgeSources.name,
        content: knowledgeChunks.content,
        distance: sql<number>`${knowledgeChunks.embedding} <=> ${literal}::vector`,
      })
      .from(knowledgeChunks)
      .innerJoin(knowledgeSources, eq(knowledgeSources.id, knowledgeChunks.sourceId))
      .where(and(eq(knowledgeChunks.tenantId, tenantId), inArray(knowledgeChunks.sourceId, ids)))
      .orderBy(sql`${knowledgeChunks.embedding} <=> ${literal}::vector`)
      .limit(k);
    results.push(...rows.map((r) => ({ chunkId: r.chunkId, sourceId: r.sourceId, sourceName: r.sourceName, content: r.content, score: Number((1 - Number(r.distance)).toFixed(4)) })));
  }
  return results.sort((a, b) => b.score - a.score).slice(0, k);
}

registerJob('knowledge.ingest', 'knowledge', async (data: { sourceId: string }) => ingestSource(data.sourceId));
