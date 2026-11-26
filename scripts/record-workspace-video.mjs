/**
 * Records a caption-narrated walkthrough of a VoxPilot customer workspace, as its owner sees it.
 *
 *   node scripts/record-workspace-video.mjs [--out VoxPilot-documentations/videos] [--base http://localhost:5173]
 *
 * Needs the dev server running with demo data (demo@voxpilot.test). Read-only: dialogs are opened and closed, nothing is saved.
 * Output: <out>/voxpilot-workspace-owner-walkthrough.webm (1440×900, VP8).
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
const NAME = 'voxpilot-workspace-owner-walkthrough.webm';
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

let lastCap = null;
async function caption(kicker, title, text, progress) {
  lastCap = [kicker, title, text, progress];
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
  if (!(await click(link, 1600))) await go(url);
  await page.waitForLoadState('networkidle').catch(() => {});
  await sleep(900);
}
async function tab(name, wait = 1500) {
  return click(page.getByRole('tab', { name }), wait);
}
async function go(url) {
  await page.goto(BASE + url);
  await page.waitForLoadState('networkidle').catch(() => {});
  if (lastCap) await caption(...lastCap);
}
async function openFirst(prefix, wait = 2200) {
  // First link to a detail page (skips "/new" and other sub-routes).
  const links = page.locator(`main a[href^="${prefix}/"]`);
  const n = await links.count();
  for (let i = 0; i < n; i++) {
    const href = (await links.nth(i).getAttribute('href')) || '';
    if (/^\/app\/[a-z-]+\/[0-9a-zA-Z-]{8,}$/.test(href) && (await links.nth(i).isVisible())) {
      await click(links.nth(i), wait);
      await page.waitForLoadState('networkidle').catch(() => {});
      return true;
    }
  }
  return click(page.locator('main table tbody tr').first(), wait);
}
async function tour(px = 600, ms = 2200) {
  await smoothScroll(px, ms);
  await sleep(700);
  await scrollTop();
}

// ------------------------------------------------------------------ scenes
const SCENES = [];
const scene = (kicker, title, text, run) => SCENES.push({ kicker, title, text, run });

scene('Overview', 'Workspace dashboard', 'Your daily cockpit: calls and connect rate, minutes used, qualified leads, upcoming appointments, credit balance, active campaigns and recent activity — all in one place.', async () => {
  await nav('Dashboard', '/app');
  await sleep(1400);
  await tour(700, 2600);
});

scene('Build', 'AI agents', 'Every voice agent in the workspace — outbound callers, inbound receptionists and flow agents — with status, direction, phone number, version and performance. Create, duplicate, export or import agents.', async () => {
  await nav('AI Agents', '/app/agents');
  await sleep(1400);
  await hover(page.getByRole('button', { name: /New agent/ }));
  await sleep(800);
  await openFirst('/app/agents');
});

scene('Build', 'Agent editor', 'Configure an agent end to end: greeting and prompt, voice and language, knowledge, tools and lead qualification, booking rules, call settings (background audio, voicemail, transfer), executions and published versions.', async () => {
  if (!/\/app\/agents\/.+/.test(page.url())) {
    await go('/app/agents');
    await sleep(1200);
    await openFirst('/app/agents');
  }
  await sleep(800);
  for (const t of ['Voice', 'Knowledge', 'Tools & Qualification', 'Call settings', 'Versions', 'Overview']) {
    if (await tab(t, 1500)) await smoothScroll(250, 900);
    await scrollTop();
  }
  if (await click(page.getByRole('button', { name: /Test call/ }), 1600)) await closeDialog();
});

scene('Build', 'Flow Builder', 'Design conversations visually: drag nodes for messages, questions, conditions, appointments, webhooks, delays, audio, email and WhatsApp — then switch a flow Active or Inactive. Start from templates and review execution logs.', async () => {
  await nav('Flow Builder', '/app/flows');
  await sleep(1400);
  await tab('Templates', 1500);
  await tab('Execution Logs', 1500);
  await tab(/My Flows/, 1400);
  if (await click(page.locator('main').getByRole('button', { name: /^Edit$/ }), 3000)) {
    await page.waitForLoadState('networkidle').catch(() => {});
    await hover(page.locator('.react-flow__node').nth(1));
    await sleep(900);
    await hover(page.locator('.react-flow__node').nth(3));
    await sleep(900);
  }
});

scene('Build', 'Voice library', 'Browse and preview hundreds of voices by language, gender and accent, pick favourites for your agents, and clone your own voice from a short recording.', async () => {
  await nav('Voice Library', '/app/voices');
  await sleep(1500);
  await tour(500, 1800);
  if (await click(page.getByRole('button', { name: /Clone a voice/ }), 1500)) await closeDialog();
});

scene('Build', 'Knowledge base', 'Teach agents your business: upload PDFs and documents, add a single page or crawl a whole website, or write text. Content is chunked and embedded so agents answer from your facts.', async () => {
  await nav('Knowledge Base', '/app/knowledge');
  await sleep(1300);
  if (await click(page.getByRole('button', { name: /^Add source$/ }), 1400)) {
    for (const t of ['Single page', 'Whole website', 'Write text', 'Upload file']) await tab(t, 1000);
    await closeDialog();
  }
});

scene('Build', 'Forms', 'Structured questions your agents ask on calls. Answers are validated, stored on the contact, routed by rules and synced to webhooks or Google Sheets.', async () => {
  await nav('Forms', '/app/forms');
  await sleep(1500);
  await tour(400, 1500);
});

scene('Build', 'Website widget', 'Put a talking agent on your website: brand the widget, copy the embed code, try it live in the browser and read visitor conversations.', async () => {
  await nav('Website Widget', '/app/widgets');
  await sleep(1300);
  for (const t of ['Embed', 'Try it live', 'Conversations', 'Setup']) await tab(t, 1300);
});

scene('Engage', 'Campaigns', 'Outbound calling campaigns with schedule, calling hours, retries and concurrency. Track progress, connect rate and leads per campaign; pause or resume any time.', async () => {
  await nav('Campaigns', '/app/campaigns');
  await sleep(1400);
  await click(page.locator('main div[role="link"]').filter({ hasText: /Running|Completed|Paused/ }).first(), 2200);
});

scene('Engage', 'Campaign detail', 'Watch a campaign live, then dig into analytics, every recipient and their outcome, the activity log and settings — with credit checks before each dial.', async () => {
  if (!/\/app\/campaigns\/.+/.test(page.url())) {
    await go('/app/campaigns');
    await sleep(1200);
    await click(page.locator('main div[role="link"]').filter({ hasText: /Running|Completed|Paused/ }).first(), 2200);
  }
  for (const t of ['Analytics', 'Recipients', 'Activity', 'Settings', 'Live monitor']) await tab(t, 1400);
});

scene('Engage', 'New campaign wizard', 'Four guided steps: choose the agent, pick the audience (by tags, lead stage, hand-picked or all contacts), set schedule and limits, then review. Nothing is dialled until you launch.', async () => {
  await go('/app/campaigns/new');
  await sleep(1500);
  await tour(500, 1800);
});

scene('Engage', 'Contacts', 'Your audience: search, filter and tag contacts, import CSV files with field mapping, and manage the do-not-call list that every campaign respects.', async () => {
  await nav('Contacts', '/app/contacts');
  await sleep(1300);
  await tab('Do-not-call list', 1400);
  await tab('Contacts', 1200);
  await openFirst('/app/contacts');
});

scene('Engage', 'Contact profile', 'A 360° view of one person: details and consent, every call with outcome and transcript, lead stage, appointments, tasks, form answers and WhatsApp messages.', async () => {
  await sleep(600);
  await tour(600, 2200);
});

scene('Engage', 'Leads & CRM', 'A drag-and-drop pipeline of qualified leads with scores, plus the appointments your agents booked (conflict-checked, reschedulable) and follow-up tasks for your team.', async () => {
  await nav('Leads & CRM', '/app/leads');
  await sleep(1500);
  await tab('Appointments', 1600);
  await tab('Tasks', 1400);
  await tab('Pipeline', 1200);
});

scene('Engage', 'Calls', 'Every call with outcome, duration, sentiment and score. Filter by recordings, transcripts or live calls; open a call for the recording, full transcript, AI summary, extracted data and costs.', async () => {
  await nav('Calls', '/app/calls');
  await sleep(1300);
  for (const t of ['With recordings', 'Transcribed', 'All calls']) await tab(t, 1100);
  if (await openFirst('/app/calls')) await tour(700, 2600);
});

scene('Engage', 'WhatsApp', 'A shared inbox for WhatsApp conversations, approved message templates and automatic follow-ups after calls.', async () => {
  await nav('WhatsApp', '/app/messaging');
  await sleep(1400);
  await tab('Templates', 1400);
  await tab('Settings', 1400);
  await tab('Inbox', 1000);
});

scene('Insights', 'Analytics', 'Trends for calls, connect rate, minutes, conversions and costs, with breakdowns by campaign and agent, keyword tracking and downloadable PDF reports.', async () => {
  await nav('Analytics', '/app/analytics');
  await sleep(1500);
  await tour(900, 3200);
});

scene('Workspace', 'Phone numbers', 'Buy and manage numbers, route each one to an agent, bring your own carrier with SIP trunks, and choose voice engines (standard pipeline or realtime speech-to-speech).', async () => {
  await nav('Phone Numbers', '/app/numbers');
  await sleep(1300);
  if (await click(page.getByRole('button', { name: /^Buy number$/ }), 1500)) await closeDialog();
  await tab('SIP trunks', 1400);
  await tab('Voice engines', 1400);
});

scene('Workspace', 'Business verification', 'Submit company details and documents for KYC so numbers can be used in regulated countries; track the review status set by the platform.', async () => {
  await nav('Business Verification', '/app/verification');
  await sleep(1500);
  await tour(500, 1800);
});

scene('Workspace', 'Integrations', 'Connect Google Calendar and Sheets, send signed webhooks, create API keys, automate with workflows and read the built-in REST API docs.', async () => {
  await nav('Integrations', '/app/integrations');
  await sleep(1200);
  for (const t of ['Google Workspace', 'Webhooks', 'API keys', 'Workflows', 'API docs']) await tab(t, 1300);
});

scene('Workspace', 'Billing & credits', 'Your plan, credit balance and usage, invoices and transactions. Buy credit packs or change plan with Stripe, PayPal or Razorpay; set low-balance alerts.', async () => {
  await nav('Billing & Credits', '/app/billing');
  await sleep(1500);
  await tour(800, 3000);
});

scene('Workspace', 'Team', 'Invite teammates, assign Owner, Admin, Manager, Agent or Viewer roles — or custom roles — and fine-tune permissions per member.', async () => {
  await nav('Team', '/app/team');
  await sleep(1300);
  if (await click(page.getByRole('button', { name: /^Invite/ }), 1500)) await closeDialog();
});

scene('Workspace', 'Settings', 'Workspace profile, compliance (allowed countries, calling hours, AI disclosure), recording retention, your own cloud storage, profile and two-factor security, custom roles and the workspace audit log.', async () => {
  await nav('Settings', '/app/settings');
  await sleep(1200);
  for (const t of ['Compliance', 'Recording & retention', 'Storage', 'Profile & security', 'Roles & permissions', 'Audit log']) await tab(t, 1250);
});

// ------------------------------------------------------------------ run
const browser = await chromium.launch({ executablePath: CHROME, headless: true });
const ctx = await browser.newContext({ viewport: { width: W, height: H }, recordVideo: { dir: tmp, size: { width: W, height: H } } });
await ctx.addInitScript(OVERLAY);
page = await ctx.newPage();

const modules = SCENES.map((s) => `<li>${s.title}</li>`).join('');
await go('/login');
await sleep(600);
await card(`<div class="logo">✦</div><h1>VoxPilot — Workspace Owner Tour</h1><p>Everything a customer workspace can do: build AI voice agents, run campaigns, capture leads and grow — module by module.</p><ul>${modules}</ul>`, 7000);

await caption('Sign in', 'Workspace owner login', 'A customer signs in to their own workspace (two-factor authentication supported). New customers sign up, verify their email and get trial credits to start calling.', 0);
await moveTo(720, 380);
await click(page.locator('#email'), 300);
await page.keyboard.type('demo@voxpilot.test', { delay: 45 });
await click(page.locator('#password'), 300);
await page.keyboard.type('Demo@1234', { delay: 55 });
await sleep(500);
await click(page.locator('form button[type="submit"]'), 2500);
if (!page.url().includes('/app')) await go('/app');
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
  const minMs = 4500 + s.text.length * 28;
  if (Date.now() - t0 < minMs) await sleep(minMs - (Date.now() - t0));
  console.log(`✓ ${i + 1}/${SCENES.length} ${s.title} (${Math.round((Date.now() - t0) / 1000)}s) ${page.url().replace(BASE, '')}`);
}
await hideCaption();
await card(
  `<div class="logo">✦</div><h1>Build · Engage · Grow</h1><p>AI voice agents, campaigns, CRM and analytics — everything a team needs to turn calls into customers.</p><ul><li>${SCENES.length} modules covered</li><li>Role-based team access</li><li>API &amp; integrations ready</li></ul>`,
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
