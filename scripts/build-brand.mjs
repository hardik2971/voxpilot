#!/usr/bin/env node
/** Renders the SVG brand assets in /brand to PNG (favicons, app icons, social image). Requires Chrome/Edge. */
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { chromium } from 'playwright-core';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const brand = path.join(root, 'brand');
const pub = path.join(root, 'apps', 'web', 'public');
const CHROME = [process.env.CHROME_PATH, 'C:/Program Files/Google/Chrome/Application/chrome.exe', 'C:/Program Files (x86)/Microsoft/Edge/Application/msedge.exe', '/usr/bin/google-chrome', '/usr/bin/chromium', '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome'].find((p) => p && fs.existsSync(p));
if (!CHROME) throw new Error('Set CHROME_PATH to a Chrome/Edge executable');

const fontCss = (pkg) => {
  const dir = path.join(root, 'node_modules', '@fontsource-variable', pkg, 'files');
  const file = fs.readdirSync(dir).find((f) => f.includes('latin-wght-normal') && f.endsWith('.woff2'));
  return `data:font/woff2;base64,${fs.readFileSync(path.join(dir, file)).toString('base64')}`;
};
const fonts = `@font-face{font-family:'Plus Jakarta Sans';src:url(${fontCss('plus-jakarta-sans')}) format('woff2');font-weight:200 800}@font-face{font-family:'Inter';src:url(${fontCss('inter')}) format('woff2');font-weight:100 900}`;

const jobs = [
  ['logo-mark.svg', 512, 512, 'logo-mark-512.png', 'transparent'],
  ['logo-mark.svg', 180, 180, 'apple-touch-icon.png', 'transparent'],
  ['logo-mark.svg', 32, 32, 'favicon-32.png', 'transparent'],
  ['app-icon.svg', 512, 512, 'app-icon-512.png', 'transparent'],
  ['logo-horizontal-light.svg', 1320, 320, 'logo-horizontal-light.png', 'transparent'],
  ['logo-horizontal-dark.svg', 1320, 320, 'logo-horizontal-dark.png', '#0B1020'],
];

const browser = await chromium.launch({ executablePath: CHROME, headless: true });
const page = await browser.newPage();
for (const [src, w, h, out, bg] of jobs) {
  const svg = fs.readFileSync(path.join(brand, src), 'utf8');
  await page.setViewportSize({ width: w, height: h });
  await page.setContent(`<html><head><style>${fonts}html,body{margin:0;background:${bg}}svg{width:${w}px;height:${h}px;display:block}</style></head><body>${svg}</body></html>`);
  await page.evaluate(() => document.fonts.ready);
  await page.screenshot({ path: path.join(brand, out), omitBackground: bg === 'transparent' });
  console.log('✔', out);
}
// Social sharing card
await page.setViewportSize({ width: 1200, height: 630 });
const mark = fs.readFileSync(path.join(brand, 'logo-mark.svg'), 'utf8');
await page.setContent(`<html><head><style>${fonts}
body{margin:0;width:1200px;height:630px;font-family:Inter;color:#fff;background:radial-gradient(800px 420px at 90% -10%,rgba(168,85,247,.45),transparent 60%),radial-gradient(700px 400px at 0% 30%,rgba(109,40,217,.45),transparent 60%),linear-gradient(180deg,#0B1020,#140B33);display:flex;flex-direction:column;justify-content:center;padding:0 90px;box-sizing:border-box}
.row{display:flex;align-items:center;gap:22px}.row svg{width:96px;height:96px}
h1{font-family:'Plus Jakarta Sans';font-size:64px;line-height:1.05;margin:42px 0 18px;letter-spacing:-1.5px}
.g{background:linear-gradient(100deg,#C084FC,#A855F7 40%,#7C3AED);-webkit-background-clip:text;color:transparent}
p{font-size:26px;color:#C9CEDE;margin:0}.name{font-family:'Plus Jakarta Sans';font-weight:700;font-size:54px}.tag{letter-spacing:.24em;font-size:15px;color:#C4B5FD;font-weight:600}
</style></head><body><div class="row">${mark}<div><div class="name">VoxPilot</div><div class="tag">AI VOICE &amp; LEAD INTELLIGENCE</div></div></div>
<h1>AI Voice Calling Agents,<br/>Lead Generation &amp; <span class="g">CRM</span></h1><p>Automate Calls. Qualify Leads. Close More Deals.</p></body></html>`);
await page.evaluate(() => document.fonts.ready);
await page.screenshot({ path: path.join(brand, 'social-card.png') });
console.log('✔ social-card.png');
await browser.close();
for (const f of ['apple-touch-icon.png', 'favicon-32.png', 'social-card.png', 'logo-mark-512.png']) fs.copyFileSync(path.join(brand, f), path.join(pub, f));
console.log('✔ copied web icons to apps/web/public');
