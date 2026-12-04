import fs from 'node:fs';
import path from 'node:path';
import type { Express, Request, Response } from 'express';
import { config } from '../config';
import { logger } from '../lib/logger';
import { getSettings, onSettingsChanged, settingUpdatedAt, type PlatformSettings } from '../services/settings';

/** Public marketing routes included in the sitemap. */
export const PUBLIC_ROUTES = ['/', '/pricing', '/contact', '/terms', '/privacy', '/acceptable-use'];
/** Private areas that crawlers must never index. */
const PRIVATE_PREFIXES = ['/app', '/admin', '/api', '/checkout'];
const startedAt = new Date();

const escapeXml = (s: string) => s.replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&apos;' })[c]!);
const escapeAttr = (s: string | null | undefined) => String(s ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[c]!);

/** Absolute site origin for canonical links, robots and the sitemap. */
export function siteBaseUrl(s: PlatformSettings): string {
  const raw = s.seo.canonicalUrl || config.APP_URL;
  return raw.replace(/\/+$/, '');
}

function absolute(base: string, p: string) {
  if (/^https?:\/\//i.test(p)) return p;
  return `${base}${p.startsWith('/') ? '' : '/'}${p}`;
}

export function renderRobots(s: PlatformSettings): string {
  const base = siteBaseUrl(s);
  const lines = ['User-agent: *'];
  if (!s.seo.allowIndexing) {
    lines.push('Disallow: /');
  } else {
    for (const p of PRIVATE_PREFIXES) lines.push(`Disallow: ${p}`);
    lines.push('Allow: /');
  }
  // Extra rules entered by the Super Admin: one directive per line, no control characters.
  const extra = s.seo.robotsExtra
    .split(/\r?\n/)
    .map((l) => l.replace(/[\u0000-\u001f\u007f]/g, '').trim())
    .filter((l) => l && /^(#|[A-Za-z-]+\s*:)/.test(l))
    .slice(0, 100);
  if (extra.length) lines.push('', ...extra);
  if (s.seo.allowIndexing) lines.push('', `Sitemap: ${base}/sitemap.xml`);
  return lines.join('\n') + '\n';
}

export function renderSitemap(s: PlatformSettings, lastmod: Date): string {
  const base = siteBaseUrl(s);
  // Indexing switched off: publish an empty sitemap so nothing is advertised to crawlers.
  if (!s.seo.allowIndexing) return '<?xml version="1.0" encoding="UTF-8"?>\n<urlset xmlns="http://www.sitemaps.org/schemas/sitemap/0.9">\n</urlset>\n';
  const paths = [...new Set([...PUBLIC_ROUTES, ...s.seo.sitemapExtraPaths.filter((p) => p.startsWith('/') && !PRIVATE_PREFIXES.some((x) => p === x || p.startsWith(x + '/')))])];
  const day = lastmod.toISOString().slice(0, 10);
  const urls = paths.map((p) => `  <url>\n    <loc>${escapeXml(absolute(base, p))}</loc>\n    <lastmod>${day}</lastmod>\n    <changefreq>${p === '/' ? 'weekly' : 'monthly'}</changefreq>\n    <priority>${p === '/' ? '1.0' : p === '/pricing' ? '0.8' : '0.5'}</priority>\n  </url>`);
  return `<?xml version="1.0" encoding="UTF-8"?>\n<urlset xmlns="http://www.sitemaps.org/schemas/sitemap/0.9">\n${urls.join('\n')}\n</urlset>\n`;
}

/** SEO + branding <head> tags injected into the SPA shell. All values are attribute-escaped. */
export function renderHeadTags(s: PlatformSettings): string {
  const base = siteBaseUrl(s);
  const b = s.branding;
  const seo = s.seo;
  const title = seo.siteTitle || b.appName;
  const og = seo.ogImageUrl ? absolute(base, seo.ogImageUrl) : '';
  const favicon = b.faviconUrl;
  const tags = [
    `<title>${escapeAttr(title)}</title>`,
    `<meta name="description" content="${escapeAttr(seo.metaDescription)}" />`,
    seo.keywords ? `<meta name="keywords" content="${escapeAttr(seo.keywords)}" />` : '',
    `<meta name="application-name" content="${escapeAttr(b.appName)}" />`,
    `<meta name="theme-color" content="${escapeAttr(b.primaryColor)}" />`,
    `<link rel="canonical" href="${escapeAttr(base + '/')}" />`,
    `<meta property="og:type" content="website" />`,
    `<meta property="og:site_name" content="${escapeAttr(b.appName)}" />`,
    `<meta property="og:title" content="${escapeAttr(title)}" />`,
    `<meta property="og:description" content="${escapeAttr(seo.metaDescription)}" />`,
    `<meta property="og:url" content="${escapeAttr(base + '/')}" />`,
    og ? `<meta property="og:image" content="${escapeAttr(og)}" />` : '',
    `<meta name="twitter:card" content="${og ? 'summary_large_image' : 'summary'}" />`,
    `<meta name="twitter:title" content="${escapeAttr(title)}" />`,
    `<meta name="twitter:description" content="${escapeAttr(seo.metaDescription)}" />`,
    og ? `<meta name="twitter:image" content="${escapeAttr(og)}" />` : '',
    seo.allowIndexing ? '' : `<meta name="robots" content="noindex, nofollow" />`,
    favicon
      ? `<link rel="icon" href="${escapeAttr(favicon)}" />\n    <link rel="apple-touch-icon" href="${escapeAttr(favicon)}" />`
      : `<link rel="icon" type="image/svg+xml" href="/favicon.svg" />\n    <link rel="icon" type="image/png" sizes="32x32" href="/favicon-32.png" />\n    <link rel="apple-touch-icon" href="/apple-touch-icon.png" />`,
  ].filter(Boolean);
  return tags.map((t) => `    ${t}`).join('\n');
}

/** Strips the static SEO/branding tags from the built index.html and injects the configured ones. */
export function injectHead(template: string, s: PlatformSettings): string {
  const stripped = template
    .replace(/<title>[\s\S]*?<\/title>\s*/i, '')
    .replace(/<meta\s+(name|property)="(description|keywords|application-name|theme-color|robots|og:[^"]*|twitter:[^"]*)"[^>]*>\s*/gi, '')
    .replace(/<link\s+rel="(icon|apple-touch-icon|canonical|shortcut icon)"[^>]*>\s*/gi, '');
  return stripped.replace(/<\/head>/i, `${renderHeadTags(s)}\n  </head>`);
}

// ---------------------------------------------------------------- SPA shell cache
const HTML_TTL_MS = 30_000;
let htmlCache: { at: number; html: string } | null = null;
onSettingsChanged((key) => {
  if (key === 'seo' || key === 'branding') htmlCache = null;
});

export function invalidateSeoCache() {
  htmlCache = null;
}

/** Express handler that serves the SPA index.html with SEO/branding meta injected (cached briefly). */
export function spaIndexHandler(webDist: string) {
  const file = path.join(webDist, 'index.html');
  return async (_req: Request, res: Response) => {
    try {
      if (!htmlCache || Date.now() - htmlCache.at > HTML_TTL_MS) {
        const [template, s] = await Promise.all([fs.promises.readFile(file, 'utf8'), getSettings()]);
        htmlCache = { at: Date.now(), html: injectHead(template, s) };
      }
      const s = await getSettings();
      if (!s.seo.allowIndexing) res.setHeader('x-robots-tag', 'noindex, nofollow');
      res.setHeader('cache-control', 'no-cache');
      res.type('html').send(htmlCache.html);
    } catch (err) {
      logger.error({ err, file }, 'failed to render SPA shell; serving static index.html');
      // Send the raw template ourselves: res.sendFile refuses absolute paths that contain a hidden folder
      // (e.g. ~/.voxpilot/...), and its 404 would surface as a generic 500.
      try {
        const raw = await fs.promises.readFile(file, 'utf8');
        res.setHeader('cache-control', 'no-cache');
        res.type('html').send(raw);
      } catch (readErr) {
        logger.error({ err: readErr, file }, 'SPA index.html is missing or unreadable — run `npm run build` on the server');
        res.status(503).type('text/plain').send('VoxPilot web app is not built on this server (apps/web/dist/index.html missing).');
      }
    }
  };
}

/** GET /robots.txt and /sitemap.xml (served at the site root, before CORS). */
export function mountSeo(app: Express) {
  app.get('/robots.txt', async (_req, res, next) => {
    try {
      const s = await getSettings();
      res.type('text/plain; charset=utf-8').setHeader('cache-control', 'public, max-age=300');
      res.send(renderRobots(s));
    } catch (e) {
      next(e);
    }
  });
  app.get('/sitemap.xml', async (_req, res, next) => {
    try {
      const s = await getSettings();
      const updated = await settingUpdatedAt('seo');
      const lastmod = updated && updated > startedAt ? updated : startedAt;
      res.type('application/xml; charset=utf-8').setHeader('cache-control', 'public, max-age=300');
      res.send(renderSitemap(s, lastmod));
    } catch (e) {
      next(e);
    }
  });
}
