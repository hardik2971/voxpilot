import crypto from 'node:crypto';
import { and, asc, eq, isNull } from 'drizzle-orm';
import { renderTemplateBody } from '@voxpilot/shared';
import { db } from '../client';
import * as s from '../schema';
import type { FeatureSeedCtx } from './features';

const SANDBOX_NUMBER = '+1 415 555 0100';

const TEMPLATES = [
  { name: 'appointment_confirmation', category: 'UTILITY', status: 'approved', body: 'Hi {{1}}, your solar consultation with Brightline Solar is confirmed for {{2}}. Reply YES to confirm or let us know if you need to reschedule.', footerText: 'Brightline Solar' },
  { name: 'consultation_followup', category: 'UTILITY', status: 'approved', body: 'Hi {{1}}, thanks for talking with us about solar for your home. Your savings estimate is ready: {{2}}. Any questions? Just reply here.', footerText: 'Brightline Solar' },
  { name: 'missed_call_followup', category: 'UTILITY', status: 'approved', body: 'Hi {{1}}, sorry we missed your call to Brightline Solar. Reply here with a good time and we will call you back.', footerText: null },
  { name: 'q4_solar_promo', category: 'MARKETING', status: 'pending', body: 'Hi {{1}}, lock in 2026 pricing: book a free roof assessment before Dec 31 and save {{2}} on installation. Reply STOP to opt out.', footerText: 'Reply STOP to unsubscribe' },
] as const;

type Step = { dir: 'out' | 'in'; tpl?: (typeof TEMPLATES)[number]['name']; vars?: string[]; body?: string; minutes: number };

/** Conversation scripts (minutes are offsets from the thread start). */
const SCRIPTS: Step[][] = [
  [
    { dir: 'out', tpl: 'appointment_confirmation', vars: ['{first}', 'Thu, Nov 27 at 10:00 AM'], minutes: 0 },
    { dir: 'in', body: 'YES, see you then!', minutes: 14 },
    { dir: 'out', body: 'Great, {first}! Our advisor will text when they are on the way.', minutes: 20 },
    { dir: 'in', body: 'Should I have my electric bill handy?', minutes: 41 },
    { dir: 'out', body: 'Yes please — the last 12 months if you can. It helps us size the system accurately.', minutes: 48 },
  ],
  [
    { dir: 'out', tpl: 'consultation_followup', vars: ['{first}', 'about $1,840/yr in savings'], minutes: 0 },
    { dir: 'in', body: 'Thanks. Does that include the federal tax credit?', minutes: 95 },
    { dir: 'out', body: 'It does not — the 30% federal credit comes on top of that estimate.', minutes: 110 },
    { dir: 'in', body: 'Nice. Can someone call me tomorrow afternoon?', minutes: 130 },
    { dir: 'out', body: 'Absolutely, I have scheduled a callback for tomorrow at 2 PM.', minutes: 140 },
  ],
  [
    { dir: 'out', tpl: 'missed_call_followup', vars: ['{first}'], minutes: 0 },
    { dir: 'in', body: 'Hi, after 5pm works best for me', minutes: 32 },
    { dir: 'out', body: 'Perfect, we will call you after 5 PM today.', minutes: 40 },
    { dir: 'in', body: 'Thanks!', minutes: 45 },
  ],
  [
    { dir: 'out', tpl: 'appointment_confirmation', vars: ['{first}', 'Mon, Dec 1 at 3:30 PM'], minutes: 0 },
    { dir: 'in', body: 'Can we move it to Tuesday?', minutes: 60 },
    { dir: 'out', body: 'Sure — Tuesday Dec 2 at 3:30 PM works. I have updated your appointment.', minutes: 75 },
    { dir: 'in', body: '👍', minutes: 80 },
    { dir: 'out', body: 'See you Tuesday, {first}!', minutes: 90 },
  ],
  [
    { dir: 'out', tpl: 'consultation_followup', vars: ['{first}', 'a 7.2 kW system covering ~94% of your usage'], minutes: 0 },
    { dir: 'in', body: 'What about battery storage?', minutes: 300 },
    { dir: 'out', body: 'We can add a 13.5 kWh battery — I will send the updated quote by email.', minutes: 320 },
    { dir: 'in', body: 'Got it, thank you', minutes: 400 },
  ],
  [
    { dir: 'out', tpl: 'missed_call_followup', vars: ['{first}'], minutes: 0 },
    { dir: 'in', body: 'Who is this?', minutes: 22 },
    { dir: 'out', body: 'This is Brightline Solar — you called us earlier about a solar estimate. Happy to help whenever suits you!', minutes: 30 },
    { dir: 'in', body: 'Ah right. Tomorrow morning please', minutes: 55 },
    { dir: 'out', body: 'Booked a callback for tomorrow at 9:30 AM.', minutes: 61 },
  ],
];

const fill = (text: string, first: string) => text.replace(/\{first\}/g, first || 'there');

export async function seedMessagingDemo(ctx: FeatureSeedCtx): Promise<void> {
  const { tenantId, owner, ago } = ctx;

  // Sandbox connection — simulated delivery, clearly labelled in the UI.
  await db
    .insert(s.integrationConnections)
    .values({
      tenantId,
      provider: 'whatsapp',
      status: 'connected',
      mode: 'sandbox',
      accountLabel: `Sandbox ${SANDBOX_NUMBER}`,
      config: { provider: 'sandbox', displayNumber: SANDBOX_NUMBER, verifyToken: crypto.randomBytes(18).toString('base64url') },
      lastSyncAt: ago(0, 8, 0),
      createdBy: owner.id,
      createdAt: ago(21, 10, 0),
    })
    .onConflictDoNothing();

  const tpl: Record<string, typeof s.messageTemplates.$inferSelect> = {};
  for (const t of TEMPLATES) {
    const [row] = await db
      .insert(s.messageTemplates)
      .values({ tenantId, name: t.name, language: 'en_US', category: t.category, body: t.body, footerText: t.footerText, status: t.status, createdAt: ago(t.status === 'pending' ? 1 : 20, 11, 0) })
      .onConflictDoNothing()
      .returning();
    if (row) tpl[t.name] = row;
  }
  if (Object.keys(tpl).length < TEMPLATES.length) return; // already seeded

  // Eligible contacts: consent granted, not suppressed, not archived.
  const suppressed = new Set((await db.select({ p: s.suppressionEntries.phoneE164 }).from(s.suppressionEntries).where(eq(s.suppressionEntries.tenantId, tenantId))).map((r) => r.p));
  const pool = (await db.select().from(s.contacts).where(and(eq(s.contacts.tenantId, tenantId), eq(s.contacts.consentStatus, 'granted'), isNull(s.contacts.archivedAt))).orderBy(asc(s.contacts.createdAt))).filter((c) => !suppressed.has(c.phoneE164));
  const people = pool.slice(0, 12);

  const rows: (typeof s.messages.$inferInsert)[] = [];
  people.forEach((c, i) => {
    const script = SCRIPTS[i % SCRIPTS.length]!;
    const startDaysAgo = Math.max(0, 13 - i); // spread across the last 14 days; the newest threads have unread replies
    const start = ago(startDaysAgo, 9 + (i % 6), (i * 7) % 60).getTime();
    const failedThread = i === 4 || i === 9;
    script.forEach((step, j) => {
      let at = new Date(start + step.minutes * 60_000);
      if (at > new Date()) at = new Date(Date.now() - (script.length - j) * 3 * 60_000);
      const isLast = j === script.length - 1;
      if (step.dir === 'in') {
        rows.push({ tenantId, direction: 'inbound', contactId: c.id, toNumber: SANDBOX_NUMBER.replace(/\s/g, ''), fromNumber: c.phoneE164, body: fill(step.body!, c.firstName), status: startDaysAgo <= 1 && isLast ? 'received' : 'read', provider: 'simulator', providerMessageId: `sandbox_seed_${crypto.randomUUID()}`, source: 'inbound', createdAt: at, updatedAt: at });
        return;
      }
      const t = step.tpl ? tpl[step.tpl]! : null;
      const vars = (step.vars ?? []).map((v) => fill(v, c.firstName));
      const fail = failedThread && isLast;
      rows.push({
        tenantId,
        direction: 'outbound',
        contactId: c.id,
        toNumber: c.phoneE164,
        fromNumber: SANDBOX_NUMBER,
        body: t ? renderTemplateBody(t.body, vars) : fill(step.body!, c.firstName),
        templateId: t?.id ?? null,
        templateVars: t ? vars : [],
        status: fail ? 'failed' : startDaysAgo === 0 && isLast ? 'delivered' : 'read',
        provider: 'simulator',
        providerMessageId: `sandbox_seed_${crypto.randomUUID()}`,
        error: fail ? 'Simulated failure: recipient phone is not on WhatsApp (sandbox)' : null,
        source: j === 0 ? (i % 3 === 0 ? 'workflow' : 'manual') : 'manual',
        createdBy: j === 0 && i % 3 === 0 ? null : owner.id,
        createdAt: at,
        updatedAt: at,
      });
    });
  });
  if (rows.length) await db.insert(s.messages).values(rows);

  // Workflow: appointment booked → WhatsApp confirmation (template variables use contact + event fields).
  const definition = {
    match: 'all' as const,
    conditions: [],
    actions: [{ type: 'send_whatsapp', config: { templateId: tpl.appointment_confirmation!.id, templateVars: ['{{first_name}}', '{{startsAt}}'] } }],
  };
  const [wf] = await db
    .insert(s.workflows)
    .values({ tenantId, name: 'Appointment booked → WhatsApp confirmation', description: 'Sends the approved appointment_confirmation template as soon as an agent books a consultation.', trigger: 'appointment.booked', definition, createdBy: owner.id, createdAt: ago(14, 10, 0) })
    .returning();
  await db.insert(s.workflowVersions).values({ workflowId: wf!.id, version: 1, definition: { trigger: 'appointment.booked', ...definition }, createdAt: ago(14, 10, 0) });
  const workflowSends = rows.filter((r) => r.source === 'workflow');
  for (const m of workflowSends) {
    await db.insert(s.workflowRuns).values({ workflowId: wf!.id, tenantId, workflowVersion: 1, eventId: crypto.randomUUID(), status: 'succeeded', input: { contactId: m.contactId }, output: { actions: [{ type: 'send_whatsapp', status: 'queued' }] }, createdAt: m.createdAt as Date, finishedAt: m.createdAt as Date });
  }
}
