import crypto from 'node:crypto';
import { and, eq, inArray, lte, ne, sql } from 'drizzle-orm';
import { CRAWL_HARD_MAX_PAGES, websiteCrawlOptionsSchema, type WebsiteCrawlOptions } from '@voxpilot/shared';
import { config } from '../config';
import { db } from '../db/client';
import { knowledgeChunks, knowledgePages, knowledgeSources } from '../db/schema';
import { logger } from '../lib/logger';
import { safeFetch, SsrfError } from '../lib/ssrf';
import { embed } from '../providers/llm';
import { enqueue, registerJob } from '../queue/queue';
import { emitEvent } from '../services/events';
import { getPlanForTenant } from '../services/limits';
import { chunkText, htmlToText, normalizeText } from './knowledge';
import { onInterval } from './hooks';

/**
 * Website knowledge source: crawls a whole site into the knowledge base.
 *  - Same host only (optionally subdomains), include/exclude path patterns, max pages / depth caps.
 *  - robots.txt is always respected (Disallow/Allow, Crawl-delay); optional sitemap.xml discovery.
 *  - Every request (including each redirect hop) goes through the SSRF guard (lib/ssrf safeFetch):
 *    private, loopback, link-local and metadata addresses are refused; size, type and time limits apply.
 *  - HTML is reduced to main-content text (nav/footer/header/aside/scripts stripped), deduped by
 *    canonical URL and content hash, chunked and embedded with the normal pipeline.
 *  - Re-crawls only re-embed pages whose content hash changed.
 */

export const CRAWLER_USER_AGENT = 'VoxPilotKnowledgeBot/1.0 (+https://voxpilot.app/bot)';
const ROBOTS_AGENT = 'voxpilotknowledgebot';
const PAGE_MAX_BYTES = 2 * 1024 * 1024;
const PAGE_TIMEOUT_MS = 15_000;
const SKIP_EXT = /\.(?:jpe?g|png|gif|webp|svg|ico|bmp|tiff?|mp[34]|m4a|wav|ogg|webm|mov|avi|zip|gz|tgz|rar|7z|exe|dmg|pkg|iso|css|js|mjs|json|xml|rss|atom|woff2?|ttf|eot|pdf|docx?|xlsx?|pptx?|csv)$/i;
const HTML_TYPES = ['text/html', 'application/xhtml+xml', 'text/plain'];

/** Test hook: per-request delay override (ms). Production uses max(500ms, robots Crawl-delay). */
export const crawlTuning = { minDelayMs: 500, concurrency: 2 };

// ---------------------------------------------------------------- URL helpers

const TRACKING = /^(utm_[a-z]+|gclid|fbclid|mc_cid|mc_eid|_ga|ref|ref_src)$/i;

export function canonicalizeUrl(raw: string, base?: string): string | null {
  let u: URL;
  try {
    u = new URL(raw, base);
  } catch {
    return null;
  }
  if (!['http:', 'https:'].includes(u.protocol)) return null;
  u.hash = '';
  u.username = '';
  u.password = '';
  u.hostname = u.hostname.toLowerCase();
  if ((u.protocol === 'http:' && u.port === '80') || (u.protocol === 'https:' && u.port === '443')) u.port = '';
  const params = [...u.searchParams.entries()].filter(([k]) => !TRACKING.test(k)).sort(([a], [b]) => a.localeCompare(b));
  u.search = params.length ? `?${new URLSearchParams(params).toString()}` : '';
  u.pathname = u.pathname.replace(/\/{2,}/g, '/').replace(/\/index\.(html?|php)$/i, '/');
  if (u.pathname.length > 1 && u.pathname.endsWith('/')) u.pathname = u.pathname.slice(0, -1);
  return u.toString();
}

const bareHost = (h: string) => h.toLowerCase().replace(/^www\./, '');

export function hostAllowed(url: URL, start: URL, includeSubdomains: boolean): boolean {
  if (url.port !== start.port) return false;
  const a = bareHost(url.hostname);
  const b = bareHost(start.hostname);
  return a === b || (includeSubdomains && a.endsWith(`.${b}`));
}

/** Glob-ish path pattern: `*` matches anything, a pattern without `*` matches as a prefix. */
export function pathMatches(pathAndQuery: string, pattern: string): boolean {
  const p = pattern.startsWith('/') || pattern.startsWith('*') ? pattern : `/${pattern}`;
  if (!p.includes('*')) return pathAndQuery === p || pathAndQuery.startsWith(p.endsWith('/') ? p : `${p}`);
  const re = new RegExp(`^${p.split('*').map((s) => s.replace(/[.+?^${}()|[\]\\]/g, '\\$&')).join('.*')}$`, 'i');
  return re.test(pathAndQuery);
}

export function patternAllowed(url: URL, opts: Pick<WebsiteCrawlOptions, 'includePatterns' | 'excludePatterns'>): boolean {
  const pq = url.pathname + url.search;
  if (opts.excludePatterns.some((p) => pathMatches(pq, p))) return false;
  return !opts.includePatterns.length || opts.includePatterns.some((p) => pathMatches(pq, p));
}

// ---------------------------------------------------------------- robots.txt

export interface RobotsRules {
  rules: { allow: boolean; path: string }[];
  crawlDelaySec: number | null;
  sitemaps: string[];
  disallowAll?: boolean;
}

export function parseRobots(text: string, agent = ROBOTS_AGENT): RobotsRules {
  const groups: { agents: string[]; rules: { allow: boolean; path: string }[]; delay: number | null }[] = [];
  const sitemaps: string[] = [];
  let cur: (typeof groups)[number] | null = null;
  let lastWasAgent = false;
  for (const rawLine of text.split(/\r?\n/)) {
    const line = rawLine.replace(/#.*$/, '').trim();
    const m = line.match(/^([A-Za-z-]+)\s*:\s*(.*)$/);
    if (!m) continue;
    const field = m[1]!.toLowerCase();
    const value = m[2]!.trim();
    if (field === 'sitemap') {
      if (value) sitemaps.push(value);
      continue;
    }
    if (field === 'user-agent') {
      if (!cur || !lastWasAgent) {
        cur = { agents: [], rules: [], delay: null };
        groups.push(cur);
      }
      cur.agents.push(value.toLowerCase());
      lastWasAgent = true;
      continue;
    }
    lastWasAgent = false;
    if (!cur) continue;
    if (field === 'disallow') {
      if (value) cur.rules.push({ allow: false, path: value });
    } else if (field === 'allow') {
      if (value) cur.rules.push({ allow: true, path: value });
    } else if (field === 'crawl-delay') {
      const n = Number(value);
      if (Number.isFinite(n) && n >= 0) cur.delay = n;
    }
  }
  const specific = groups.filter((g) => g.agents.some((a) => a !== '*' && agent.includes(a.replace(/\/.*$/, ''))));
  const chosen = specific.length ? specific : groups.filter((g) => g.agents.includes('*'));
  return { rules: chosen.flatMap((g) => g.rules), crawlDelaySec: chosen.find((g) => g.delay !== null)?.delay ?? null, sitemaps };
}

function robotsPatternMatch(path: string, pattern: string): boolean {
  const anchored = pattern.endsWith('$');
  const body = anchored ? pattern.slice(0, -1) : pattern;
  const re = new RegExp(`^${body.split('*').map((s) => s.replace(/[.+?^${}()|[\]\\]/g, '\\$&')).join('.*')}${anchored ? '$' : ''}`);
  return re.test(path);
}

/** Longest matching rule wins; Allow wins ties (RFC 9309). */
export function robotsAllows(robots: RobotsRules, url: URL): boolean {
  if (robots.disallowAll) return false;
  const path = url.pathname + url.search;
  let best: { allow: boolean; len: number } | null = null;
  for (const r of robots.rules) {
    if (!robotsPatternMatch(path, r.path)) continue;
    const len = r.path.length;
    if (!best || len > best.len || (len === best.len && r.allow)) best = { allow: r.allow, len };
  }
  return best ? best.allow : true;
}

async function fetchRobots(origin: string): Promise<RobotsRules> {
  try {
    const res = await safeFetch(`${origin}/robots.txt`, { maxBytes: 512 * 1024, timeoutMs: 10_000, accept: 'text/plain,*/*;q=0.5', userAgent: CRAWLER_USER_AGENT });
    if (res.status >= 500) return { rules: [], crawlDelaySec: null, sitemaps: [], disallowAll: true };
    if (res.status >= 400) return { rules: [], crawlDelaySec: null, sitemaps: [] }; // no robots.txt → allowed
    return parseRobots(res.body.toString('utf8'));
  } catch (err) {
    if (err instanceof SsrfError) throw err;
    return { rules: [], crawlDelaySec: null, sitemaps: [], disallowAll: true };
  }
}

// ---------------------------------------------------------------- HTML extraction

const decode = (s: string) =>
  s
    .replace(/&amp;/g, '&')
    .replace(/&lt;/g, '<')
    .replace(/&gt;/g, '>')
    .replace(/&quot;/g, '"')
    .replace(/&#39;|&apos;/g, "'")
    .replace(/&#x([0-9a-f]+);/gi, (_m, h) => String.fromCodePoint(parseInt(h, 16)))
    .replace(/&#(\d+);/g, (_m, d) => String.fromCodePoint(Number(d)));

export interface ExtractedPage {
  title: string;
  text: string;
  links: string[];
  canonical: string | null;
  noindex: boolean;
  nofollow: boolean;
}

export function extractPage(html: string, pageUrl: string): ExtractedPage {
  const head = html.match(/<head[\s\S]*?<\/head>/i)?.[0] ?? html.slice(0, 20_000);
  const title = decode(head.match(/<title[^>]*>([\s\S]*?)<\/title>/i)?.[1]?.replace(/\s+/g, ' ').trim() ?? '').slice(0, 300);
  const metaRobots = [...head.matchAll(/<meta\s+[^>]*name\s*=\s*["']?robots["']?[^>]*>/gi)].map((m) => m[0].toLowerCase()).join(' ');
  const canonicalTag = head.match(/<link\s+[^>]*rel\s*=\s*["']?canonical["']?[^>]*>/i)?.[0];
  const canonicalHref = canonicalTag?.match(/href\s*=\s*["']([^"']+)["']/i)?.[1];
  const links: string[] = [];
  for (const m of html.matchAll(/<a\s[^>]*?href\s*=\s*(?:"([^"]*)"|'([^']*)'|([^\s>]+))[^>]*>/gi)) {
    const tag = m[0].toLowerCase();
    if (/\brel\s*=\s*["']?[^"'>]*nofollow/.test(tag)) continue;
    const href = decode((m[1] ?? m[2] ?? m[3] ?? '').trim());
    if (!href || /^(mailto|tel|javascript|data):/i.test(href)) continue;
    const abs = canonicalizeUrl(href, pageUrl);
    if (abs) links.push(abs);
  }
  const body = html.match(/<body[\s\S]*<\/body>/i)?.[0] ?? html;
  const main = body.match(/<main[\s>][\s\S]*?<\/main>/i)?.[0] ?? body.match(/<article[\s>][\s\S]*?<\/article>/i)?.[0] ?? body;
  const text = htmlToText(main.replace(/<!--[\s\S]*?-->/g, ' ').replace(/<(aside|template|button|select|dialog)[\s\S]*?<\/\1>/gi, ' '));
  return {
    title,
    text: decode(text),
    links: [...new Set(links)],
    canonical: canonicalHref ? canonicalizeUrl(canonicalHref, pageUrl) : null,
    noindex: /noindex|none/.test(metaRobots),
    nofollow: /nofollow|none/.test(metaRobots),
  };
}

export function parseSitemap(xml: string): { urls: string[]; sitemaps: string[] } {
  const locs = [...xml.matchAll(/<loc>\s*([\s\S]*?)\s*<\/loc>/gi)].map((m) => decode(m[1]!.replace(/<!\[CDATA\[|\]\]>/g, '').trim()));
  return /<sitemapindex/i.test(xml) ? { urls: [], sitemaps: locs } : { urls: locs, sitemaps: [] };
}

// ---------------------------------------------------------------- crawl

type Source = typeof knowledgeSources.$inferSelect;
type PageRow = typeof knowledgePages.$inferSelect;

export interface CrawlProgress {
  phase: 'starting' | 'discovering' | 'crawling' | 'done' | 'failed';
  discovered: number;
  fetched: number;
  indexed: number;
  unchanged: number;
  skipped: number;
  failed: number;
  removed: number;
  maxPages: number;
  startedAt: string;
  finishedAt?: string;
  capped?: boolean;
}

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));
const hashText = (t: string) => crypto.createHash('sha256').update(t).digest('hex');

export async function effectiveMaxPages(tenantId: string, requested: number): Promise<number> {
  const plan = await getPlanForTenant(tenantId);
  const planCap = Number((plan?.limits as Record<string, unknown> | undefined)?.knowledgeCrawlPages ?? CRAWL_HARD_MAX_PAGES);
  return Math.max(1, Math.min(requested, config.KNOWLEDGE_CRAWL_MAX_PAGES, CRAWL_HARD_MAX_PAGES, planCap > 0 ? planCap : CRAWL_HARD_MAX_PAGES));
}

async function storageBudget(source: Source): Promise<number> {
  const plan = await getPlanForTenant(source.tenantId);
  const limit = (plan?.limits?.knowledgeMb ?? 20) * 1024 * 1024;
  const [used] = await db
    .select({ n: sql<number>`coalesce(sum(${knowledgeSources.sizeBytes}), 0)::bigint` })
    .from(knowledgeSources)
    .where(and(eq(knowledgeSources.tenantId, source.tenantId), ne(knowledgeSources.id, source.id)));
  return limit - Number(used?.n ?? 0);
}

export async function crawlWebsite(sourceId: string): Promise<CrawlProgress | null> {
  const [source] = await db.select().from(knowledgeSources).where(eq(knowledgeSources.id, sourceId));
  if (!source || source.type !== 'website') return null;
  const opts = websiteCrawlOptionsSchema.parse({ ...(source.options ?? {}), startUrl: (source.options as any)?.startUrl ?? source.sourceRef });
  const maxPages = await effectiveMaxPages(source.tenantId, opts.maxPages);
  const progress: CrawlProgress = { phase: 'starting', discovered: 0, fetched: 0, indexed: 0, unchanged: 0, skipped: 0, failed: 0, removed: 0, maxPages, startedAt: new Date().toISOString() };
  const saveProgress = async (extra: Partial<typeof knowledgeSources.$inferInsert> = {}) => {
    await db.update(knowledgeSources).set({ progress: { ...progress }, updatedAt: new Date(), ...extra }).where(eq(knowledgeSources.id, sourceId));
  };
  await saveProgress({ status: 'processing', error: null });

  try {
    const startCanon = canonicalizeUrl(opts.startUrl);
    if (!startCanon) throw new Error('Invalid start URL');
    const start = new URL(startCanon);
    const robots = await fetchRobots(start.origin);
    if (robots.disallowAll) throw new Error('robots.txt could not be read (server error); not crawling');
    if (!robotsAllows(robots, start)) throw new Error('robots.txt disallows crawling the start URL');
    const delayMs = Math.max(crawlTuning.minDelayMs, Math.min(10, robots.crawlDelaySec ?? 0) * 1000);

    // Existing pages (re-crawl): only changed content is re-embedded.
    const existing = new Map<string, PageRow>((await db.select().from(knowledgePages).where(eq(knowledgePages.sourceId, sourceId))).map((p) => [p.canonicalUrl, p]));

    // If the embedding model changed since the last crawl, everything must be re-embedded.
    let forceReembed = false;
    if (source.embeddingModel && existing.size) {
      const probe = await embed(source.tenantId, ['model probe']);
      forceReembed = probe.model !== source.embeddingModel;
    }

    const allowed = (u: URL) => hostAllowed(u, start, opts.includeSubdomains) && patternAllowed(u, opts) && robotsAllows(robots, u) && !SKIP_EXT.test(u.pathname);
    const queue: { url: string; depth: number }[] = [{ url: startCanon, depth: 0 }];
    const queued = new Set<string>([startCanon]);
    const enqueueUrl = (url: string, depth: number) => {
      if (queued.has(url) || depth > opts.maxDepth || queued.size >= maxPages * 4) return;
      let u: URL;
      try {
        u = new URL(url);
      } catch {
        return;
      }
      if (!allowed(u)) return;
      queued.add(url);
      queue.push({ url, depth });
    };

    if (opts.useSitemap) {
      progress.phase = 'discovering';
      await saveProgress();
      const sitemapUrls = [...new Set([...robots.sitemaps, `${start.origin}/sitemap.xml`])].slice(0, 5);
      const seenMaps = new Set<string>();
      while (sitemapUrls.length && seenMaps.size < 10) {
        const sm = sitemapUrls.shift()!;
        if (seenMaps.has(sm)) continue;
        seenMaps.add(sm);
        try {
          const smUrl = new URL(sm);
          if (!hostAllowed(smUrl, start, opts.includeSubdomains)) continue;
          const res = await safeFetch(sm, { maxBytes: 5 * 1024 * 1024, timeoutMs: PAGE_TIMEOUT_MS, accept: 'application/xml,text/xml,*/*;q=0.5', userAgent: CRAWLER_USER_AGENT });
          if (res.status >= 400) continue;
          const parsed = parseSitemap(res.body.toString('utf8'));
          sitemapUrls.push(...parsed.sitemaps);
          for (const loc of parsed.urls) {
            const c = canonicalizeUrl(loc);
            if (c) enqueueUrl(c, 1);
          }
        } catch (err) {
          logger.debug({ err: (err as Error).message, sm }, 'sitemap fetch failed');
        }
      }
    }

    progress.phase = 'crawling';
    progress.discovered = queued.size;
    await saveProgress();

    let budget = await storageBudget(source);
    const seenCanonical = new Set<string>();
    const seenHashes = new Map<string, string>();
    let model = source.embeddingModel ?? 'local-hash-1536';
    let fetchedCount = 0;

    const upsertPage = async (canonicalUrl: string, values: Partial<typeof knowledgePages.$inferInsert>) => {
      await db
        .insert(knowledgePages)
        .values({ sourceId, tenantId: source.tenantId, url: values.url ?? canonicalUrl, canonicalUrl, ...values })
        .onConflictDoUpdate({ target: [knowledgePages.sourceId, knowledgePages.canonicalUrl], set: { ...values, updatedAt: new Date() } });
      const [row] = await db.select().from(knowledgePages).where(and(eq(knowledgePages.sourceId, sourceId), eq(knowledgePages.canonicalUrl, canonicalUrl)));
      return row!;
    };

    const processOne = async (item: { url: string; depth: number }) => {
      let res: Awaited<ReturnType<typeof safeFetch>>;
      try {
        res = await safeFetch(item.url, { maxBytes: PAGE_MAX_BYTES, timeoutMs: PAGE_TIMEOUT_MS, maxRedirects: 5, accept: 'text/html,application/xhtml+xml,text/plain;q=0.8', userAgent: CRAWLER_USER_AGENT });
      } catch (err) {
        progress.failed++;
        await upsertPage(item.url, { url: item.url, depth: item.depth, status: 'failed', error: (err as Error).message.slice(0, 300), lastFetchedAt: new Date() });
        return;
      }
      const finalCanon = canonicalizeUrl(res.url) ?? item.url;
      const finalUrl = new URL(finalCanon);
      if (finalCanon !== item.url && !hostAllowed(finalUrl, start, opts.includeSubdomains)) {
        progress.skipped++;
        await upsertPage(item.url, { url: item.url, depth: item.depth, status: 'skipped', httpStatus: res.status, error: 'Redirected off the site', lastFetchedAt: new Date() });
        return;
      }
      if (res.status >= 400) {
        const gone = res.status === 404 || res.status === 410;
        const prev = existing.get(item.url);
        if (gone && prev?.chunkCount) await db.delete(knowledgeChunks).where(eq(knowledgeChunks.pageId, prev.id));
        if (gone && prev) progress.removed++;
        else progress.failed++;
        await upsertPage(item.url, { url: item.url, depth: item.depth, status: gone && prev ? 'removed' : 'failed', httpStatus: res.status, chunkCount: 0, error: `HTTP ${res.status}`, lastFetchedAt: new Date() });
        return;
      }
      const ctype = res.contentType.split(';')[0]!.trim().toLowerCase();
      if (ctype && !HTML_TYPES.includes(ctype)) {
        progress.skipped++;
        await upsertPage(item.url, { url: item.url, depth: item.depth, status: 'skipped', httpStatus: res.status, error: `Unsupported content type ${ctype}`, lastFetchedAt: new Date() });
        return;
      }
      const raw = res.body.toString('utf8');
      const page = ctype === 'text/plain' ? { title: '', text: raw, links: [], canonical: null, noindex: false, nofollow: true } : extractPage(raw, finalCanon);
      if (!page.nofollow) for (const link of page.links) enqueueUrl(link, item.depth + 1);
      progress.discovered = queued.size;
      // Dedupe by canonical URL (rel=canonical, same site) and by content hash.
      const canonical = finalCanon;
      if (page.canonical && page.canonical !== finalCanon && hostAllowed(new URL(page.canonical), start, opts.includeSubdomains)) {
        // An alias of another page: index the canonical URL instead (once).
        enqueueUrl(page.canonical, item.depth);
        progress.skipped++;
        await upsertPage(item.url, { url: item.url, depth: item.depth, status: 'skipped', httpStatus: res.status, chunkCount: 0, error: `Canonical URL is ${page.canonical}`, lastFetchedAt: new Date() });
        return;
      }
      if (seenCanonical.has(canonical)) {
        progress.skipped++;
        if (canonical !== item.url) await upsertPage(item.url, { url: item.url, depth: item.depth, status: 'skipped', httpStatus: res.status, error: `Duplicate of ${canonical}`, lastFetchedAt: new Date() });
        return;
      }
      seenCanonical.add(canonical);
      if (page.noindex) {
        progress.skipped++;
        await upsertPage(canonical, { url: finalCanon, depth: item.depth, status: 'skipped', httpStatus: res.status, title: page.title, error: 'Page asks not to be indexed (noindex)', lastFetchedAt: new Date() });
        return;
      }
      const text = normalizeText(`${page.title ? page.title + '\n\n' : ''}${page.text}`);
      if (text.length < 40) {
        progress.skipped++;
        await upsertPage(canonical, { url: finalCanon, depth: item.depth, status: 'skipped', httpStatus: res.status, title: page.title, error: 'No readable text', lastFetchedAt: new Date() });
        return;
      }
      const hash = hashText(text);
      const dupOf = seenHashes.get(hash);
      if (dupOf) {
        progress.skipped++;
        await upsertPage(canonical, { url: finalCanon, depth: item.depth, status: 'skipped', httpStatus: res.status, title: page.title, contentHash: hash, chunkCount: 0, error: `Same content as ${dupOf}`, lastFetchedAt: new Date() });
        return;
      }
      seenHashes.set(hash, canonical);
      const prev = existing.get(canonical);
      if (prev && prev.contentHash === hash && ['indexed', 'unchanged'].includes(prev.status) && prev.chunkCount > 0 && !forceReembed) {
        progress.unchanged++;
        await upsertPage(canonical, { url: finalCanon, depth: item.depth, status: 'unchanged', httpStatus: res.status, title: page.title, error: null, lastFetchedAt: new Date() });
        return;
      }
      const size = Buffer.byteLength(text);
      if (size > budget + (prev?.sizeBytes ?? 0)) {
        progress.skipped++;
        await upsertPage(canonical, { url: finalCanon, depth: item.depth, status: 'skipped', httpStatus: res.status, title: page.title, error: 'Knowledge storage limit reached', lastFetchedAt: new Date() });
        return;
      }
      const chunks = chunkText(text);
      const vectors: number[][] = [];
      for (let i = 0; i < chunks.length; i += 64) {
        const r = await embed(source.tenantId, chunks.slice(i, i + 64));
        vectors.push(...r.vectors);
        model = r.model;
      }
      const row = await upsertPage(canonical, { url: finalCanon, depth: item.depth, status: 'pending', httpStatus: res.status, title: page.title, lastFetchedAt: new Date() });
      await db.transaction(async (tx) => {
        await tx.delete(knowledgeChunks).where(eq(knowledgeChunks.pageId, row.id));
        if (chunks.length) {
          await tx.insert(knowledgeChunks).values(
            chunks.map((content, j) => ({
              sourceId,
              tenantId: source.tenantId,
              pageId: row.id,
              chunkIndex: j,
              content,
              tokenCount: Math.ceil(content.length / 4),
              embedding: vectors[j]!,
              metadata: { sourceName: source.name, sourceType: 'website', url: finalCanon, title: page.title },
            })),
          );
        }
        await tx
          .update(knowledgePages)
          .set({ status: 'indexed', contentHash: hash, chunkCount: chunks.length, sizeBytes: size, error: null, lastChangedAt: new Date(), updatedAt: new Date() })
          .where(eq(knowledgePages.id, row.id));
      });
      budget -= size - (prev?.sizeBytes ?? 0);
      progress.indexed++;
    };

    let active = 0;
    const worker = async () => {
      while (fetchedCount < maxPages) {
        if (!queue.length) {
          if (!active) break;
          await sleep(25); // another fetcher may still discover links
          continue;
        }
        const item = queue.shift()!;
        fetchedCount++;
        active++;
        progress.fetched = fetchedCount;
        try {
          await processOne(item);
        } catch (err) {
          progress.failed++;
          logger.warn({ err: (err as Error).message, url: item.url }, 'crawl page failed');
          await upsertPage(item.url, { url: item.url, depth: item.depth, status: 'failed', error: (err as Error).message.slice(0, 300), lastFetchedAt: new Date() }).catch(() => undefined);
        } finally {
          active--;
        }
        await saveProgress();
        if (queue.length && fetchedCount < maxPages) await sleep(delayMs);
      }
    };
    // Polite: a small fixed number of parallel fetchers, each pausing between requests.
    await Promise.all(Array.from({ length: Math.max(1, crawlTuning.concurrency) }, () => sleep(0).then(worker)));
    progress.capped = queue.length > 0;

    // A complete (uncapped) crawl that no longer reaches a page removes it.
    if (!progress.capped) {
      const touched = new Set<string>([...seenCanonical, ...queued]);
      const stale = [...existing.values()].filter((p) => !touched.has(p.canonicalUrl) && p.status !== 'removed');
      if (stale.length) {
        const ids = stale.map((p) => p.id);
        await db.delete(knowledgeChunks).where(inArray(knowledgeChunks.pageId, ids));
        await db.update(knowledgePages).set({ status: 'removed', chunkCount: 0, error: 'No longer linked from the site', updatedAt: new Date() }).where(inArray(knowledgePages.id, ids));
        progress.removed += stale.length;
      }
    }

    // Pages that are now skipped (duplicate, noindex, alias…) must not keep chunks from an earlier crawl.
    // Failed pages keep their last good content so a transient error does not empty the knowledge base.
    const skippedIds = (await db.select({ id: knowledgePages.id }).from(knowledgePages).where(and(eq(knowledgePages.sourceId, sourceId), eq(knowledgePages.status, 'skipped')))).map((r) => r.id);
    if (skippedIds.length) {
      await db.delete(knowledgeChunks).where(inArray(knowledgeChunks.pageId, skippedIds));
      await db.update(knowledgePages).set({ chunkCount: 0 }).where(inArray(knowledgePages.id, skippedIds));
    }

    const [agg] = await db
      .select({ chunks: sql<number>`coalesce(sum(${knowledgePages.chunkCount}), 0)::int`, bytes: sql<number>`coalesce(sum(${knowledgePages.sizeBytes}) filter (where ${knowledgePages.status} in ('indexed','unchanged')), 0)::int` })
      .from(knowledgePages)
      .where(and(eq(knowledgePages.sourceId, sourceId), inArray(knowledgePages.status, ['indexed', 'unchanged'])));
    progress.phase = 'done';
    progress.finishedAt = new Date().toISOString();
    const [chunkAgg] = await db.select({ n: sql<number>`count(*)::int` }).from(knowledgeChunks).where(eq(knowledgeChunks.sourceId, sourceId));
    const chunkCount = chunkAgg?.n ?? agg?.chunks ?? 0;
    const refreshHours = opts.refreshIntervalHours;
    if (!chunkCount) {
      progress.phase = 'failed';
      await saveProgress({ status: 'failed', chunkCount: 0, error: progress.fetched ? 'No pages with readable text were found (check robots.txt, include/exclude patterns and the start URL)' : 'No pages could be fetched' });
      return progress;
    }
    await saveProgress({
      status: 'ready',
      chunkCount,
      sizeBytes: agg?.bytes ?? 0,
      embeddingModel: model,
      lastIndexedAt: new Date(),
      error: progress.failed ? `${progress.failed} page(s) failed — see the page list` : null,
      nextRefreshAt: refreshHours > 0 ? new Date(Date.now() + refreshHours * 3_600_000) : null,
    });
    await emitEvent(source.tenantId, 'knowledge_source.ready', { sourceId, name: source.name, chunks: chunkCount, pages: progress.indexed + progress.unchanged });
    logger.info({ sourceId, ...progress }, 'website crawl finished');
    return progress;
  } catch (err) {
    progress.phase = 'failed';
    progress.finishedAt = new Date().toISOString();
    await saveProgress({ status: 'failed', error: (err as Error).message.slice(0, 500), nextRefreshAt: opts.refreshIntervalHours > 0 ? new Date(Date.now() + opts.refreshIntervalHours * 3_600_000) : null });
    logger.warn({ sourceId, err: (err as Error).message }, 'website crawl failed');
    return progress;
  }
}

registerJob('knowledge.crawl', 'knowledge', async (d: { sourceId: string }) => {
  await crawlWebsite(d.sourceId);
});

/** Scheduled refresh: re-crawl website sources whose refresh interval elapsed. */
export async function enqueueDueRecrawls(now = new Date()) {
  const due = await db
    .select({ id: knowledgeSources.id, tenantId: knowledgeSources.tenantId })
    .from(knowledgeSources)
    .where(and(eq(knowledgeSources.type, 'website'), lte(knowledgeSources.nextRefreshAt, now), ne(knowledgeSources.status, 'processing')));
  for (const s of due) {
    await db.update(knowledgeSources).set({ nextRefreshAt: null }).where(eq(knowledgeSources.id, s.id));
    await enqueue('knowledge.crawl', { sourceId: s.id }, { tenantId: s.tenantId, dedupeKey: `crawl:${s.id}:${now.getTime()}`, maxAttempts: 1 });
  }
  return due.length;
}

onInterval('knowledge.website_refresh', 10 * 60_000, async () => {
  await enqueueDueRecrawls();
});
