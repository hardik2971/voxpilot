import crypto from 'node:crypto';
import { eq, sql } from 'drizzle-orm';
import { widgetAppearanceSchema, widgetSettingsSchema } from '@voxpilot/shared';
import { db } from '../client';
import * as s from '../schema';
import { resolveAgentConfig } from '../../engine/agent-runtime';
import { localInsights, type ConversationEntry } from '../../engine/insights';
import { hashSeed, personaFor, scriptedConversation, type Persona } from '../../engine/personas';
import { randomToken } from '../../lib/crypto';
import { bestSentences } from '../../providers/llm/local';
import { getSettings } from '../../services/settings';
import type { FeatureSeedCtx } from './features';

/** Fictional website visitors' opening questions, by page. */
const HOMEPAGE_OPENERS = [
  'Hi, I was browsing your site and had a couple of questions about going solar.',
  'Hello! Is this a real person or a bot?',
  'Hey, I just moved into a new house and I am curious about solar panels.',
  'Hi there, how does the whole solar installation process work?',
  'Hello, I saw your ad and wanted to learn more.',
];
const PRICING_OPENERS = [
  'Hi, I am on your pricing page. How much does a typical system cost?',
  'Hello, do you offer financing or leasing options?',
  'Hi, what does the federal tax credit actually cover?',
  'Quick question about pricing — is there a monthly payment option?',
];

/**
 * Demo data for the website voice widget: two widgets on Leo (inbound receptionist) and ~25
 * conversations over the last 30 days with transcripts, AI insights and keywords.
 * Everything here is fictional.
 */
export async function seedWidgetDemo(ctx: FeatureSeedCtx): Promise<void> {
  const [leo] = await db.select().from(s.agents).where(eq(s.agents.id, ctx.leo.id));
  if (!leo) return;
  const [tenant] = await db.select({ name: s.tenants.name }).from(s.tenants).where(eq(s.tenants.id, ctx.tenantId));
  const tenantName = tenant?.name ?? 'Brightline Solar';
  const cfg = resolveAgentConfig(leo.config);
  const kb = await db.select({ text: s.knowledgeSources.contentText }).from(s.knowledgeSources).where(eq(s.knowledgeSources.tenantId, ctx.tenantId));
  const kbTexts = kb.map((k) => k.text ?? '').filter(Boolean);
  const fact = (q: string) => bestSentences(q, kbTexts, 1)[0] ?? 'Our specialists tailor every system to your home, roof and energy goals.';
  const creditsPerMinute = (await getSettings()).pricing.creditsPerMinute;

  const [homepage] = await db
    .insert(s.widgets)
    .values({
      tenantId: ctx.tenantId,
      agentId: leo.id,
      name: 'Website — Homepage',
      publicKey: `pk_${randomToken(18)}`,
      allowedDomains: ['brightline-solar.example.com', '*.brightline-solar.example.com'],
      appearance: widgetAppearanceSchema.parse({ position: 'bottom-right', primaryColor: '#6D28D9', title: 'Talk to Leo', subtitle: 'Ask anything about going solar — our AI assistant answers instantly.', buttonLabel: 'Talk to us', theme: 'auto' }),
      settings: widgetSettingsSchema.parse({ maxSessionSec: 300, collectContact: false, requireConsent: true, allowTextInput: true, voiceReplies: true }),
      createdBy: ctx.owner.id,
      createdAt: ctx.ago(32),
      updatedAt: ctx.ago(6),
    })
    .returning();
  const [pricing] = await db
    .insert(s.widgets)
    .values({
      tenantId: ctx.tenantId,
      agentId: leo.id,
      name: 'Pricing page',
      publicKey: `pk_${randomToken(18)}`,
      allowedDomains: ['brightline-solar.example.com'],
      appearance: widgetAppearanceSchema.parse({ position: 'bottom-left', primaryColor: '#0E7490', title: 'Questions about pricing?', subtitle: 'Financing, tax credits and quotes — ask our assistant.', buttonLabel: 'Ask about pricing', theme: 'light' }),
      settings: widgetSettingsSchema.parse({ maxSessionSec: 420, collectContact: true, requireConsent: true, allowTextInput: true, voiceReplies: true }),
      createdBy: ctx.team[0]?.id ?? ctx.owner.id,
      createdAt: ctx.ago(25),
      updatedAt: ctx.ago(3),
    })
    .returning();
  if (!homepage || !pricing) return;

  const counts = new Map<string, number>();
  const TOTAL = 25;
  for (let i = 0; i < TOTAL; i++) {
    const seed = hashSeed(`widget-demo-${ctx.tenantId}-${i}`);
    const w = i % 3 === 1 ? pricing : homepage;
    // Website visitors don't ask to be removed from call lists; re-roll those personas.
    let persona: Persona = personaFor(seed, '');
    for (let k = 1; persona.kind === 'dnc' && k < 10; k++) persona = personaFor(seed + k * 7919, '');
    const openers = w === pricing ? PRICING_OPENERS : HOMEPAGE_OPENERS;
    persona.lines[0] = openers[seed % openers.length]!;
    const contact = w === pricing || seed % 5 < 2 ? ctx.contacts[(seed >> 3) % ctx.contacts.length] : undefined;
    const firstName = contact?.firstName || 'there';
    const opening = `Hi${contact ? ` ${firstName}` : ''}! I'm Leo, the AI assistant for ${tenantName}. This conversation is with an AI assistant and may be transcribed. How can I help you today?`;
    const turns = scriptedConversation(persona, { opening, firstName, company: tenantName, inbound: true }, fact);
    let t = 0;
    const conversation: ConversationEntry[] = turns.map((tn, idx) => {
      const e: ConversationEntry = {
        speaker: tn.speaker,
        text: tn.text.replace(/Transferring you now\./, 'A member of our team will follow up with you shortly.'),
        at: Number(t.toFixed(1)),
        ...(tn.action ? { action: tn.action } : {}),
        ...(tn.meta || idx === 0 ? { meta: { ...(tn.meta ?? {}), ...(idx === 0 ? { session: { origin: 'https://brightline-solar.example.com', pageUrl: `https://brightline-solar.example.com/${w === pricing ? 'pricing' : ''}`, visitor: contact ? { name: `${contact.firstName} ${contact.lastName}`.trim(), email: contact.email, phone: contact.phoneE164 } : null, consent: true } } : {}) } } : {}),
      };
      t += Math.max(2, tn.text.split(/\s+/).length / 2.4) + 1.2 + ((seed >> idx) % 3);
      return e;
    });
    const durationSec = Math.round(t + 2);
    const startedAt = ctx.ago(Math.floor((i * 30) / TOTAL), 9 + (seed % 11), (seed >> 2) % 60);
    const endedAt = new Date(startedAt.getTime() + durationSec * 1000);
    const insights = localInsights(conversation, cfg, contact ? `${contact.firstName} ${contact.lastName}`.trim() : 'The visitor');
    const minutes = Math.ceil(durationSec / 60);
    const callId = crypto.randomUUID();
    await db.insert(s.calls).values({
      id: callId,
      tenantId: ctx.tenantId,
      agentId: leo.id,
      agentVersion: leo.publishedVersion,
      contactId: contact?.id ?? null,
      direction: 'inbound',
      channel: 'widget',
      engine: 'pipeline',
      widgetId: w.id,
      provider: 'widget',
      fromNumber: contact?.phoneE164 ?? null,
      status: 'completed',
      disposition: insights.disposition,
      startedAt,
      answeredAt: startedAt,
      endedAt,
      durationSec,
      billableSec: durationSec,
      creditsReserved: 5,
      creditsCharged: minutes * creditsPerMinute,
      recordingEnabled: false,
      recordingConsent: true,
      conversation: conversation as any,
      idempotencyKey: `seed-widget:${callId}`,
      settledAt: endedAt,
      createdAt: startedAt,
      updatedAt: endedAt,
    });
    await db.insert(s.callEvents).values([
      { callId, tenantId: ctx.tenantId, eventType: 'status.in_progress', dedupeKey: `seed-widget:${callId}:0`, occurredAt: startedAt, payload: {} },
      { callId, tenantId: ctx.tenantId, eventType: 'status.completed', dedupeKey: `seed-widget:${callId}:1`, occurredAt: endedAt, payload: { reason: i % 4 === 0 ? 'agent_ended' : 'visitor_ended' } },
    ]);
    let cursor = 0;
    const segments = conversation.map((c) => {
      const dur = Math.max(1.5, c.text.split(/\s+/).length / 2.6);
      const start = c.at ?? cursor;
      cursor = start + dur;
      return { speaker: c.speaker === 'agent' ? 'agent' : 'caller', text: c.text, startSec: start, endSec: Number((start + dur).toFixed(1)) };
    });
    await db.insert(s.transcripts).values({ callId, tenantId: ctx.tenantId, segments, text: segments.map((x) => `${x.speaker === 'agent' ? 'Agent' : 'Caller'}: ${x.text}`).join('\n'), language: 'en-US', source: 'conversation_log', createdAt: endedAt });
    await db.insert(s.callInsights).values({
      callId,
      tenantId: ctx.tenantId,
      summary: insights.summary.replace(/^The visitor/, 'A website visitor'),
      sentiment: insights.sentiment,
      sentimentScore: insights.sentimentScore,
      sentimentSource: insights.sentimentSource,
      leadScore: insights.leadScore,
      leadTemperature: insights.leadTemperature,
      qualified: insights.qualified,
      keywords: insights.keywords,
      extracted: insights.extracted,
      nextAction: insights.nextAction,
      model: insights.model,
      createdAt: endedAt,
    });
    counts.set(w.id, (counts.get(w.id) ?? 0) + 1);
  }
  for (const [id, n] of counts) await db.update(s.widgets).set({ conversationCount: sql`${s.widgets.conversationCount} + ${n}` }).where(eq(s.widgets.id, id));
}
