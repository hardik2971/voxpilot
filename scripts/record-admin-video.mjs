/**
 * Records a narrated-by-captions walkthrough of the VoxPilot Super Admin (platform owner) console.
 *
 *   node scripts/record-admin-video.mjs [--out VoxPilot-documentations/videos] [--base http://localhost:5173]
 *
 * Needs the dev server running with demo data. Read-only: dialogs are opened and closed, nothing is saved.
 * Output: <out>/voxpilot-platform-owner-walkthrough.webm (1440×900, VP8).
 */
import fs from 'node:fs';
import path from 'node:path';
import { chromium } from 'playwright-core';

const arg = (k, d) => {
  const i = process.argv.indexOf(k);
  return i > -1 ? process.argv[i + 1] : d;
};
const BASE = arg('--base', 'http://localhost:5173');
const OUT = path.resolve(arg('--out', 'VoxPilot-documentations/videos'));
const NAME = 'voxpilot-platform-owner-walkthrough.webm';
const W = 1440;
const H = 900;
const CHROME = process.env.CHROME_PATH || ['C:/Program Files/Google/Chrome/Application/chrome.exe', 'C:/Program Files (x86)/Microsoft/Edge/Application/msedge.exe'].find((p) => fs.existsSync(p));

fs.mkdirSync(OUT, { recursive: true });
const tmp = fs.mkdtempSync(path.join(OUT, '.rec-'));

// ------------------------------------------------------------------ overlay (cursor, captions, title cards)
const OVERLAY = () => {
  const install = () => {
    if (document.getElementById('__vp_cursor')) return;
    const st = document.createElement('style');
    st.textContent = `
      #__vp_cursor{position:fixed;z-index:2147483647;left:0;top:0;width:22px;height:22px;margin:-3px 0 0 -3px;pointer-events:none;transition:transform .05s linear}
      #__vp_cursor svg{filter:drop-shadow(0 2px 3px rgba(0,0,0,.35))}
      #__vp_click{position:fixed;z-index:2147483646;width:34px;height:34px;margin:-17px 0 0 -17px;border-radius:50%;border:3px solid #8B5CF6;pointer-events:none;opacity:0}
      #__vp_click.on{animation:__vpclick .45s ease-out}
      @keyframes __vpclick{from{opacity:.9;transform:scale(.4)}to{opacity:0;transform:scale(1.4)}}
      #__vp_cap{position:fixed;z-index:2147483645;left:50%;bottom:26px;transform:translateX(-50%) translateY(20px);width:min(980px,90vw);pointer-events:none;opacity:0;transition:opacity .35s,transform .35s;
        background:rgba(11,16,32,.92);color:#fff;border-radius:16px;padding:16px 22px 18px;box-shadow:0 18px 50px rgba(11,16,32,.35);font-family:Inter,Segoe UI,Arial,sans-serif;border:1px solid rgba(167,139,250,.35)}
      #__vp_cap.on{opacity:1;transform:translateX(-50%) translateY(0)}
      #__vp_cap .k{font-size:12px;letter-spacing:.12em;text-transform:uppercase;color:#C4B5FD;font-weight:700}
      #__vp_cap .t{font-size:22px;font-weight:700;margin:4px 0 6px}
      #__vp_cap .d{font-size:15.5px;line-height:1.5;color:#E2E8F0}
      #__vp_cap .bar{position:absolute;left:0;bottom:0;height:3px;border-radius:0 0 16px 16px;background:linear-gradient(90deg,#6D28D9,#A855F7)}
      #__vp_card{position:fixed;inset:0;z-index:2147483644;display:none;align-items:center;justify-content:center;flex-direction:column;text-align:center;
        background:radial-gradient(1200px 700px at 30% 20%,#7C3AED 0%,#4C1D95 45%,#0B1020 100%);color:#fff;font-family:Inter,Segoe UI,Arial,sans-serif}
      #__vp_card.on{display:flex;animation:__vpfade .6s ease-out}
      @keyframes __vpfade{from{opacity:0}to{opacity:1}}
      #__vp_card .logo{width:84px;height:84px;border-radius:24px;background:rgba(255,255,255,.14);display:flex;align-items:center;justify-content:center;font-size:44px;margin-bottom:26px;border:1px solid rgba(255,255,255,.25)}
      #__vp_card h1{font-size:54px;margin:0 0 12px;font-weight:800;letter-spacing:-.02em}
      #__vp_card p{font-size:21px;margin:0;color:#DDD6FE;max-width:900px;line-height:1.5}
      #__vp_card ul{list-style:none;padding:0;margin:28px 0 0;display:flex;flex-wrap:wrap;gap:10px;justify-content:center;max-width:1050px}
      #__vp_card li{background:rgba(255,255,255,.12);border:1px solid rgba(255,255,255,.2);border-radius:999px;padding:8px 16px;font-size:15px}`;
    document.documentElement.appendChild(st);
    const cur = document.createElement('div');
    cur.id = '__vp_cursor';
    cur.innerHTML = '<svg width="22" height="22" viewBox="0 0 24 24"><path d="M3 2l7.5 19 2.6-7.9L21 10.5z" fill="#111827" stroke="#fff" stroke-width="1.6" stroke-linejoin="round"/></svg>';
    const ring = document.createElement('div');
    ring.id = '__vp_click';
    const cap = document.createElement('div');
    cap.id = '__vp_cap';
    cap.innerHTML = '<div class="k"></div><div class="t"></div><div class="d"></div><div class="bar"></div>';
    const card = document.createElement('div');
    card.id = '__vp_card';
    document.documentElement.append(cur, ring, cap, card);
    const pos = window.__vpPos || { x: 720, y: 450 };
    cur.style.transform = `translate(${pos.x}px,${pos.y}px)`;
    addEventListener('mousemove', (e) => {
      window.__vpPos = { x: e.clientX, y: e.clientY };
      cur.style.transform = `translate(${e.clientX}px,${e.clientY}px)`;
    }, true);
    addEventListener('mousedown', (e) => {
      ring.style.left = e.clientX + 'px';
      ring.style.top = e.clientY + 'px';
      ring.classList.remove('on');
      void ring.offsetWidth;
      ring.classList.add('on');
    }, true);
  };
  if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', install);
  else install();
  // React re-renders never remove nodes appended to <html>, but re-check periodically just in case.
  setInterval(install, 1000);
};

// ------------------------------------------------------------------ helpers
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
let page;
let mouse = { x: 720, y: 450 };

async function caption(kicker, title, text, progress) {
  await page.evaluate(
    ([k, t, d, p]) => {
      const c = document.getElementById('__vp_cap');
      if (!c) return;
      c.querySelector('.k').textContent = k;
      c.querySelector('.t').textContent = t;
      c.querySelector('.d').textContent = d;
      c.querySelector('.bar').style.width = `${Math.round(p * 100)}%`;
      c.classList.add('on');
    },
    [kicker, title, text, progress],
  );
}
async function hideCaption() {
  await page.evaluate(() => document.getElementById('__vp_cap')?.classList.remove('on')).catch(() => {});
}
async function card(html, ms) {
  await page.evaluate((h) => {
    const c = document.getElementById('__vp_card');
    c.innerHTML = h;
    c.classList.add('on');
  }, html);
  await sleep(ms);
  await page.evaluate(() => document.getElementById('__vp_card')?.classList.remove('on'));
}
async function moveTo(x, y, steps = 28) {
  await page.mouse.move(x, y, { steps });
  mouse = { x, y };
}
async function hover(locator) {
  const el = locator.first();
  if (!(await el.isVisible().catch(() => false))) return false;
  await el.scrollIntoViewIfNeeded().catch(() => {});
  const b = await el.boundingBox();
  if (!b) return false;
  await moveTo(b.x + Math.min(b.width / 2, 120), b.y + b.height / 2);
  return true;
}
async function click(locator, wait = 1200) {
  try {
    if (!(await hover(locator))) return false;
    await sleep(250);
    await page.mouse.down();
    await page.mouse.up();
    await sleep(wait);
    return true;
  } catch {
    return false;
  }
}
async function closeDialog() {
  const cancel = page.getByRole('dialog').getByRole('button', { name: /^(Cancel|Close)$/ });
  if (await cancel.first().isVisible().catch(() => false)) await click(cancel, 700);
  else await page.keyboard.press('Escape');
  await sleep(500);
}
async function smoothScroll(px = 700, ms = 2200) {
  await page.evaluate(
    async ([dist, dur]) => {
      // Scroll the page content (the element that scrolls <main>), never the sidebar.
      const scrollable = (e) => e && e.scrollHeight > e.clientHeight + 40 && /(auto|scroll)/.test(getComputedStyle(e).overflowY);
      let el = document.querySelector('main');
      while (el && !scrollable(el)) el = el.parentElement;
      if (!el || el === document.body || el === document.documentElement) el = document.scrollingElement;
      const start = el.scrollTop;
      const t0 = performance.now();
      await new Promise((res) => {
        const step = (t) => {
          const k = Math.min(1, (t - t0) / dur);
          el.scrollTop = start + dist * (k < 0.5 ? 2 * k * k : 1 - Math.pow(-2 * k + 2, 2) / 2);
          k < 1 ? requestAnimationFrame(step) : res();
        };
        requestAnimationFrame(step);
      });
    },
    [px, ms],
  );
}
async function scrollTop() {
  await page.evaluate(() => {
    for (let el = document.querySelector('main'); el; el = el.parentElement) el.scrollTop = 0;
    document.scrollingElement.scrollTop = 0;
  });
}
async function nav(label, url) {
  // Prefer clicking the sidebar entry so viewers see where each module lives.
  const link = page.locator('aside').getByRole('link', { name: label, exact: false });
  if (!(await click(link, 1600))) await page.goto(BASE + url);
  await page.waitForLoadState('networkidle').catch(() => {});
  await sleep(900);
}
async function tab(name, wait = 1500) {
  return click(page.getByRole('tab', { name }), wait);
}

// ------------------------------------------------------------------ scenes
const SCENES = [];
const scene = (kicker, title, text, run) => SCENES.push({ kicker, title, text, run });

scene('Platform', 'Overview dashboard', 'The live health of the whole SaaS: active workspaces, calls and minutes today, revenue, credits sold, provider status and system alerts — at a glance.', async () => {
  await nav('Overview', '/admin');
  await sleep(1500);
  await smoothScroll(650, 2600);
  await sleep(1200);
  await scrollTop();
});

scene('Customers', 'Tenants (workspaces)', 'Every customer workspace with plan, status, verification badge, credit balance and usage. Search, filter by plan or status, and open any workspace.', async () => {
  await nav('Tenants', '/admin/tenants');
  await sleep(1200);
  await hover(page.locator('table tbody tr').nth(1));
  await sleep(800);
  await click(page.locator('table tbody tr a, table tbody tr').first(), 2000);
});

scene('Customers', 'Workspace detail', 'Members, custom roles, usage, credit ledger and calls for one customer. Change plan or status, adjust credits with a reason, or open an audited support session.', async () => {
  if (!page.url().includes('/admin/tenants/')) {
    await page.goto(BASE + '/admin/tenants');
    await sleep(1200);
    await click(page.locator('table tbody tr').first(), 2000);
  }
  await smoothScroll(500, 2000);
  await scrollTop();
  if (await click(page.getByRole('button', { name: 'Adjust credits' }), 1400)) await closeDialog();
  if (await click(page.getByRole('button', { name: 'Status & plan' }), 1400)) await closeDialog();
});

scene('Customers', 'Platform users', 'All users across workspaces: last sign-in, two-factor status, workspaces they belong to, and platform roles (Super Admin or Support). Suspend or manage access.', async () => {
  await nav('Users', '/admin/users');
  await sleep(1200);
  if (await click(page.getByRole('button', { name: 'Manage' }), 1400)) await closeDialog();
});

scene('Customers', 'KYC review', 'Business verification queue. Review submitted documents, approve, request changes or reject, create Twilio regulatory bundles, and choose which countries require verification.', async () => {
  await nav('KYC Review', '/admin/kyc');
  await sleep(1000);
  for (const t of ['In review', 'Changes requested', 'Verified', 'Submitted']) await tab(t, 1100);
  await click(page.locator('table tbody tr, [role="row"]').nth(1), 1800);
  await page.keyboard.press('Escape');
  await sleep(500);
});

scene('Commerce', 'Plans & pricing', 'Subscription plans with monthly/yearly prices, included credits and limits (agents, campaigns, contacts, concurrent calls, numbers, team seats, cloned voices) and feature flags.', async () => {
  await nav('Plans & Pricing', '/admin/plans');
  await sleep(1200);
  await smoothScroll(400, 1600);
  await scrollTop();
  if (await click(page.getByRole('button', { name: /^(New plan|Create plan)$/ }), 1600)) {
    await smoothScroll(300, 1200);
    await closeDialog();
  }
});

scene('Commerce', 'Credit packages', 'One-time credit packs customers can buy, with price, currency, bonus credits and visibility. 1 credit ≈ 1 call minute.', async () => {
  await nav('Credit Packages', '/admin/packages');
  await sleep(1200);
  if (await click(page.getByRole('button', { name: 'New package' }), 1500)) await closeDialog();
});

scene('Commerce', 'Usage & costs', 'Platform-wide minutes, TTS characters, LLM tokens and provider costs versus revenue, by tenant and by provider, for 7, 30 or 90 days — so margins stay visible.', async () => {
  await nav('Usage & Costs', '/admin/usage');
  await sleep(1200);
  await tab('7 days', 1200);
  await tab('90 days', 1200);
  await tab('30 days', 1000);
  await smoothScroll(600, 2200);
  await scrollTop();
});

scene('Operations', 'Providers & keys', 'Encrypted credentials for telephony (Twilio, Plivo), voice (ElevenLabs key pool), OpenAI, Google, WhatsApp and payments (Stripe, PayPal, Razorpay). Health checks, rotation and the webhook URLs to register.', async () => {
  await nav('Providers & Keys', '/admin/providers');
  await sleep(1200);
  await smoothScroll(700, 2600);
  await sleep(800);
  await scrollTop();
});

scene('Operations', 'Phone inventory', 'Every phone number on the platform: system numbers, numbers assigned to workspaces, available and released — with provider, country and capabilities.', async () => {
  await nav('Phone Inventory', '/admin/numbers');
  await sleep(1000);
  for (const t of ['Assigned', 'Available', 'All']) await tab(t, 1000);
  if (await click(page.getByRole('button', { name: 'Add system number' }), 1400)) await closeDialog();
});

scene('Operations', 'SIP trunks', 'Platform-wide SIP trunks (bring-your-own carrier) that every workspace can route calls through, with credentials stored encrypted.', async () => {
  await nav('SIP Trunks', '/admin/sip-trunks');
  await sleep(1600);
  if (await click(page.getByRole('button', { name: /^(Add|New) (SIP )?trunk/i }), 1400)) await closeDialog();
});

scene('Operations', 'Calls & queue monitor', 'Live calls across all tenants (engine, channel, duration, concurrency against plan), queue depth per queue, stuck jobs, and dead-letter jobs you can retry or discard.', async () => {
  await nav('Calls & Queue', '/admin/queue');
  await sleep(1400);
  await tab('Queue health', 1500);
  await tab('Jobs', 1500);
  await tab('Live monitor', 1200);
});

scene('Operations', 'Webhook monitor', 'Every outbound webhook delivery from every workspace: status, attempts, response codes and retries — filter failed or retrying deliveries to help customers debug integrations.', async () => {
  await nav('Webhook Monitor', '/admin/webhooks');
  await sleep(1000);
  for (const t of ['Failed', 'Retrying', 'Succeeded', 'All']) await tab(t, 1000);
});

scene('Governance', 'Announcements', 'Broadcast in-app announcements to all workspaces, owners only, specific plans or tenant statuses — optionally by email too.', async () => {
  await nav('Announcements', '/admin/announcements');
  await sleep(1200);
  if (await click(page.getByRole('button', { name: 'New announcement' }), 1600)) await closeDialog();
});

scene('Governance', 'Audit logs', 'Tamper-evident record of sensitive actions across the platform — logins, role and permission changes, credit adjustments, key rotations, support sessions — searchable and filterable.', async () => {
  await nav('Audit Logs', '/admin/audit');
  await sleep(1300);
  await smoothScroll(500, 2000);
  await scrollTop();
});

scene('Governance', 'Plugins', 'Switch whole feature modules on or off for the platform: flow builder, realtime voice, SIP, website widget, forms, Google, WhatsApp, KYC, REST API, PDF reports and voice cloning.', async () => {
  await nav('Plugins', '/admin/plugins');
  await sleep(1300);
  await hover(page.getByRole('switch').nth(2));
  await sleep(700);
  await smoothScroll(600, 2200);
  await scrollTop();
});

scene('Governance', 'Languages & translations', 'Enable interface languages (English, Spanish, French, Hindi; right-to-left supported), edit any translation key and import or export translation files.', async () => {
  await nav('Languages', '/admin/translations');
  await sleep(1500);
  await smoothScroll(400, 1600);
  await scrollTop();
});

scene('Governance', 'Platform settings', 'Global configuration: signup and trial rules, credit pricing, recording retention limits and default compliance settings.', async () => {
  await nav('Platform Settings', '/admin/settings');
  await sleep(1200);
  await smoothScroll(600, 2200);
  await scrollTop();
});

scene('Governance', 'Branding & SEO', 'White-label the product — name, colours, logo and favicon — and control titles, meta descriptions, Open Graph images, robots.txt and the sitemap.', async () => {
  await tab('Branding', 1800);
  await smoothScroll(400, 1600);
  await scrollTop();
  await tab('SEO', 1800);
  await smoothScroll(400, 1600);
  await scrollTop();
});

scene('Governance', 'Moderation, storage & support', 'Banned words (block or mask) for agent prompts and messages, cloud storage for recordings (S3, R2 and similar), active support sessions and the outgoing email log.', async () => {
  await tab('Moderation', 1700);
  await tab('Storage', 1700);
  await tab('Support sessions', 1500);
  await tab('Email outbox', 1500);
});

// ------------------------------------------------------------------ run
const browser = await chromium.launch({ executablePath: CHROME, headless: true });
const ctx = await browser.newContext({ viewport: { width: W, height: H }, recordVideo: { dir: tmp, size: { width: W, height: H } } });
await ctx.addInitScript(OVERLAY);
page = await ctx.newPage();

const modules = SCENES.map((s) => `<li>${s.title}</li>`).join('');
await page.goto(BASE + '/login');
await page.waitForLoadState('networkidle').catch(() => {});
await sleep(600);
await card(`<div class="logo">✦</div><h1>VoxPilot — Platform Owner Console</h1><p>A guided tour of every Super Admin module: customers, commerce, operations and governance.</p><ul>${modules}</ul>`, 6500);

await caption('Sign in', 'Super Admin login', 'The platform owner signs in with a Super Admin account (two-factor authentication is supported). Customers use the same login page and land in their own workspace.', 0);
await moveTo(720, 380);
await click(page.locator('#email'), 300);
await page.keyboard.type('superadmin@voxpilot.test', { delay: 45 });
await click(page.locator('#password'), 300);
await page.keyboard.type('SuperAdmin@123', { delay: 55 });
await sleep(500);
await click(page.locator('form button[type="submit"]'), 2500);
if (!page.url().includes('/admin')) await page.goto(BASE + '/admin');
await page.waitForLoadState('networkidle').catch(() => {});
await hideCaption();
await sleep(600);

for (let i = 0; i < SCENES.length; i++) {
  const s = SCENES[i];
  await caption(`${s.kicker} · ${i + 1} / ${SCENES.length}`, s.title, s.text, (i + 1) / SCENES.length);
  const t0 = Date.now();
  try {
    await s.run();
  } catch (e) {
    console.warn(`scene "${s.title}" had an issue: ${e.message.split('\n')[0]}`);
  }
  // Give every caption enough reading time.
  const minMs = 4500 + s.text.length * 28;
  if (Date.now() - t0 < minMs) await sleep(minMs - (Date.now() - t0));
  console.log(`✓ ${i + 1}/${SCENES.length} ${s.title} (${Math.round((Date.now() - t0) / 1000)}s)`);
}
await hideCaption();
await card(
  `<div class="logo">✦</div><h1>Everything the platform owner needs</h1><p>Customers · Commerce · Operations · Governance — in one secure, audited console.</p><ul><li>${SCENES.length} modules covered</li><li>Every action audit-logged</li><li>White-label ready</li></ul>`,
  5500,
);

const video = page.video();
await ctx.close();
await browser.close();
const src = await video.path();
const dest = path.join(OUT, NAME);
fs.copyFileSync(src, dest);
fs.rmSync(tmp, { recursive: true, force: true });
console.log(`\nVideo saved: ${dest} (${(fs.statSync(dest).size / 1e6).toFixed(1)} MB)`);
