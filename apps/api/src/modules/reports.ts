import fs from 'node:fs';
import path from 'node:path';
import { Router, type Request, type Response } from 'express';
import PDFDocument from 'pdfkit';
import { and, desc, eq, sql } from 'drizzle-orm';
import { DISPOSITION_LABELS, formatDuration, type CallDisposition } from '@voxpilot/shared';
import { ROOT_DIR } from '../config';
import { db } from '../db/client';
import { agents, callInsights, calls, campaignContacts, campaigns, contacts, tenants, transcripts, widgets } from '../db/schema';
import { notFound } from '../lib/errors';
import { logger } from '../lib/logger';
import { requirePermission, requireTenant, tid } from '../middleware/auth';
import { audit } from '../services/audit';
import { requirePlugin } from '../services/plugins';
import { analyticsOverview, keywordStats } from './analytics';

/**
 * PDF exports (pdfkit, standard Helvetica fonts — text is sanitized to WinAnsi).
 *   GET /reports/analytics.pdf?days=30
 *   GET /reports/calls/:id.pdf
 *   GET /reports/campaigns/:id.pdf
 */
export const reportsRouter = Router(); // tenant: /reports/*
reportsRouter.use(requireTenant);
reportsRouter.use(requirePlugin('pdf_reports'));

type Doc = PDFKit.PDFDocument;

const C = {
  brand: '#6D28D9',
  brandSoft: '#EDE9FE',
  ink: '#111027',
  muted: '#6B6785',
  line: '#E7E4F0',
  soft: '#F7F6FB',
  green: '#059669',
  red: '#DC2626',
  amber: '#D97706',
  series: ['#6D28D9', '#0891B2', '#DB2777', '#D97706', '#2563EB', '#059669', '#7C3AED', '#64748B'],
};

/** Map typographic characters to WinAnsi equivalents and drop anything the standard fonts cannot render. */
export function pdfText(input: unknown, max = 20_000): string {
  return String(input ?? '')
    .replace(/[‘’‚′]/g, "'")
    .replace(/[“”„″]/g, '"')
    .replace(/[–—−]/g, '-')
    .replace(/…/g, '...')
    .replace(/[•·]/g, '-')
    .replace(/ /g, ' ')
    .replace(/\r\n?/g, '\n')
    .replace(/[^\n\x20-\x7E¡-ÿ]/g, '')
    .slice(0, max);
}

function logoPath(): string | null {
  for (const p of [path.join(ROOT_DIR, 'brand', 'logo-horizontal-light.png'), path.join(ROOT_DIR, 'apps', 'web', 'public', 'logo-mark-512.png')]) {
    if (fs.existsSync(p)) return p;
  }
  return null;
}

const safeName = (s: string) => pdfText(s).replace(/[^A-Za-z0-9._-]+/g, '-').replace(/-+/g, '-').replace(/^-|-$/g, '').slice(0, 60) || 'report';
const fmtDate = (d: Date | string | null | undefined, tz: string, withTime = false) =>
  d ? new Intl.DateTimeFormat('en-US', { timeZone: tz, year: 'numeric', month: 'short', day: 'numeric', ...(withTime ? { hour: 'numeric', minute: '2-digit' } : {}) }).format(new Date(d)) : '-';
const pct = (n: number) => `${(n * 100).toFixed(1)}%`;
const num = (n: number | null | undefined) => new Intl.NumberFormat('en-US').format(Number(n ?? 0));
const dispo = (d: string | null | undefined) => (d ? (DISPOSITION_LABELS[d as CallDisposition] ?? d.replace(/_/g, ' ')) : '-');

function startDoc(res: Response, filename: string, title: string): Doc {
  const doc = new PDFDocument({ size: 'A4', margin: 48, bufferPages: true, info: { Title: pdfText(title), Author: 'VoxPilot', Creator: 'VoxPilot reports' } });
  res.setHeader('content-type', 'application/pdf');
  res.setHeader('content-disposition', `attachment; filename="${safeName(filename)}.pdf"`);
  res.setHeader('cache-control', 'private, no-store');
  res.setHeader('x-content-type-options', 'nosniff');
  doc.on('error', (err) => logger.error({ err }, 'pdf generation failed'));
  doc.pipe(res);
  return doc;
}

const W = (doc: Doc) => doc.page.width - doc.page.margins.left - doc.page.margins.right;
const L = (doc: Doc) => doc.page.margins.left;

function ensure(doc: Doc, h: number) {
  if (doc.y + h > doc.page.height - doc.page.margins.bottom - 20) doc.addPage();
}

function header(doc: Doc, tenantName: string, title: string, subtitle: string) {
  const logo = logoPath();
  const top = doc.page.margins.top;
  if (logo) {
    try {
      doc.image(logo, L(doc), top - 6, { height: 30 });
    } catch {
      doc.font('Helvetica-Bold').fontSize(16).fillColor(C.brand).text('VoxPilot', L(doc), top);
    }
  } else doc.font('Helvetica-Bold').fontSize(16).fillColor(C.brand).text('VoxPilot', L(doc), top);
  doc.font('Helvetica').fontSize(9).fillColor(C.muted).text(pdfText(tenantName), L(doc), top + 4, { width: W(doc), align: 'right' });
  doc.moveTo(L(doc), top + 34).lineTo(L(doc) + W(doc), top + 34).lineWidth(1).strokeColor(C.line).stroke();
  doc.font('Helvetica-Bold').fontSize(20).fillColor(C.ink).text(pdfText(title), L(doc), top + 48, { width: W(doc) });
  doc.font('Helvetica').fontSize(10).fillColor(C.muted).text(pdfText(subtitle), { width: W(doc) });
  doc.moveDown(1);
}

function section(doc: Doc, title: string, hint?: string) {
  ensure(doc, 60);
  doc.moveDown(0.6);
  doc.font('Helvetica-Bold').fontSize(13).fillColor(C.ink).text(pdfText(title), L(doc), doc.y, { width: W(doc) });
  if (hint) doc.font('Helvetica').fontSize(8.5).fillColor(C.muted).text(pdfText(hint), { width: W(doc) });
  doc.moveDown(0.4);
}

function kpis(doc: Doc, items: { label: string; value: string; sub?: string; delta?: number | null; invert?: boolean }[]) {
  const cols = 4;
  const gap = 10;
  const w = (W(doc) - gap * (cols - 1)) / cols;
  const h = 58;
  for (let i = 0; i < items.length; i += cols) {
    ensure(doc, h + gap);
    const y = doc.y;
    items.slice(i, i + cols).forEach((k, j) => {
      const x = L(doc) + j * (w + gap);
      doc.roundedRect(x, y, w, h, 8).fillAndStroke(C.soft, C.line);
      doc.font('Helvetica').fontSize(8).fillColor(C.muted).text(pdfText(k.label.toUpperCase()), x + 10, y + 9, { width: w - 20, lineBreak: false });
      doc.font('Helvetica-Bold').fontSize(16).fillColor(C.ink).text(pdfText(k.value), x + 10, y + 21, { width: w - 20, lineBreak: false });
      if (k.delta != null && Number.isFinite(k.delta)) {
        const good = k.invert ? k.delta <= 0 : k.delta >= 0;
        doc.font('Helvetica-Bold').fontSize(8).fillColor(good ? C.green : C.red).text(`${k.delta >= 0 ? '+' : ''}${(k.delta * 100).toFixed(0)}% vs prev.`, x + 10, y + 42, { width: w - 20, lineBreak: false });
      } else if (k.sub) doc.font('Helvetica').fontSize(8).fillColor(C.muted).text(pdfText(k.sub), x + 10, y + 42, { width: w - 20, lineBreak: false });
    });
    doc.y = y + h + gap;
  }
  doc.x = L(doc);
}

/** Horizontal bar list (label · bar · value). */
function hbars(doc: Doc, rows: { label: string; value: number; display?: string; color?: string }[], opts: { labelW?: number } = {}) {
  if (!rows.length) return empty(doc, 'No data for this period.');
  const labelW = opts.labelW ?? 150;
  const valueW = 70;
  const barW = W(doc) - labelW - valueW - 16;
  const max = Math.max(...rows.map((r) => r.value), 1);
  for (const [i, r] of rows.entries()) {
    ensure(doc, 18);
    const y = doc.y;
    doc.font('Helvetica').fontSize(9).fillColor(C.ink).text(pdfText(r.label), L(doc), y + 2, { width: labelW, lineBreak: false, ellipsis: true });
    doc.roundedRect(L(doc) + labelW + 8, y + 2, barW, 9, 4).fill(C.soft);
    const bw = Math.max(2, (r.value / max) * barW);
    doc.roundedRect(L(doc) + labelW + 8, y + 2, bw, 9, 4).fill(r.color ?? C.series[i % C.series.length]!);
    doc.font('Helvetica-Bold').fontSize(9).fillColor(C.ink).text(pdfText(r.display ?? num(r.value)), L(doc) + labelW + barW + 16, y + 2, { width: valueW, align: 'right', lineBreak: false });
    doc.y = y + 17;
  }
  doc.x = L(doc);
  doc.moveDown(0.3);
}

/** Vertical bar chart for a daily series (two overlaid series). */
function columns(doc: Doc, data: { label: string; a: number; b: number }[], legend: [string, string]) {
  if (!data.length || !data.some((d) => d.a || d.b)) return empty(doc, 'No calls in this period.');
  const h = 120;
  ensure(doc, h + 40);
  const x0 = L(doc) + 28;
  const y0 = doc.y + 4;
  const width = W(doc) - 28;
  const max = Math.max(...data.map((d) => Math.max(d.a, d.b)), 1);
  const step = width / data.length;
  const bw = Math.max(1.5, Math.min(14, step * 0.7));
  doc.font('Helvetica').fontSize(7).fillColor(C.muted);
  [0, 0.5, 1].forEach((f) => {
    const y = y0 + h - h * f;
    doc.moveTo(x0, y).lineTo(x0 + width, y).lineWidth(0.5).strokeColor(C.line).stroke();
    doc.text(num(Math.round(max * f)), L(doc), y - 3, { width: 24, align: 'right', lineBreak: false });
  });
  data.forEach((d, i) => {
    const x = x0 + i * step + (step - bw) / 2;
    const ha = (d.a / max) * h;
    const hb = (d.b / max) * h;
    if (ha > 0) doc.rect(x, y0 + h - ha, bw, ha).fill('#C4B5FD');
    if (hb > 0) doc.rect(x, y0 + h - hb, bw, hb).fill(C.brand);
  });
  const every = Math.ceil(data.length / 8);
  data.forEach((d, i) => {
    if (i % every) return;
    doc.font('Helvetica').fontSize(7).fillColor(C.muted).text(pdfText(d.label), x0 + i * step - 10, y0 + h + 4, { width: 40, lineBreak: false });
  });
  const ly = y0 + h + 18;
  doc.rect(x0, ly, 8, 8).fill('#C4B5FD');
  doc.font('Helvetica').fontSize(8).fillColor(C.ink).text(legend[0], x0 + 12, ly, { lineBreak: false });
  doc.rect(x0 + 90, ly, 8, 8).fill(C.brand);
  doc.font('Helvetica').fontSize(8).fillColor(C.ink).text(legend[1], x0 + 102, ly, { lineBreak: false });
  doc.y = ly + 18;
  doc.x = L(doc);
}

function table(doc: Doc, cols: { header: string; width: number; align?: 'left' | 'right' }[], rows: string[][]) {
  if (!rows.length) return empty(doc, 'Nothing to show for this period.');
  const total = cols.reduce((n, c) => n + c.width, 0);
  const scale = W(doc) / total;
  const ws = cols.map((c) => c.width * scale);
  const drawHead = () => {
    const y = doc.y;
    doc.rect(L(doc), y, W(doc), 18).fill(C.soft);
    let x = L(doc);
    cols.forEach((c, i) => {
      doc.font('Helvetica-Bold').fontSize(8).fillColor(C.muted).text(pdfText(c.header.toUpperCase()), x + 6, y + 5, { width: ws[i]! - 12, align: c.align ?? 'left', lineBreak: false });
      x += ws[i]!;
    });
    doc.y = y + 20;
  };
  ensure(doc, 40);
  drawHead();
  for (const r of rows) {
    doc.font('Helvetica').fontSize(9);
    const h = Math.max(...r.map((cell, i) => doc.heightOfString(pdfText(cell), { width: ws[i]! - 12 }))) + 8;
    if (doc.y + h > doc.page.height - doc.page.margins.bottom - 20) {
      doc.addPage();
      drawHead();
    }
    const y = doc.y;
    let x = L(doc);
    r.forEach((cell, i) => {
      doc.font('Helvetica').fontSize(9).fillColor(C.ink).text(pdfText(cell), x + 6, y + 4, { width: ws[i]! - 12, align: cols[i]!.align ?? 'left' });
      x += ws[i]!;
    });
    doc.moveTo(L(doc), y + h).lineTo(L(doc) + W(doc), y + h).lineWidth(0.5).strokeColor(C.line).stroke();
    doc.y = y + h + 1;
  }
  doc.x = L(doc);
  doc.moveDown(0.3);
}

function empty(doc: Doc, text: string) {
  doc.font('Helvetica-Oblique').fontSize(9).fillColor(C.muted).text(pdfText(text), L(doc), doc.y, { width: W(doc) });
  doc.moveDown(0.5);
}

function chips(doc: Doc, words: string[]) {
  if (!words.length) return empty(doc, 'No keywords extracted.');
  let x = L(doc);
  let y = doc.y;
  doc.font('Helvetica').fontSize(9);
  for (const w of words) {
    const t = pdfText(w);
    const tw = doc.widthOfString(t) + 14;
    if (x + tw > L(doc) + W(doc)) {
      x = L(doc);
      y += 20;
    }
    doc.roundedRect(x, y, tw, 15, 7).fill(C.brandSoft);
    doc.fillColor(C.brand).text(t, x + 7, y + 3.5, { lineBreak: false });
    x += tw + 6;
  }
  doc.y = y + 22;
  doc.x = L(doc);
}

function kv(doc: Doc, pairs: [string, string][]) {
  const colW = W(doc) / 2;
  for (let i = 0; i < pairs.length; i += 2) {
    ensure(doc, 30);
    const y = doc.y;
    let maxY = y;
    pairs.slice(i, i + 2).forEach(([k, v], j) => {
      const x = L(doc) + j * colW;
      doc.font('Helvetica').fontSize(7.5).fillColor(C.muted).text(pdfText(k.toUpperCase()), x, y, { width: colW - 12 });
      doc.font('Helvetica-Bold').fontSize(10).fillColor(C.ink).text(pdfText(v || '-'), x, doc.y + 1, { width: colW - 12 });
      maxY = Math.max(maxY, doc.y);
    });
    doc.y = maxY + 6;
  }
  doc.x = L(doc);
}

function paragraph(doc: Doc, text: string, opts: { color?: string; size?: number } = {}) {
  ensure(doc, 30);
  doc.font('Helvetica').fontSize(opts.size ?? 10).fillColor(opts.color ?? C.ink).text(pdfText(text), L(doc), doc.y, { width: W(doc), lineGap: 2 });
  doc.moveDown(0.4);
}

/** Footer on every buffered page: generated-at + page numbers. */
function finish(doc: Doc, tz: string, note: string) {
  const generated = `Generated ${fmtDate(new Date(), tz, true)} (${tz}) - ${note}`;
  const range = doc.bufferedPageRange();
  for (let i = range.start; i < range.start + range.count; i++) {
    doc.switchToPage(i);
    const bottom = doc.page.margins.bottom;
    doc.page.margins.bottom = 0;
    const y = doc.page.height - 32;
    doc.moveTo(L(doc), y - 6).lineTo(L(doc) + W(doc), y - 6).lineWidth(0.5).strokeColor(C.line).stroke();
    doc.font('Helvetica').fontSize(7.5).fillColor(C.muted).text(pdfText(generated), L(doc), y, { width: W(doc) - 80, lineBreak: false });
    doc.text(`Page ${i + 1} of ${range.count}`, L(doc) + W(doc) - 80, y, { width: 80, align: 'right', lineBreak: false });
    doc.page.margins.bottom = bottom;
  }
  doc.end();
}

async function tenantInfo(req: Request) {
  const [t] = await db.select({ name: tenants.name, timezone: tenants.timezone }).from(tenants).where(eq(tenants.id, tid(req)));
  return { name: t?.name ?? 'Workspace', tz: t?.timezone ?? 'UTC' };
}

const delta = (cur: number, prev: number) => (prev ? (cur - prev) / prev : null);

// ------------------------------------------------------------------ Analytics report

reportsRouter.get('/reports/analytics.pdf', requirePermission('analytics.view'), async (req, res) => {
  const days = Math.min(365, Math.max(1, Number(req.query.days ?? 30) || 30));
  const query = { ...req.query, days };
  const [t, ov, kw] = await Promise.all([tenantInfo(req), analyticsOverview(tid(req), query), keywordStats(tid(req), query, 15)]);
  const tz = ov.range.timezone;
  await audit(req, 'reports.analytics_pdf', { type: 'analytics', id: null }, { days });
  const doc = startDoc(res, `analytics-${days}d-${new Date().toISOString().slice(0, 10)}`, `Analytics report - ${t.name}`);
  header(doc, t.name, 'Analytics report', `${fmtDate(ov.range.from, tz)} - ${fmtDate(ov.range.to, tz)} (last ${days} days, ${tz}) · compared with the previous ${days} days`);
  const c = ov.current;
  const p = ov.previous;
  kpis(doc, [
    { label: 'Calls attempted', value: num(c.attempted), delta: delta(c.attempted, p.attempted) },
    { label: 'Connection rate', value: pct(c.connectionRate), delta: delta(c.connectionRate, p.connectionRate) },
    { label: 'Qualified rate', value: pct(c.qualifiedRate), delta: delta(c.qualifiedRate, p.qualifiedRate) },
    { label: 'Appointments', value: num(c.appointments), delta: delta(c.appointments, p.appointments) },
    { label: 'Connected', value: num(c.connected), sub: `${num(c.completed)} completed` },
    { label: 'Avg talk time', value: formatDuration(c.avgDuration), delta: delta(c.avgDuration, p.avgDuration) },
    { label: 'Credits consumed', value: num(c.creditsConsumed), delta: delta(c.creditsConsumed, p.creditsConsumed), invert: true },
    { label: 'Upcoming appts', value: num(ov.upcomingAppointments), sub: 'scheduled' },
  ]);

  section(doc, 'Daily call volume', 'Attempted vs connected calls per day');
  columns(
    doc,
    ov.trend.map((d) => ({ label: fmtDate(`${d.date}T12:00:00Z`, 'UTC').replace(/, \d{4}$/, ''), a: d.attempted, b: d.connected })),
    ['Attempted', 'Connected'],
  );

  section(doc, 'Call outcomes', 'Disposition of every attempted call');
  hbars(
    doc,
    ov.dispositions
      .filter((d) => d.key)
      .sort((a, b) => b.n - a.n)
      .slice(0, 10)
      .map((d) => ({ label: dispo(d.key), value: d.n, color: ['no_answer', 'busy', 'failed', 'do_not_call', 'not_interested'].includes(d.key!) ? '#94A3B8' : undefined })),
  );

  section(doc, 'Sentiment, lead temperature and channels');
  const sentColors: Record<string, string> = { positive: C.green, neutral: '#94A3B8', negative: C.red };
  const tempColors: Record<string, string> = { hot: C.red, warm: C.amber, cold: '#2563EB' };
  hbars(doc, [
    ...ov.sentiment.filter((x) => x.key).map((x) => ({ label: `Sentiment: ${x.key}`, value: x.n, color: sentColors[x.key!] })),
    ...ov.temperatures.filter((x) => x.key).map((x) => ({ label: `Lead: ${x.key}`, value: x.n, color: tempColors[x.key!] })),
    ...(ov.channels ?? []).filter((x) => x.key).map((x) => ({ label: `Channel: ${x.key}`, value: x.n, color: C.brand })),
  ]);

  section(doc, 'Campaign performance', 'Calls placed in the selected period');
  table(
    doc,
    [
      { header: 'Campaign', width: 220 },
      { header: 'Status', width: 80 },
      { header: 'Calls', width: 60, align: 'right' },
      { header: 'Connect %', width: 70, align: 'right' },
      { header: 'Qualified', width: 70, align: 'right' },
      { header: 'Appts', width: 60, align: 'right' },
    ],
    ov.campaigns.map((cp) => [cp.name, cp.status, num(cp.attempted), cp.attempted ? pct(cp.connected / cp.attempted) : '-', num(cp.qualified), num(cp.appointments)]),
  );

  section(doc, 'Agent performance');
  table(
    doc,
    [
      { header: 'Agent', width: 240 },
      { header: 'Calls', width: 70, align: 'right' },
      { header: 'Connected', width: 80, align: 'right' },
      { header: 'Avg score', width: 80, align: 'right' },
      { header: 'Avg talk', width: 80, align: 'right' },
    ],
    ov.agents.map((a) => [a.name, num(a.calls), num(a.connected), String(a.avgScore), formatDuration(a.avgDuration)]),
  );

  section(doc, 'Top keywords', `Most frequent topics across ${num(kw.analyzedCalls)} analyzed calls · change vs previous period`);
  hbars(
    doc,
    kw.items.map((k) => ({ label: k.keyword, value: k.count, display: `${num(k.count)}  ${k.change == null ? 'new' : `${k.change >= 0 ? '+' : ''}${(k.change * 100).toFixed(0)}%`}` })),
    { labelW: 140 },
  );

  paragraph(doc, 'Metric definitions: connection rate = connected / attempted; qualified rate = AI-qualified calls / connected calls; credits are platform credits from the usage ledger. Test calls are excluded. AI-generated insights should be verified before acting.', { color: C.muted, size: 8 });
  finish(doc, tz, `${t.name} analytics`);
});

// ------------------------------------------------------------------ Call report

reportsRouter.get('/reports/calls/:id.pdf', requirePermission('calls.view', 'calls.transcripts'), async (req, res) => {
  const [row] = await db
    .select({ call: calls, contact: contacts, agentName: agents.name, campaignName: campaigns.name, widgetName: widgets.name })
    .from(calls)
    .leftJoin(contacts, eq(contacts.id, calls.contactId))
    .leftJoin(agents, eq(agents.id, calls.agentId))
    .leftJoin(campaigns, eq(campaigns.id, calls.campaignId))
    .leftJoin(widgets, eq(widgets.id, calls.widgetId))
    .where(and(eq(calls.id, String(req.params.id)), eq(calls.tenantId, tid(req))));
  if (!row) throw notFound('Call');
  const t = await tenantInfo(req);
  const tz = t.tz;
  const call = row.call;
  const [ins] = await db.select().from(callInsights).where(eq(callInsights.callId, call.id));
  const [tr] = await db.select().from(transcripts).where(eq(transcripts.callId, call.id));
  await audit(req, 'reports.call_pdf', { type: 'call', id: call.id });
  const who = row.contact ? `${row.contact.firstName} ${row.contact.lastName}`.trim() || row.contact.phoneE164 : call.channel === 'widget' ? 'Website visitor' : (call.direction === 'inbound' ? call.fromNumber : call.toNumber) || 'Unknown';
  const doc = startDoc(res, `call-${call.id.slice(0, 8)}-${new Date(call.createdAt).toISOString().slice(0, 10)}`, `Call report - ${who}`);
  const channelLabel = call.channel === 'widget' ? 'Website widget conversation' : call.channel === 'sip' ? 'SIP call' : `${call.direction === 'inbound' ? 'Inbound' : 'Outbound'} phone call`;
  header(doc, t.name, `Call with ${who}`, `${channelLabel} · ${fmtDate(call.createdAt, tz, true)} (${tz})`);

  section(doc, 'Call details');
  kv(doc, [
    ['Status', `${call.status}${call.disposition ? ` - ${dispo(call.disposition)}` : ''}`],
    ['Duration', `${formatDuration(call.durationSec)} (${formatDuration(call.billableSec)} billable)`],
    ['Agent', `${row.agentName ?? '-'}${call.agentVersion ? ` (v${call.agentVersion})` : ''}`],
    ['Campaign / source', row.campaignName ?? (call.channel === 'widget' ? `Widget: ${row.widgetName ?? 'deleted widget'}` : call.direction === 'inbound' ? 'Inbound line' : call.isTest ? 'Agent test' : 'Direct call')],
    ['Channel / engine', `${call.channel} / ${call.engine}`],
    ['Provider', call.provider],
    ['From', call.fromNumber ?? '-'],
    ['To', call.toNumber ?? '-'],
    ['Contact', row.contact ? [who, row.contact.company, row.contact.email].filter(Boolean).join(' · ') : '-'],
    ['Credits charged', num(call.creditsCharged)],
    ['Started', fmtDate(call.startedAt, tz, true)],
    ['Ended', fmtDate(call.endedAt, tz, true)],
  ]);

  section(doc, 'AI insights', 'AI-generated analysis - verify before acting');
  if (ins) {
    kv(doc, [
      ['Lead score', `${ins.leadScore ?? '-'} / 100 (${ins.leadTemperature ?? 'unscored'})`],
      ['Qualified', ins.qualified ? 'Yes' : 'No'],
      ['Sentiment', `${ins.sentiment ?? '-'}${ins.sentimentScore != null ? ` (${ins.sentimentScore.toFixed(2)})` : ''}`],
      ['Model', ins.model ?? '-'],
    ]);
    paragraph(doc, ins.summary || 'No summary.');
    if (ins.nextAction) paragraph(doc, `Next action: ${ins.nextAction}`, { color: C.brand });
    doc.font('Helvetica-Bold').fontSize(9).fillColor(C.muted).text('KEYWORDS', L(doc), doc.y);
    doc.moveDown(0.3);
    chips(doc, ins.keywords ?? []);
    const ex = Object.entries(ins.extracted ?? {});
    if (ex.length) {
      doc.font('Helvetica-Bold').fontSize(9).fillColor(C.muted).text('EXTRACTED FIELDS', L(doc), doc.y);
      doc.moveDown(0.3);
      table(
        doc,
        [
          { header: 'Field', width: 150 },
          { header: 'Value', width: 350 },
        ],
        ex.map(([k, v]) => [k.replace(/_/g, ' '), v == null || v === '' ? 'Not mentioned' : typeof v === 'object' ? JSON.stringify(v) : String(v)]),
      );
    }
  } else empty(doc, 'No AI analysis for this call (not connected, or no conversation).');

  section(doc, 'Transcript', tr ? `Source: ${tr.source.replace(/_/g, ' ')} · ${tr.language}` : undefined);
  const segments = tr?.segments?.length ? tr.segments : ((call.conversation ?? []) as { speaker: string; text: string; at: number }[]).map((c) => ({ speaker: c.speaker, text: c.text, startSec: c.at, endSec: c.at }));
  if (!segments.length) empty(doc, 'No transcript available.');
  const agentLabel = (row.agentName ?? 'Agent').split(/\s+[—-]\s+/)[0]!;
  for (const s of segments) {
    const agent = s.speaker === 'agent';
    const label = `${agent ? agentLabel : call.channel === 'widget' ? 'Visitor' : 'Caller'}  ${Math.floor(s.startSec / 60)}:${String(Math.floor(s.startSec % 60)).padStart(2, '0')}`;
    doc.font('Helvetica').fontSize(9.5);
    const h = doc.heightOfString(pdfText(s.text), { width: W(doc) - 20 }) + 20;
    ensure(doc, h);
    doc.font('Helvetica-Bold').fontSize(8).fillColor(agent ? C.brand : C.muted).text(pdfText(label.toUpperCase()), L(doc), doc.y);
    doc.font('Helvetica').fontSize(9.5).fillColor(C.ink).text(pdfText(s.text), L(doc) + (agent ? 0 : 20), doc.y + 1, { width: W(doc) - 20, lineGap: 1.5 });
    doc.moveDown(0.5);
  }
  finish(doc, tz, `call ${call.id}`);
});

// ------------------------------------------------------------------ Campaign report

reportsRouter.get('/reports/campaigns/:id.pdf', requirePermission('campaigns.view'), async (req, res) => {
  const [row] = await db
    .select({ camp: campaigns, agentName: agents.name })
    .from(campaigns)
    .leftJoin(agents, eq(agents.id, campaigns.agentId))
    .where(and(eq(campaigns.id, String(req.params.id)), eq(campaigns.tenantId, tid(req))));
  if (!row) throw notFound('Campaign');
  const camp = row.camp;
  const t = await tenantInfo(req);
  const tz = camp.timezone || t.tz;
  const base = and(eq(calls.tenantId, tid(req)), eq(calls.campaignId, camp.id));
  const [stats] = await db
    .select({
      attempted: sql<number>`count(*) filter (where ${calls.status} <> 'queued')::int`,
      connected: sql<number>`count(*) filter (where ${calls.answeredAt} is not null)::int`,
      qualified: sql<number>`count(*) filter (where ${callInsights.qualified})::int`,
      appointments: sql<number>`count(*) filter (where ${calls.disposition} = 'appointment_booked')::int`,
      avgDuration: sql<number>`coalesce(avg(${calls.durationSec}) filter (where ${calls.answeredAt} is not null), 0)::int`,
      credits: sql<number>`coalesce(sum(${calls.creditsCharged}), 0)::int`,
      avgScore: sql<number>`coalesce(avg(${callInsights.leadScore}), 0)::int`,
    })
    .from(calls)
    .leftJoin(callInsights, eq(callInsights.callId, calls.id))
    .where(base);
  const recipients = await db.select({ status: campaignContacts.status, n: sql<number>`count(*)::int` }).from(campaignContacts).where(and(eq(campaignContacts.campaignId, camp.id), eq(campaignContacts.tenantId, tid(req)))).groupBy(campaignContacts.status);
  const outcomes = await db.select({ key: calls.disposition, n: sql<number>`count(*)::int` }).from(calls).where(base).groupBy(calls.disposition);
  const kwRows = await db.execute(sql`
    select k.kw as keyword, count(*)::int as n from call_insights ci join calls c on c.id = ci.call_id
    cross join lateral jsonb_array_elements_text(ci.keywords) as k(kw)
    where c.tenant_id = ${tid(req)} and c.campaign_id = ${camp.id}
    group by k.kw order by n desc, k.kw asc limit 12`);
  const keywords = (((kwRows as any).rows ?? kwRows) as { keyword: string; n: number }[]).map((r) => ({ keyword: String(r.keyword), n: Number(r.n) }));
  const canSeeCalls = req.auth!.permissions.has('calls.view');
  const recent = canSeeCalls
    ? await db
        .select({ createdAt: calls.createdAt, status: calls.status, disposition: calls.disposition, durationSec: calls.durationSec, firstName: contacts.firstName, lastName: contacts.lastName, toNumber: calls.toNumber, leadScore: callInsights.leadScore })
        .from(calls)
        .leftJoin(contacts, eq(contacts.id, calls.contactId))
        .leftJoin(callInsights, eq(callInsights.callId, calls.id))
        .where(base)
        .orderBy(desc(calls.createdAt))
        .limit(30)
    : [];
  await audit(req, 'reports.campaign_pdf', { type: 'campaign', id: camp.id });

  const doc = startDoc(res, `campaign-${camp.name}-${new Date().toISOString().slice(0, 10)}`, `Campaign report - ${camp.name}`);
  header(doc, t.name, camp.name, `Campaign report · status ${camp.status} · ${camp.description || camp.goal.replace(/_/g, ' ')}`);
  const s = stats ?? { attempted: 0, connected: 0, qualified: 0, appointments: 0, avgDuration: 0, credits: 0, avgScore: 0 };
  const totalRecipients = recipients.reduce((n, r) => n + r.n, 0);
  kpis(doc, [
    { label: 'Recipients', value: num(totalRecipients) },
    { label: 'Calls attempted', value: num(s.attempted) },
    { label: 'Connection rate', value: s.attempted ? pct(s.connected / s.attempted) : '-', sub: `${num(s.connected)} connected` },
    { label: 'Qualified', value: num(s.qualified), sub: s.connected ? `${pct(s.qualified / s.connected)} of connected` : undefined },
    { label: 'Appointments', value: num(s.appointments) },
    { label: 'Avg talk time', value: formatDuration(s.avgDuration) },
    { label: 'Avg lead score', value: String(s.avgScore) },
    { label: 'Credits used', value: num(s.credits) },
  ]);
  section(doc, 'Campaign details');
  kv(doc, [
    ['Agent', `${row.agentName ?? '-'}${camp.agentVersion ? ` (v${camp.agentVersion})` : ''}`],
    ['Timezone', tz],
    ['Created', fmtDate(camp.createdAt, tz, true)],
    ['Started', fmtDate(camp.startedAt, tz, true)],
    ['Completed', fmtDate(camp.completedAt, tz, true)],
    ['Calling window', `${(camp.schedule as any)?.windowStart ?? '09:00'} - ${(camp.schedule as any)?.windowEnd ?? '18:00'}`],
  ]);
  section(doc, 'Recipient progress');
  hbars(doc, recipients.sort((a, b) => b.n - a.n).map((r) => ({ label: r.status.replace(/_/g, ' '), value: r.n })));
  section(doc, 'Call outcomes');
  hbars(doc, outcomes.filter((o) => o.key).sort((a, b) => b.n - a.n).map((o) => ({ label: dispo(o.key), value: o.n })));
  section(doc, 'Top keywords');
  hbars(doc, keywords.map((k) => ({ label: k.keyword, value: k.n })), { labelW: 140 });
  if (canSeeCalls) {
    section(doc, 'Recent calls', 'Latest 30 calls');
    table(
      doc,
      [
        { header: 'When', width: 110 },
        { header: 'Contact', width: 140 },
        { header: 'Outcome', width: 140 },
        { header: 'Duration', width: 60, align: 'right' },
        { header: 'Score', width: 50, align: 'right' },
      ],
      recent.map((r) => [fmtDate(r.createdAt, tz, true), `${r.firstName ?? ''} ${r.lastName ?? ''}`.trim() || r.toNumber || '-', r.disposition ? dispo(r.disposition) : r.status, formatDuration(r.durationSec), r.leadScore != null ? String(r.leadScore) : '-']),
    );
  }
  finish(doc, tz, `campaign ${camp.name}`);
});

