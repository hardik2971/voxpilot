import { beforeAll, describe, expect, it } from 'vitest';
import request from 'supertest';
import express, { type Express } from 'express';
import { BASE_MESSAGE_KEYS, BASE_MESSAGES_EN, PLUGIN_CATALOG } from '@voxpilot/shared';
import { runMigrations } from '../src/db/migrate';
import { ensureBaseData, SUPER_ADMIN } from '../src/db/seed/base';
import { createApp } from '../src/app';
import { errorHandler } from '../src/middleware/http';
import { requirePlugin } from '../src/services/plugins';
import { assertNoBannedWords, findBannedWords, maskBannedWords } from '../src/services/moderation';
import { seedPlatformDemo } from '../src/db/seed/feature-platform';
import { injectHead } from '../src/modules/seo';
import { getSettings } from '../src/services/settings';

let app: Express;
let admin: string;
let owner: string;
const PW = 'Str0ngPassw0rd!';
const auth = (t: string) => ({ authorization: `Bearer ${t}` });

const PNG_1x1 = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==', 'base64');

beforeAll(async () => {
  await runMigrations();
  await ensureBaseData();
  app = createApp();
  const login = await request(app).post('/api/v1/auth/login').send({ email: SUPER_ADMIN.email, password: SUPER_ADMIN.password });
  expect(login.status).toBe(200);
  admin = login.body.accessToken;
  const reg = await request(app).post('/api/v1/auth/register').send({ name: 'Plain Owner', email: 'platform-owner@example.com', password: PW, companyName: 'Platform Test Co', acceptTerms: true, country: 'US', timezone: 'UTC' });
  expect(reg.status).toBe(201);
  owner = reg.body.accessToken;
});

describe('demo seed', () => {
  it('is idempotent and seeds languages, translations and plugins', async () => {
    await seedPlatformDemo();
    await seedPlatformDemo();
    const r = await request(app).get('/api/v1/admin/i18n').set(auth(admin));
    expect(r.status).toBe(200);
    const codes = r.body.languages.map((l: any) => l.code);
    expect(codes).toEqual(expect.arrayContaining(['en', 'es', 'fr', 'hi', 'ar']));
    for (const code of ['es', 'fr', 'hi']) expect(r.body.languages.find((l: any) => l.code === code).completion).toBe(1);
    const ar = r.body.languages.find((l: any) => l.code === 'ar');
    expect(ar).toMatchObject({ enabled: false, rtl: true });
    const p = await request(app).get('/api/v1/admin/plugins').set(auth(admin));
    expect(p.body.items).toHaveLength(Object.keys(PLUGIN_CATALOG).length);
  });
});

describe('plugins', () => {
  it('toggling a plugin blocks guarded routes and updates /public/config', async () => {
    const guarded = express();
    guarded.get('/guarded', requirePlugin('forms'), (_req, res) => res.json({ ok: true }));
    guarded.use(errorHandler);
    expect((await request(guarded).get('/guarded')).status).toBe(200);

    const off = await request(app).patch('/api/v1/admin/plugins/forms').set(auth(admin)).send({ enabled: false });
    expect(off.status).toBe(200);
    expect(off.body.enabled).toBe(false);
    const blocked = await request(guarded).get('/guarded');
    expect(blocked.status).toBe(403);
    expect(blocked.body.error.code).toBe('plugin_disabled');
    const cfg = await request(app).get('/api/v1/public/config');
    expect(cfg.body.plugins).not.toContain('forms');
    expect(cfg.body.plugins).toContain('whatsapp');

    const on = await request(app).patch('/api/v1/admin/plugins/forms').set(auth(admin)).send({ enabled: true, config: { maxFieldsPerForm: 30 } });
    expect(on.body.config).toEqual({ maxFieldsPerForm: 30 });
    expect((await request(guarded).get('/guarded')).status).toBe(200);
    expect((await request(app).get('/api/v1/public/config')).body.plugins).toContain('forms');
  });

  it('rejects unknown plugins and oversized config', async () => {
    expect((await request(app).patch('/api/v1/admin/plugins/not_a_plugin').set(auth(admin)).send({ enabled: false })).status).toBe(404);
    expect((await request(app).patch('/api/v1/admin/plugins/forms').set(auth(admin)).send({ config: { big: 'x'.repeat(20_000) } })).status).toBe(400);
  });
});

describe('banned words moderation', () => {
  it('blocks whole words / phrases case-insensitively, escaping regex characters', async () => {
    const r = await request(app)
      .patch('/api/v1/admin/settings/moderation')
      .set(auth(admin))
      .send({ mode: 'block', bannedWords: ['C++', 'free money', 'a.b', '$$$', 'ass'] });
    expect(r.status).toBe(200);
    expect(r.body.bannedWords).toEqual(['$$$', 'a.b', 'ass', 'c++', 'free money']);

    expect(await findBannedWords(['I write c++ daily'])).toEqual(['c++']);
    expect(await findBannedWords(['Get FREE   Money now'])).toEqual(['free money']);
    expect(await findBannedWords(['a class act', 'axb', 'Price: $$$!'])).toEqual(['$$$']);
    expect(await findBannedWords(['nothing to see', null, undefined])).toEqual([]);

    const err = await assertNoBannedWords(['Hello', 'Win free money with a.b']).catch((e) => e);
    expect(err.status).toBe(422);
    expect(err.details.bannedWords).toEqual(expect.arrayContaining(['free money', 'a.b']));
    await expect(assertNoBannedWords(['perfectly fine'])).resolves.toBeUndefined();
  });

  it('mask mode never blocks and masks with ***', async () => {
    await request(app).patch('/api/v1/admin/settings/moderation').set(auth(admin)).send({ mode: 'mask' });
    await expect(assertNoBannedWords(['free money'])).resolves.toBeUndefined();
    expect(await maskBannedWords('Free money for C++ fans, classy!')).toBe('*** for *** fans, classy!');
  });

  it('admin test endpoint previews unsaved word lists', async () => {
    const r = await request(app).post('/api/v1/admin/moderation/test').set(auth(admin)).send({ text: 'Call (555) now', bannedWords: ['(555)'] });
    expect(r.status).toBe(200);
    expect(r.body.matches).toEqual(['(555)']);
    expect(r.body.masked).toBe('Call *** now');
  });
});

describe('SEO', () => {
  it('serves robots.txt and sitemap.xml from settings', async () => {
    const save = await request(app)
      .patch('/api/v1/admin/settings/seo')
      .set(auth(admin))
      .send({ allowIndexing: true, canonicalUrl: 'https://voice.example.com/', robotsExtra: 'Disallow: /private\nnot a directive\nCrawl-delay: 5', sitemapExtraPaths: ['/blog', '/app/secret'] });
    expect(save.status).toBe(200);
    const robots = await request(app).get('/robots.txt');
    expect(robots.status).toBe(200);
    expect(robots.headers['content-type']).toContain('text/plain');
    for (const p of ['/app', '/admin', '/api', '/checkout']) expect(robots.text).toContain(`Disallow: ${p}\n`);
    expect(robots.text).toContain('Disallow: /private');
    expect(robots.text).toContain('Crawl-delay: 5');
    expect(robots.text).not.toContain('not a directive');
    expect(robots.text).toContain('Sitemap: https://voice.example.com/sitemap.xml');

    const sm = await request(app).get('/sitemap.xml');
    expect(sm.status).toBe(200);
    expect(sm.headers['content-type']).toContain('xml');
    for (const p of ['/', '/pricing', '/contact', '/terms', '/privacy', '/acceptable-use', '/blog']) expect(sm.text).toContain(`<loc>https://voice.example.com${p}</loc>`);
    expect(sm.text).not.toContain('/app/secret');
    expect(sm.text).toMatch(/<lastmod>\d{4}-\d{2}-\d{2}<\/lastmod>/);
  });

  it('disallows everything when indexing is off', async () => {
    await request(app).patch('/api/v1/admin/settings/seo').set(auth(admin)).send({ allowIndexing: false });
    const robots = await request(app).get('/robots.txt');
    expect(robots.text).toMatch(/User-agent: \*\nDisallow: \/\n/);
    expect(robots.text).not.toContain('Sitemap:');
    const sm = await request(app).get('/sitemap.xml');
    expect(sm.text).not.toContain('<url>');
    await request(app).patch('/api/v1/admin/settings/seo').set(auth(admin)).send({ allowIndexing: true });
  });

  it('rejects unsafe URLs and injects escaped meta into the SPA shell', async () => {
    expect((await request(app).patch('/api/v1/admin/settings/seo').set(auth(admin)).send({ ogImageUrl: 'javascript:alert(1)' })).status).toBe(400);
    expect((await request(app).patch('/api/v1/admin/settings/branding').set(auth(admin)).send({ primaryColor: 'red' })).status).toBe(400);
    await request(app).patch('/api/v1/admin/settings/seo').set(auth(admin)).send({ siteTitle: 'Acme <Voice> & "Co"' });
    const html = injectHead('<html><head><title>Old</title><meta name="description" content="old" /><link rel="icon" href="/favicon.svg" /></head><body></body></html>', await getSettings(true));
    expect(html).toContain('<title>Acme &lt;Voice&gt; &amp; &quot;Co&quot;</title>');
    expect(html).not.toContain('content="old"');
    expect(html).toContain('property="og:title"');
    expect(html).toContain('name="theme-color"');
  });
});

describe('i18n', () => {
  it('merges DB overrides over base English and falls back per key', async () => {
    const put = await request(app).patch('/api/v1/admin/translations/es').set(auth(admin)).send({ entries: { 'nav.dashboard': 'Tablero', 'nav.calls': null } });
    expect(put.status).toBe(200);
    const r = await request(app).get('/api/v1/public/i18n/es');
    expect(r.status).toBe(200);
    expect(r.body.locale).toBe('es');
    expect(r.body.messages['nav.dashboard']).toBe('Tablero');
    // Removed override → English fallback for that key.
    expect(r.body.messages['nav.calls']).toBe(BASE_MESSAGES_EN['nav.calls']);
    expect(Object.keys(r.body.messages)).toHaveLength(BASE_MESSAGE_KEYS.length);
    const etag = r.headers.etag;
    expect(etag).toBeTruthy();
    expect((await request(app).get('/api/v1/public/i18n/es').set('if-none-match', etag)).status).toBe(304);
  });

  it('falls back to English for unknown or disabled locales and validates codes', async () => {
    const unknown = await request(app).get('/api/v1/public/i18n/zz');
    expect(unknown.body).toMatchObject({ locale: 'en', fallback: true });
    expect(unknown.body.messages['nav.dashboard']).toBe('Dashboard');
    const ar = await request(app).get('/api/v1/public/i18n/ar');
    expect(ar.body.locale).toBe('en');
    expect((await request(app).get('/api/v1/public/i18n/..%2F..')).status).toBe(400);
  });

  it('imports/exports and guards language settings', async () => {
    const imp = await request(app).post('/api/v1/admin/translations/fr/import').set(auth(admin)).send({ messages: { 'nav.team': 'Équipe !' } });
    expect(imp.status).toBe(200);
    const exp = await request(app).get('/api/v1/admin/translations/fr/export').set(auth(admin));
    expect(exp.body.messages['nav.team']).toBe('Équipe !');
    const s = (await request(app).get('/api/v1/admin/i18n').set(auth(admin))).body.settings;
    const noEnglish = s.languages.map((l: any) => (l.code === 'en' ? { ...l, enabled: false } : l));
    expect((await request(app).patch('/api/v1/admin/settings/i18n').set(auth(admin)).send({ languages: noEnglish })).status).toBe(400);
    expect((await request(app).patch('/api/v1/admin/settings/i18n').set(auth(admin)).send({ defaultLocale: 'ar' })).status).toBe(400);
    const rtl = s.languages.map((l: any) => (l.code === 'ar' ? { ...l, enabled: true } : l));
    expect((await request(app).patch('/api/v1/admin/settings/i18n').set(auth(admin)).send({ languages: rtl })).status).toBe(200);
    const ar = await request(app).get('/api/v1/public/i18n/ar');
    expect(ar.body).toMatchObject({ locale: 'ar', rtl: true });
    expect((await request(app).patch('/api/v1/admin/translations/xx').set(auth(admin)).send({ entries: {} })).status).toBe(404);
  });
});

describe('branding uploads', () => {
  it('rejects bad types, oversize files and unsafe SVGs', async () => {
    const txt = await request(app).post('/api/v1/admin/branding/logo').set(auth(admin)).attach('file', Buffer.from('hello world'), { filename: 'logo.png', contentType: 'image/png' });
    expect(txt.status).toBe(415);
    const big = Buffer.concat([PNG_1x1, Buffer.alloc(1024 * 1024 + 10)]);
    const tooBig = await request(app).post('/api/v1/admin/branding/logo').set(auth(admin)).attach('file', big, { filename: 'big.png', contentType: 'image/png' });
    expect(tooBig.status).toBe(413);
    const evil = await request(app).post('/api/v1/admin/branding/logo').set(auth(admin)).attach('file', Buffer.from('<svg xmlns="http://www.w3.org/2000/svg"><script>alert(1)</script></svg>'), { filename: 'x.svg', contentType: 'image/svg+xml' });
    expect(evil.status).toBe(400);
    const handler = await request(app).post('/api/v1/admin/branding/favicon').set(auth(admin)).attach('file', Buffer.from('<svg xmlns="http://www.w3.org/2000/svg" onload="alert(1)"></svg>'), { filename: 'x.svg', contentType: 'image/svg+xml' });
    expect(handler.status).toBe(400);
    expect((await request(app).post('/api/v1/admin/branding/logo').set(auth(admin))).status).toBe(400);
  });

  it('stores valid images and serves them publicly with cache-busted URLs', async () => {
    const ok = await request(app).post('/api/v1/admin/branding/logo').set(auth(admin)).attach('file', PNG_1x1, { filename: 'logo.png', contentType: 'image/png' });
    expect(ok.status).toBe(201);
    expect(ok.body.url).toMatch(/^\/api\/v1\/public\/branding\/logo-[a-f0-9]{16}\.png$/);
    expect(ok.body.branding.logoUrl).toBe(ok.body.url);
    const img = await request(app).get(ok.body.url);
    expect(img.status).toBe(200);
    expect(img.headers['content-type']).toBe('image/png');
    expect(img.headers['cache-control']).toContain('immutable');

    const svg = await request(app).post('/api/v1/admin/branding/favicon').set(auth(admin)).attach('file', Buffer.from('<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 8 8"><circle cx="4" cy="4" r="4" fill="#123456"/></svg>'), { filename: 'f.svg', contentType: 'image/svg+xml' });
    expect(svg.status).toBe(201);
    const served = await request(app).get(svg.body.url);
    expect(served.headers['content-type']).toContain('image/svg+xml');
    expect(served.headers['content-security-policy']).toContain('sandbox');
    const cfg = await request(app).get('/api/v1/public/config');
    expect(cfg.body.branding.faviconUrl).toBe(svg.body.url);
    expect((await request(app).get('/api/v1/public/branding/..%2Fsecret.png')).status).toBe(404);
  });
});

describe('monitoring & announcements', () => {
  it('returns live calls and queue stats', async () => {
    const live = await request(app).get('/api/v1/admin/live-calls').set(auth(admin));
    expect(live.status).toBe(200);
    expect(live.body).toHaveProperty('global.limit');
    expect(Array.isArray(live.body.items)).toBe(true);
    const stats = await request(app).get('/api/v1/admin/queue/stats').set(auth(admin));
    expect(stats.status).toBe(200);
    expect(stats.body).toHaveProperty('thresholds.stalledLockMinutes');
    expect(Array.isArray(stats.body.stuckJobs)).toBe(true);
  });

  it('targeted announcements reach only matching workspaces via the notification bell', async () => {
    const plans = (await request(app).get('/api/v1/admin/plans').set(auth(admin))).body.items;
    const unused = plans.find((p: any) => p.tenantCount === 0) ?? plans[plans.length - 1];
    const targeted = await request(app).post('/api/v1/admin/announcements').set(auth(admin)).send({ title: 'Plan-only notice', body: 'Only for one plan', planIds: [unused.id], tenantStatuses: ['suspended'] });
    expect(targeted.status).toBe(201);
    const all = await request(app).post('/api/v1/admin/announcements').set(auth(admin)).send({ title: 'Everyone notice', body: 'Hello everyone', sendEmail: true });
    expect(all.status).toBe(201);
    expect(all.body.recipients).toBeGreaterThan(0);
    const bell = await request(app).get('/api/v1/notifications').set(auth(owner));
    const titles = bell.body.items.map((i: any) => i.title);
    expect(titles).toContain('Everyone notice');
    expect(titles).not.toContain('Plan-only notice');
  });
});

describe('access control', () => {
  it('non-admins get 403 on every new admin endpoint', async () => {
    const calls: [string, string][] = [
      ['get', '/api/v1/admin/plugins'],
      ['patch', '/api/v1/admin/plugins/forms'],
      ['post', '/api/v1/admin/moderation/test'],
      ['get', '/api/v1/admin/seo/preview'],
      ['post', '/api/v1/admin/branding/logo'],
      ['post', '/api/v1/admin/branding/favicon'],
      ['get', '/api/v1/admin/i18n'],
      ['get', '/api/v1/admin/translations/es'],
      ['patch', '/api/v1/admin/translations/es'],
      ['post', '/api/v1/admin/translations/es/import'],
      ['get', '/api/v1/admin/translations/es/export'],
      ['get', '/api/v1/admin/live-calls'],
      ['get', '/api/v1/admin/queue/stats'],
      ['patch', '/api/v1/admin/settings/seo'],
      ['patch', '/api/v1/admin/settings/branding'],
      ['patch', '/api/v1/admin/settings/moderation'],
      ['patch', '/api/v1/admin/settings/i18n'],
    ];
    for (const [method, path] of calls) {
      const r = await (request(app) as any)[method](path).set(auth(owner)).send({});
      expect(r.status, `${method.toUpperCase()} ${path}`).toBe(403);
      expect((await (request(app) as any)[method](path).send({})).status, `anonymous ${path}`).toBe(401);
    }
  });
});
