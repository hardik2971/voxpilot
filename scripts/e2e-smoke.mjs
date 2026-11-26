#!/usr/bin/env node
/**
 * Browser smoke test + screenshot generator (playwright-core + a local Chrome/Edge).
 *   node scripts/e2e-smoke.mjs [--base http://localhost:5173] [--out ./e2e-output] [--mobile]
 * Logs in through the real login form as the demo owner and the Super Admin, visits every
 * route, fails on page errors / console errors / 5xx API responses, and saves screenshots.
 */
import fs from 'node:fs';
import path from 'node:path';
import { chromium } from 'playwright-core';

const arg = (name, def) => {
  const i = process.argv.indexOf(`--${name}`);
  return i > -1 ? process.argv[i + 1] : def;
};
const BASE = arg('base', 'http://localhost:5173');
const OUT = path.resolve(arg('out', './e2e-output'));
const MOBILE = process.argv.includes('--mobile');
fs.mkdirSync(OUT, { recursive: true });

const CHROME = [process.env.CHROME_PATH, 'C:/Program Files/Google/Chrome/Application/chrome.exe', 'C:/Program Files (x86)/Microsoft/Edge/Application/msedge.exe', '/usr/bin/google-chrome', '/usr/bin/chromium', '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome'].find((p) => p && fs.existsSync(p));
if (!CHROME) {
  console.error('No Chrome/Edge found. Set CHROME_PATH.');
  process.exit(1);
}

const results = [];
const api = async (token, p) => (await fetch(`${BASE}/api/v1${p}`, { headers: { authorization: `Bearer ${token}` } })).json();
const apiLogin = async (email, password) => (await (await fetch(`${BASE}/api/v1/auth/login`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ email, password }) })).json()).accessToken;

async function session(browser, email, password) {
  const ctx = await browser.newContext({ viewport: MOBILE ? { width: 390, height: 844 } : { width: 1440, height: 900 }, deviceScaleFactor: MOBILE ? 2 : 1, reducedMotion: 'reduce' });
  const page = await ctx.newPage();
  const issues = [];
  page.on('pageerror', (e) => issues.push(`pageerror: ${e.message}`));
  page.on('console', (m) => {
    if (m.type() === 'error' && !/401|Failed to load resource: the server responded with a status of 40[134]/.test(m.text())) issues.push(`console: ${m.text().slice(0, 200)}`);
  });
  page.on('response', (r) => {
    if (r.url().includes('/api/') && r.status() >= 500) issues.push(`HTTP ${r.status()} ${r.request().method()} ${r.url().replace(BASE, '')}`);
  });
  if (email) {
    await page.goto(`${BASE}/login`, { waitUntil: 'networkidle' });
    await page.fill('#email', email);
    await page.fill('#password', password);
    await Promise.all([page.waitForURL(/\/(app|admin)/, { timeout: 15000 }), page.click('button[type=submit]')]);
  }
  return { ctx, page, issues };
}

async function visit(s, name, url, opts = {}) {
  s.issues.length = 0;
  const started = Date.now();
  try {
    await s.page.goto(`${BASE}${url}`, { waitUntil: 'networkidle', timeout: 30000 });
    await s.page.waitForTimeout(opts.wait ?? 900);
    if (opts.click) {
      await s.page.click(opts.click).catch(() => undefined);
      await s.page.waitForTimeout(700);
    }
    const text = (await s.page.textContent('body')) ?? '';
    if (/Couldn’t load this page|Something went wrong/.test(text)) s.issues.push('error state rendered');
    if (/Coming soon/.test(text) && !url.startsWith('/app/settings')) s.issues.push('placeholder rendered');
    if (s.page.url().includes('/login') && !url.startsWith('/login')) s.issues.push('redirected to login (session lost)');
    const overflow = await s.page.evaluate(() => document.documentElement.scrollWidth - window.innerWidth);
    if (overflow > 1) s.issues.push(`horizontal overflow: page is ${overflow}px wider than the viewport`);
    await s.page.screenshot({ path: path.join(OUT, `${name}${MOBILE ? '-mobile' : ''}.png`), fullPage: !!opts.full });
  } catch (e) {
    s.issues.push(`navigation: ${e.message.split('\n')[0]}`);
  }
  results.push({ name, url, ms: Date.now() - started, issues: [...s.issues] });
  process.stdout.write(`${s.issues.length ? '✗' : '✓'} ${name.padEnd(28)} ${url}${s.issues.length ? `\n    ${s.issues.join('\n    ')}` : ''}\n`);
}

const browser = await chromium.launch({ executablePath: CHROME, headless: true });
try {
  // Public site
  const pub = await session(browser);
  await visit(pub, 'public-landing', '/', { full: true, wait: 1500 });
  await visit(pub, 'public-pricing', '/pricing', { full: true });
  await visit(pub, 'public-login', '/login');
  await visit(pub, 'public-register', '/register');
  await visit(pub, 'public-terms', '/terms');
  await visit(pub, 'public-contact', '/contact');
  await visit(pub, 'public-404', '/does-not-exist');
  await pub.ctx.close();

  // Tenant owner
  const ownerToken = await apiLogin('demo@voxpilot.test', 'Demo@1234');
  const agents = await api(ownerToken, '/agents');
  const contacts = await api(ownerToken, '/contacts?pageSize=1');
  const campaigns = await api(ownerToken, '/campaigns?status=running');
  const calls = await api(ownerToken, '/calls?pageSize=1&hasTranscript=true');
  const own = await session(browser, 'demo@voxpilot.test', 'Demo@1234');
  const ava = agents.items.find((a) => a.name.startsWith('Ava')) ?? agents.items[0];
  const flowAgent = agents.items.find((a) => a.agentType === 'flow');
  const incomingAgent = agents.items.find((a) => a.agentType === 'incoming');
  const widgetCalls = await api(ownerToken, '/calls?pageSize=1&channel=widget');
  const routes = [
    ['app-dashboard', '/app', { full: true, wait: 1800 }],
    ['app-agents', '/app/agents'],
    ['app-agent-editor', `/app/agents/${ava.id}`],
    ['app-agent-voice', `/app/agents/${ava.id}`, { click: 'text=Voice' }],
    ['app-voices', '/app/voices'],
    ['app-knowledge', '/app/knowledge'],
    ['app-contacts', '/app/contacts'],
    ['app-contact-detail', `/app/contacts/${contacts.items[0].id}`],
    ['app-contact-import', '/app/contacts/import'],
    ['app-campaigns', '/app/campaigns'],
    ['app-campaign-new', '/app/campaigns/new'],
    ['app-campaign-live', `/app/campaigns/${campaigns.items[0]?.id}`, { wait: 3500 }],
    ['app-campaign-analytics', `/app/campaigns/${campaigns.items[0]?.id}`, { click: 'role=tab[name=/Analytics/]' }],
    ['app-calls', '/app/calls'],
    ['app-call-detail', `/app/calls/${calls.items[0].id}`, { full: true }],
    ['app-leads', '/app/leads'],
    ['app-appointments', '/app/leads?tab=appointments'],
    ['app-analytics', '/app/analytics', { full: true, wait: 1500 }],
    ['app-numbers', '/app/numbers'],
    ['app-integrations', '/app/integrations'],
    ['app-webhooks', '/app/integrations?tab=webhooks'],
    ['app-workflows', '/app/integrations?tab=workflows'],
    ['app-api-docs', '/app/integrations?tab=api-docs'],
    ['app-billing', '/app/billing', { full: true }],
    ['app-team', '/app/team'],
    ['app-settings', '/app/settings'],
    ['app-compliance', '/app/settings?tab=compliance'],
    ...(flowAgent ? [['app-flow-builder', `/app/agents/${flowAgent.id}`, { wait: 1800, click: 'role=tab[name=/Flow/]' }], ['app-flow-executions', `/app/agents/${flowAgent.id}`, { click: 'role=tab[name=/Execution/]' }]] : []),
    ...(incomingAgent ? [['app-incoming-agent', `/app/agents/${incomingAgent.id}`]] : []),
    ['app-flows', '/app/flows', { wait: 1200 }],
    ['app-flows-templates', '/app/flows?tab=templates'],
    ['app-flows-executions', '/app/flows?tab=executions', { wait: 1200 }],
    ...(flowAgent ? [['app-flow-editor', `/app/flows/${(agents.items.find((a) => a.agentType === 'flow' && a.name.startsWith('DEMO')) ?? flowAgent).id}`, { wait: 1800 }]] : []),
    ['app-forms', '/app/forms'],
    ['app-widgets', '/app/widgets'],
    ...(widgetCalls.items?.[0] ? [['app-widget-call', `/app/calls/${widgetCalls.items[0].id}`, { full: true }]] : []),
    ['app-messaging', '/app/messaging'],
    ['app-verification', '/app/verification'],
    ['app-google', '/app/integrations?tab=google'],
    ['app-agent-call-settings', `/app/agents/${ava.id}`, { click: 'role=tab[name=/Call settings/]', full: true }],
    ['app-settings-storage', '/app/settings?tab=storage'],
    ['app-settings-roles', '/app/settings?tab=roles', { full: true }],
  ];
  for (const [name, url, opts] of routes) await visit(own, name, url, opts);
  await own.ctx.close();

  // Super Admin
  const adminToken = await apiLogin('superadmin@voxpilot.test', 'SuperAdmin@123');
  const tenants = await api(adminToken, '/admin/tenants?pageSize=1');
  const adm = await session(browser, 'superadmin@voxpilot.test', 'SuperAdmin@123');
  for (const [name, url, opts] of [
    ['admin-overview', '/admin', { full: true, wait: 1500 }],
    ['admin-tenants', '/admin/tenants'],
    ['admin-tenant-detail', `/admin/tenants/${tenants.items[0].id}`],
    ['admin-users', '/admin/users'],
    ['admin-plans', '/admin/plans'],
    ['admin-packages', '/admin/packages'],
    ['admin-providers', '/admin/providers'],
    ['admin-numbers', '/admin/numbers'],
    ['admin-queue', '/admin/queue'],
    ['admin-webhooks', '/admin/webhooks'],
    ['admin-usage', '/admin/usage'],
    ['admin-announcements', '/admin/announcements'],
    ['admin-audit', '/admin/audit'],
    ['admin-settings', '/admin/settings'],
    ['admin-kyc', '/admin/kyc'],
    ['admin-plugins', '/admin/plugins'],
    ['admin-translations', '/admin/translations'],
    ['admin-sip-trunks', '/admin/sip-trunks'],
    ['admin-storage', '/admin/settings', { click: 'role=tab[name=/Storage/]' }],
  ])
    await visit(adm, name, url, opts);
  await adm.ctx.close();
} finally {
  await browser.close();
}

// Non-SPA endpoints: Swagger playground, widget script, robots/sitemap (served by the API).
for (const [name, url, type] of [['api-docs', '/api/docs/', 'text/html'], ['widget-js', '/widget.js', 'javascript'], ['openapi', '/api/v1/openapi.json', 'json'], ['robots', '/robots.txt', 'text/plain'], ['sitemap', '/sitemap.xml', 'xml']]) {
  const issues = [];
  try {
    const r = await fetch(`${BASE}${url}`);
    if (!r.ok) issues.push(`HTTP ${r.status}`);
    else if (!(r.headers.get('content-type') ?? '').includes(type)) issues.push(`unexpected content-type ${r.headers.get('content-type')}`);
  } catch (e) {
    issues.push(e.message);
  }
  results.push({ name, url, ms: 0, issues });
  process.stdout.write(`${issues.length ? '✗' : '✓'} ${name.padEnd(28)} ${url}${issues.length ? `\n    ${issues.join('\n    ')}` : ''}\n`);
}

const failed = results.filter((r) => r.issues.length);
fs.writeFileSync(path.join(OUT, 'report.json'), JSON.stringify({ base: BASE, mobile: MOBILE, total: results.length, failed: failed.length, results }, null, 2));
console.log(`\n${results.length - failed.length}/${results.length} pages clean. Screenshots: ${OUT}`);
process.exit(failed.length ? 1 : 0);
