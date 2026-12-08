import crypto from 'node:crypto';
import bcrypt from 'bcryptjs';
import { eq, inArray, sql } from 'drizzle-orm';
import { agentConfigSchema, complianceSettingsSchema, type AgentConfig } from '@voxpilot/shared';
import { closeDb, db } from '../client';
import { runMigrations } from '../migrate';
import * as s from '../schema';
import { ensureBaseData, SUPER_ADMIN } from './base';
import { AREA_CODES, COMPANIES, FIRST_NAMES, KB_DOCS, LAST_NAMES, OTHER_TENANTS, TAGS } from './demo-content';
import { AGENT_TEMPLATES } from '../../modules/agent-templates';
import { defaultRecordingPolicy } from '../../modules/tenant-defaults';
import { ingestSource } from '../../engine/knowledge';
import { personaFor, scriptedConversation, hashSeed } from '../../engine/personas';
import { localInsights, type ConversationEntry } from '../../engine/insights';
import { bestSentences } from '../../providers/llm/local';
import { encrypt, sha256 } from '../../lib/crypto';
import { seedFeatureDemos, seedPlatformFeatures } from './features';
import { parseNaturalTime } from '../../lib/natural-time';

export const DEMO_USER = { email: process.env.SEED_DEMO_EMAIL || 'demo@voxpilot.test', password: process.env.SEED_DEMO_PASSWORD || 'Demo@1234', name: 'Sarah Mitchell' };
const DEMO_SLUG = 'brightline-solar';

// ---------------------------------------------------------------- deterministic randomness
let seedState = 20261124;
function rnd() {
  seedState |= 0;
  seedState = (seedState + 0x6d2b79f5) | 0;
  let t = Math.imul(seedState ^ (seedState >>> 15), 1 | seedState);
  t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
  return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
}
const int = (a: number, b: number) => a + Math.floor(rnd() * (b - a + 1));
const pick = <T,>(arr: readonly T[]) => arr[Math.floor(rnd() * arr.length)]!;
const chance = (p: number) => rnd() < p;
const DAY = 86_400_000;
const ago = (days: number, hour = int(9, 18), minute = int(0, 59)) => {
  const d = new Date(Date.now() - days * DAY);
  d.setUTCHours(hour, minute, int(0, 59), 0);
  return d > new Date() ? new Date(Date.now() - int(5, 90) * 60_000) : d;
};

function localTimezone() {
  const tz = Intl.DateTimeFormat().resolvedOptions().timeZone || 'UTC';
  return ({ 'Asia/Calcutta': 'Asia/Kolkata', 'Asia/Saigon': 'Asia/Ho_Chi_Minh', 'Europe/Kiev': 'Europe/Kyiv' } as Record<string, string>)[tz] ?? tz;
}

const usedNumbers = new Set<string>();
function demoPhone() {
  for (;;) {
    const n = `+1${pick(AREA_CODES)}55501${String(int(0, 99)).padStart(2, '0')}`;
    if (!usedNumbers.has(n)) {
      usedNumbers.add(n);
      return n;
    }
  }
}

interface Ledger {
  at: Date;
  type: string;
  amount: number;
  description: string;
  key: string;
  ref?: { type: string; id: string };
  expiresAt?: Date | null;
}

async function writeLedger(tenantId: string, entries: Ledger[]) {
  entries.sort((a, b) => a.at.getTime() - b.at.getTime());
  let bal = 0;
  let consumed = 0;
  const rows = entries.map((e) => {
    bal += e.amount;
    if (e.type === 'consume') consumed -= e.amount;
    return { tenantId, type: e.type, amount: e.amount, availableAfter: bal, description: e.description, idempotencyKey: `seed:${tenantId}:${e.key}`, referenceType: e.ref?.type ?? null, referenceId: e.ref?.id ?? null, expiresAt: e.expiresAt ?? null, createdAt: e.at };
  });
  for (let i = 0; i < rows.length; i += 300) await db.insert(s.creditLedger).values(rows.slice(i, i + 300));
  await db.insert(s.creditAccounts).values({ tenantId, available: bal, reserved: 0, lifetimeConsumed: consumed }).onConflictDoUpdate({ target: s.creditAccounts.tenantId, set: { available: bal, reserved: 0, lifetimeConsumed: consumed } });
  return bal;
}

async function makeUser(email: string, name: string, password: string, platformRole: string | null = null) {
  const [u] = await db.insert(s.users).values({ email, name, passwordHash: await bcrypt.hash(password, 10), emailVerifiedAt: new Date(), platformRole, lastLoginAt: ago(int(0, 3)) }).returning();
  return u!;
}

function agentConfig(templateId: string, overrides: Partial<AgentConfig>): AgentConfig {
  const t = AGENT_TEMPLATES.find((x) => x.id === templateId)!;
  return agentConfigSchema.parse({ ...t.config, ...overrides });
}

async function publishVersions(agent: typeof s.agents.$inferSelect, userId: string, versions: { at: Date; notes: string; config: AgentConfig }[]) {
  for (const [i, v] of versions.entries()) {
    await db.insert(s.agentVersions).values({ agentId: agent.id, tenantId: agent.tenantId, version: i + 1, snapshot: { name: agent.name, language: agent.language, timezone: agent.timezone, direction: agent.direction, config: v.config }, notes: v.notes, publishedBy: userId, publishedAt: v.at });
  }
  await db.update(s.agents).set({ status: 'published', publishedVersion: versions.length, hasUnpublishedChanges: false }).where(eq(s.agents.id, agent.id));
}

// ---------------------------------------------------------------- call generation
interface CallGenCtx {
  tenantId: string;
  tenantName: string;
  timezone: string;
  agent: typeof s.agents.$inferSelect;
  agentVersion: number;
  config: AgentConfig;
  kbTexts: string[];
  ledger: Ledger[];
  fromNumber: string;
  creditsPerMinute: number;
}

type Outcome = 'answered' | 'no_answer' | 'busy' | 'voicemail' | 'failed';

async function generateCall(ctx: CallGenCtx, contact: typeof s.contacts.$inferSelect, at: Date, opts: { campaignId?: string; campaignContactId?: string; direction?: 'inbound' | 'outbound'; outcome?: Outcome; isTest?: boolean }) {
  const direction = opts.direction ?? 'outbound';
  const r = rnd();
  const outcome: Outcome = opts.outcome ?? (direction === 'inbound' ? 'answered' : r < 0.7 ? 'answered' : r < 0.85 ? 'no_answer' : r < 0.93 ? 'busy' : r < 0.97 ? 'voicemail' : 'failed');
  const callId = crypto.randomUUID();
  const fact = (q: string) => bestSentences(q, ctx.kbTexts, 1)[0] ?? 'Our specialists tailor every system to your home and goals.';
  const persona = personaFor(hashSeed(callId), '');
  if (direction === 'inbound') persona.lines[0] = pick(['Hi, I saw your ad and had a few questions.', "Hello, I'm calling about getting solar for my house.", 'Hi there, I wanted to ask about your services.']);
  const opening =
    direction === 'inbound'
      ? `Thanks for calling ${ctx.tenantName}, this is ${ctx.agent.name.split(' ')[0]}, your AI assistant. This call may be recorded for quality. How can I help you today?`
      : `Hi ${contact.firstName}, this is ${ctx.agent.name.split(' ')[0]}, an AI assistant calling on behalf of ${ctx.tenantName}. This call may be recorded for quality and training purposes. Do you have a quick minute?`;
  let conversation: ConversationEntry[] = [];
  let duration = 0;
  if (outcome === 'answered') {
    const turns = scriptedConversation(persona, { opening, firstName: contact.firstName || 'there', company: ctx.tenantName, inbound: direction === 'inbound' }, fact);
    let t = 0.8;
    conversation = turns.map((tn) => {
      const e: ConversationEntry = { speaker: tn.speaker, text: tn.text, at: Number(t.toFixed(1)), ...(tn.action ? { action: tn.action } : {}), ...(tn.meta ? { meta: tn.meta } : {}) };
      t += Math.max(1.6, tn.text.split(/\s+/).length / 2.5) + 0.4 + rnd();
      return e;
    });
    duration = Math.round(t + 2);
  } else if (outcome === 'voicemail') duration = int(14, 26);
  const ringing = new Date(at.getTime() + 1500);
  const answeredAt = outcome === 'answered' || outcome === 'voicemail' ? new Date(at.getTime() + int(4, 12) * 1000) : null;
  const endedAt = answeredAt ? new Date(answeredAt.getTime() + duration * 1000) : new Date(at.getTime() + (outcome === 'no_answer' ? 32_000 : 6_000));
  const insights = outcome === 'answered' ? localInsights(conversation, ctx.config, `${contact.firstName} ${contact.lastName}`.trim()) : null;
  const disposition = insights?.disposition ?? (outcome === 'voicemail' ? 'voicemail' : outcome);
  const status = outcome === 'answered' || outcome === 'voicemail' ? 'completed' : outcome;
  const minutes = answeredAt ? Math.ceil(duration / 60) : 0;
  const credits = minutes * ctx.creditsPerMinute;

  await db.insert(s.calls).values({
    id: callId,
    tenantId: ctx.tenantId,
    campaignId: opts.campaignId ?? null,
    campaignContactId: opts.campaignContactId ?? null,
    agentId: ctx.agent.id,
    agentVersion: ctx.agentVersion,
    contactId: contact.id,
    direction,
    isTest: !!opts.isTest,
    provider: 'simulator',
    providerCallId: `SIM${callId.replace(/-/g, '').slice(0, 24)}`,
    fromNumber: direction === 'inbound' ? contact.phoneE164 : ctx.fromNumber,
    toNumber: direction === 'inbound' ? ctx.fromNumber : contact.phoneE164,
    status,
    disposition,
    failureCode: outcome === 'failed' ? '32005' : outcome === 'busy' ? 'busy' : outcome === 'no_answer' ? 'no-answer' : null,
    failureReason: outcome === 'failed' ? 'Carrier rejected the call (simulated)' : outcome === 'busy' ? 'Line busy' : outcome === 'no_answer' ? 'No answer after 30 seconds' : null,
    startedAt: at,
    answeredAt,
    endedAt,
    durationSec: duration,
    billableSec: answeredAt ? duration : 0,
    creditsReserved: 5,
    creditsCharged: credits,
    recordingEnabled: true,
    recordingConsent: !!answeredAt,
    conversation,
    idempotencyKey: `seed:${callId}`,
    settledAt: endedAt,
    createdAt: at,
    updatedAt: endedAt,
  });
  const events = [
    { eventType: 'status.initiated', occurredAt: at },
    { eventType: 'status.ringing', occurredAt: ringing },
    ...(answeredAt ? [{ eventType: 'status.in_progress', occurredAt: answeredAt }] : []),
    { eventType: `status.${status}`, occurredAt: endedAt },
  ];
  await db.insert(s.callEvents).values(events.map((e, i) => ({ callId, tenantId: ctx.tenantId, eventType: e.eventType, dedupeKey: `seed:${callId}:${i}`, occurredAt: e.occurredAt, payload: {} })));
  if (insights && conversation.length) {
    let t = 0;
    const segments = conversation.map((c) => {
      const dur = Math.max(1.5, c.text.split(/\s+/).length / 2.6);
      const start = c.at ?? t;
      t = start + dur;
      return { speaker: c.speaker, text: c.text, startSec: start, endSec: Number((start + dur).toFixed(1)) };
    });
    await db.insert(s.transcripts).values({ callId, tenantId: ctx.tenantId, segments, text: segments.map((x) => `${x.speaker === 'agent' ? 'Agent' : 'Caller'}: ${x.text}`).join('\n'), language: 'en-US', source: 'simulator', createdAt: endedAt });
    await db.insert(s.callInsights).values({ callId, tenantId: ctx.tenantId, summary: insights.summary, sentiment: insights.sentiment, sentimentScore: insights.sentimentScore, sentimentSource: insights.sentimentSource, leadScore: insights.leadScore, leadTemperature: insights.leadTemperature, qualified: insights.qualified, keywords: insights.keywords, extracted: insights.extracted, nextAction: insights.nextAction, model: insights.model, createdAt: endedAt });
    await db.insert(s.recordings).values({ callId, tenantId: ctx.tenantId, storageKey: `tenants/${ctx.tenantId}/recordings/${callId}.wav`, source: 'simulator', durationSec: duration, mimeType: 'audio/wav', retentionUntil: new Date(endedAt.getTime() + 90 * DAY), createdAt: endedAt });
  }
  if (credits > 0) ctx.ledger.push({ at: endedAt, type: 'consume', amount: -credits, description: `Call ${minutes} min (${Math.floor(duration / 60)}m ${duration % 60}s) to ${contact.phoneE164}`, key: `call:${callId}`, ref: { type: 'call', id: callId } });

  // CRM side-effects
  const stageRank: Record<string, number> = { new: 0, contacted: 1, lost: 1, qualified: 2, appointment: 3, converted: 4 };
  const patch: Partial<typeof s.contacts.$inferInsert> = { lastCalledAt: endedAt };
  if (insights) {
    patch.leadScore = insights.leadScore;
    patch.leadTemperature = insights.leadTemperature;
    const target = disposition === 'appointment_booked' ? 'appointment' : insights.qualified ? 'qualified' : ['not_interested', 'do_not_call'].includes(disposition) ? 'lost' : 'contacted';
    if ((stageRank[target] ?? 0) >= (stageRank[contact.leadStage] ?? 0) || target === 'lost') patch.leadStage = target;
  } else if (contact.leadStage === 'new') patch.leadStage = 'contacted';
  if (disposition === 'do_not_call') {
    patch.consentStatus = 'revoked';
    await db.insert(s.suppressionEntries).values({ tenantId: ctx.tenantId, phoneE164: contact.phoneE164, reason: 'Requested during call', source: 'call_outcome', createdAt: endedAt }).onConflictDoNothing();
  }
  if (disposition === 'appointment_booked') {
    const when = (conversation.find((c) => c.action === 'book_appointment')?.meta?.when as string) ?? 'tomorrow 10am';
    const startsAt = parseNaturalTime(when, ctx.timezone, endedAt);
    const past = startsAt < new Date();
    const apptStatus = past ? pick(['completed', 'completed', 'completed', 'no_show', 'cancelled'] as const) : 'scheduled';
    await db.insert(s.appointments).values({ tenantId: ctx.tenantId, contactId: contact.id, callId, campaignId: opts.campaignId ?? null, title: `Solar consultation — ${contact.firstName} ${contact.lastName}`, startsAt, durationMin: 30, status: apptStatus, notes: insights?.summary ?? '', createdAt: endedAt });
    if (apptStatus === 'completed' && chance(0.6)) patch.leadStage = 'converted';
  }
  if (disposition === 'callback_requested' || disposition === 'escalated') {
    const when = (conversation.find((c) => c.action === 'callback')?.meta?.when as string) ?? 'tomorrow';
    const due = parseNaturalTime(when, ctx.timezone, endedAt);
    await db.insert(s.tasks).values({ tenantId: ctx.tenantId, contactId: contact.id, callId, type: disposition === 'escalated' ? 'follow_up' : 'callback', title: disposition === 'escalated' ? `Personal follow-up: ${contact.firstName} asked for a team member` : `Call back ${contact.firstName} ${contact.lastName}`, dueAt: due, status: due < new Date(Date.now() - DAY) ? 'done' : 'open', source: 'call_outcome', dedupeKey: `call-task:${callId}`, createdAt: endedAt });
  }
  await db.update(s.contacts).set(patch).where(eq(s.contacts.id, contact.id));
  Object.assign(contact, patch);
  return { callId, outcome, disposition, answered: !!answeredAt && outcome === 'answered', endedAt, qualified: insights?.qualified ?? false };
}

async function seedCampaignHistory(ctx: CallGenCtx, campaignId: string, recipients: (typeof s.contacts.$inferSelect)[], processed: number, dayRange: [number, number], retry = true) {
  for (const [i, contact] of recipients.entries()) {
    const [cc] = await db.insert(s.campaignContacts).values({ campaignId, tenantId: ctx.tenantId, contactId: contact.id, status: 'pending', createdAt: ago(dayRange[0] + 1) }).returning();
    if (i >= processed) continue;
    const blocked = (await db.select({ id: s.suppressionEntries.id }).from(s.suppressionEntries).where(sql`${s.suppressionEntries.tenantId} = ${ctx.tenantId} and ${s.suppressionEntries.phoneE164} = ${contact.phoneE164}`)).length > 0;
    if (blocked || contact.consentStatus !== 'granted') {
      await db.update(s.campaignContacts).set({ status: 'skipped', skipReason: blocked ? 'Number is on the do-not-call list' : 'Consent is missing or unknown' }).where(eq(s.campaignContacts.id, cc!.id));
      continue;
    }
    const day = int(dayRange[1], dayRange[0]);
    let at = ago(day);
    let attempts = 0;
    let last: Awaited<ReturnType<typeof generateCall>> | null = null;
    while (attempts < (retry ? 3 : 1)) {
      attempts++;
      last = await generateCall(ctx, contact, at, { campaignId, campaignContactId: cc!.id });
      if (last.answered || last.outcome === 'failed' || !['no_answer', 'busy', 'voicemail'].includes(last.outcome) || !chance(0.75)) break;
      at = new Date(at.getTime() + int(2, 26) * 3600_000);
      if (at > new Date()) break;
    }
    await db
      .update(s.campaignContacts)
      .set({ status: last!.answered ? 'completed' : 'failed', attempts, lastCallId: last!.callId, lastOutcome: last!.disposition, updatedAt: last!.endedAt })
      .where(eq(s.campaignContacts.id, cc!.id));
  }
}

async function createContacts(tenantId: string, count: number, minAgeDays: number, maxAgeDays: number, ownerId: string | null) {
  const rows: (typeof s.contacts.$inferInsert)[] = [];
  for (let i = 0; i < count; i++) {
    const first = pick(FIRST_NAMES);
    const last = pick(LAST_NAMES);
    const r = rnd();
    const consent = r < 0.84 ? 'granted' : r < 0.95 ? 'unknown' : 'denied';
    const createdAt = ago(int(minAgeDays, maxAgeDays));
    rows.push({
      tenantId,
      firstName: first,
      lastName: last,
      phoneE164: demoPhone(),
      email: chance(0.85) ? `${first}.${last}${int(1, 99)}@example.com`.toLowerCase() : null,
      company: chance(0.25) ? pick(COMPANIES) : null,
      tags: [...new Set([pick(TAGS), ...(chance(0.5) ? [pick(TAGS)] : [])])],
      country: 'US',
      consentStatus: consent,
      consentSource: consent === 'granted' ? pick(['Website form opt-in', 'Facebook lead form', 'Webinar registration', 'Referral (verbal consent recorded)']) : null,
      consentPurpose: consent === 'granted' ? 'Solar consultation follow-up calls' : null,
      consentAt: consent === 'granted' ? createdAt : null,
      customFields: chance(0.6) ? { monthly_bill: `$${int(90, 420)}`, roof_type: pick(['Asphalt shingle', 'Tile', 'Metal', 'Flat']) } : {},
      ownerId,
      createdAt,
      updatedAt: createdAt,
    });
  }
  const out: (typeof s.contacts.$inferSelect)[] = [];
  for (let i = 0; i < rows.length; i += 200) out.push(...(await db.insert(s.contacts).values(rows.slice(i, i + 200)).returning()));
  return out;
}

// ---------------------------------------------------------------- main demo workspace
async function seedDemoWorkspace(plansBySlug: Map<string, typeof s.plans.$inferSelect>) {
  const tz = localTimezone();
  const owner = await makeUser(DEMO_USER.email, DEMO_USER.name, DEMO_USER.password);
  const team = [
    await makeUser('maya.chen@voxpilot.test', 'Maya Chen', DEMO_USER.password),
    await makeUser('raj.patel@voxpilot.test', 'Raj Patel', DEMO_USER.password),
    await makeUser('lena.fischer@voxpilot.test', 'Lena Fischer', DEMO_USER.password),
  ];
  const growth = plansBySlug.get('growth')!;
  const [tenant] = await db
    .insert(s.tenants)
    .values({
      name: 'Brightline Solar',
      slug: DEMO_SLUG,
      timezone: tz,
      country: 'US',
      industry: 'Solar Energy',
      website: 'https://brightline-solar.example.com',
      status: 'active',
      planId: growth.id,
      lowCreditThreshold: 200,
      compliance: complianceSettingsSchema.parse({ allowedCountries: ['US', 'CA'], callingHoursStart: '07:00', callingHoursEnd: '22:00', requireConsent: true, aiDisclosureEnabled: true, aiDisclosureMessage: 'This call is being made by an AI assistant on behalf of {{company}}.', dncListReviewed: true, acknowledgedTerms: true, acknowledgedAt: ago(74).toISOString() }),
      recordingPolicy: defaultRecordingPolicy(),
      createdAt: ago(75),
    })
    .returning();
  const tid = tenant!.id;
  await db.insert(s.tenantMembers).values([
    { tenantId: tid, userId: owner.id, role: 'owner', createdAt: ago(75) },
    { tenantId: tid, userId: team[0]!.id, role: 'admin', createdAt: ago(70) },
    { tenantId: tid, userId: team[1]!.id, role: 'campaign_manager', createdAt: ago(60) },
    { tenantId: tid, userId: team[2]!.id, role: 'analyst', createdAt: ago(40) },
  ]);
  await db.insert(s.invitations).values({ tenantId: tid, email: 'jordan.lee@brightline-solar.example.com', role: 'agent_builder', tokenHash: sha256(crypto.randomUUID()), invitedBy: owner.id, expiresAt: new Date(Date.now() + 5 * DAY) });

  // Phone numbers (simulator) — tenant numbers and platform pool.
  const [mainLine] = await db.insert(s.phoneNumbers).values({ provider: 'simulator', numberE164: '+14155550100', friendlyName: 'Main Line — San Francisco', country: 'US', status: 'assigned', tenantId: tid, monthlyCostMinor: 115, assignedAt: ago(74), providerRef: 'SIMPN14155550100', businessHours: { enabled: true, start: '08:00', end: '18:00', weekdays: [1, 2, 3, 4, 5], timezone: tz }, afterHoursMessage: 'Thanks for calling Brightline Solar. Our office is closed — please call back between 8am and 6pm.', createdAt: ago(74) }).returning();
  const [outLine] = await db.insert(s.phoneNumbers).values({ provider: 'simulator', numberE164: '+15125550140', friendlyName: 'Outbound — Austin', country: 'US', status: 'assigned', tenantId: tid, monthlyCostMinor: 115, assignedAt: ago(60), providerRef: 'SIMPN15125550140', createdAt: ago(60) }).returning();
  await db.insert(s.phoneNumbers).values([
    { provider: 'simulator', numberE164: '+12125550170', friendlyName: 'Pool — New York', country: 'US', status: 'available', monthlyCostMinor: 115 },
    { provider: 'simulator', numberE164: '+13055550181', friendlyName: 'Pool — Miami', country: 'US', status: 'available', monthlyCostMinor: 115 },
    { provider: 'simulator', numberE164: '+13125550192', friendlyName: 'Pool — Chicago', country: 'US', status: 'available', monthlyCostMinor: 115 },
  ]);

  // Knowledge base (indexed for real, with the embedding pipeline).
  const kbIds: string[] = [];
  for (const [i, doc] of KB_DOCS.entries()) {
    const [src] = await db.insert(s.knowledgeSources).values({ tenantId: tid, type: 'text', name: doc.name, contentText: doc.content, sizeBytes: Buffer.byteLength(doc.content), mimeType: 'text/plain', createdBy: owner.id, createdAt: ago(72 - i) }).returning();
    await ingestSource(src!.id);
    kbIds.push(src!.id);
  }

  // Agents
  const avaV1 = agentConfig('lead-qualifier', { voice: { provider: 'simulator', voiceId: 'demo-aria', voiceName: 'Aria', model: 'eleven_turbo_v2_5', stability: 0.5, similarityBoost: 0.75, style: 0.25, speed: 1 }, knowledgeSourceIds: kbIds, systemPrompt: AGENT_TEMPLATES[0]!.config.systemPrompt + '\n- We sell residential solar systems with $0-down financing.' });
  const avaV2 = agentConfigSchema.parse({ ...avaV1, greeting: 'Hi {{first_name}}, this is Ava from {{company}}. You recently asked about lowering your energy bill with solar — do you have two minutes?', qualification: { criteria: ['whether they own their home', 'their average monthly electric bill', 'their roof type and age', 'when they would like to go solar'], hotThreshold: 75, warmThreshold: 45 } });
  const [ava] = await db.insert(s.agents).values({ tenantId: tid, name: 'Ava — Solar Lead Qualifier', description: 'Calls new solar leads, qualifies homeownership, bill size and timeline, and books consultations.', language: 'en-US', timezone: tz, direction: 'outbound', config: avaV2, createdBy: owner.id, createdAt: ago(70) }).returning();
  await publishVersions(ava!, owner.id, [
    { at: ago(68), notes: 'Initial launch', config: avaV1 },
    { at: ago(8), notes: 'Sharper greeting and homeowner qualification criteria', config: avaV2 },
  ]);
  const leoCfg = agentConfig('support-receptionist', { voice: { provider: 'simulator', voiceId: 'demo-marcus', voiceName: 'Marcus', model: 'eleven_turbo_v2_5', stability: 0.55, similarityBoost: 0.7, style: 0.1, speed: 1 }, knowledgeSourceIds: kbIds, tools: ['transfer_to_human', 'schedule_callback', 'book_appointment'] });
  const [leo] = await db.insert(s.agents).values({ tenantId: tid, name: 'Leo — Inbound Receptionist', description: 'Answers the main line 24/7, answers FAQs from the knowledge base and books consultations.', language: 'en-US', timezone: tz, direction: 'inbound', config: leoCfg, createdBy: team[0]!.id, createdAt: ago(55) }).returning();
  await publishVersions(leo!, team[0]!.id, [{ at: ago(54), notes: 'Inbound receptionist v1', config: leoCfg }]);
  await db.update(s.phoneNumbers).set({ inboundAgentId: leo!.id }).where(eq(s.phoneNumbers.id, mainLine!.id));
  const noraCfg = agentConfig('appointment-setter', { voice: { provider: 'simulator', voiceId: 'demo-sofia', voiceName: 'Sofia', model: 'eleven_turbo_v2_5', stability: 0.5, similarityBoost: 0.75, style: 0.2, speed: 1.05 }, knowledgeSourceIds: [kbIds[2]!] });
  await db.insert(s.agents).values({ tenantId: tid, name: 'Nora — Appointment Confirmations', description: 'Confirms upcoming site surveys the day before and handles reschedules.', language: 'en-US', timezone: tz, direction: 'outbound', config: noraCfg, createdBy: team[1]!.id, createdAt: ago(3) });

  // Contacts
  const contacts = await createContacts(tid, 180, 31, 72, owner.id);
  for (const c of contacts.slice(0, 5)) {
    await db.insert(s.suppressionEntries).values({ tenantId: tid, phoneE164: c.phoneE164, reason: pick(['Customer requested no calls', 'National DNC registry match', 'Existing customer — do not market']), source: 'manual', createdBy: owner.id, createdAt: ago(int(5, 60)) });
    await db.update(s.contacts).set({ consentStatus: 'revoked' }).where(eq(s.contacts.id, c.id));
    c.consentStatus = 'revoked';
  }
  await db.insert(s.contactImports).values({ tenantId: tid, fileName: 'website-leads-october.csv', status: 'completed', mapping: { phone: 'Phone', firstName: 'First Name', lastName: 'Last Name', email: 'Email', consent: 'Opt In' }, totals: { rows: 128, valid: 121, created: 112, updated: 0, duplicates: 9, invalid: 7, suppressed: 2, consentUnknown: 14 }, issues: [{ row: 14, reason: 'Phone number is not valid for its country', value: '555-0199' }, { row: 37, reason: 'Duplicate phone within file', value: '+14155550142' }], createdBy: owner.id, createdAt: ago(45) });

  const ledger: Ledger[] = [
    { at: ago(75, 10), type: 'grant', amount: 100, description: 'Welcome trial credits', key: 'trial' },
    { at: ago(72, 10), type: 'grant', amount: growth.includedCredits, description: 'Growth plan included credits', key: 'plan-1' },
    { at: ago(42, 10), type: 'grant', amount: growth.includedCredits, description: 'Growth renewal credits', key: 'plan-2' },
    { at: ago(12, 10), type: 'grant', amount: growth.includedCredits, description: 'Growth renewal credits', key: 'plan-3' },
  ];
  // Billing history
  const [proPack] = await db.select().from(s.creditPackages).where(eq(s.creditPackages.name, 'Pro Pack'));
  const payRows = [
    { at: ago(72), kind: 'subscription', amount: 4900, description: 'VoxPilot Growth plan (monthly)', planId: growth.id },
    { at: ago(42), kind: 'subscription', amount: 4900, description: 'VoxPilot Growth renewal', planId: growth.id },
    { at: ago(20), kind: 'credits', amount: proPack!.price, description: `${proPack!.name} — ${proPack!.credits.toLocaleString()} credits + ${proPack!.bonusCredits} bonus`, packageId: proPack!.id, creditsGranted: proPack!.credits + proPack!.bonusCredits },
    { at: ago(12), kind: 'subscription', amount: 4900, description: 'VoxPilot Growth renewal', planId: growth.id },
  ];
  for (const [i, p] of payRows.entries()) {
    const [pay] = await db
      .insert(s.payments)
      .values({ tenantId: tid, kind: p.kind, provider: 'sandbox', providerRef: `sbx_pay_${i}${crypto.randomBytes(4).toString('hex')}`, checkoutRef: `sbx_seed_${i}`, amount: p.amount, currency: 'USD', status: 'paid', description: p.description, planId: (p as any).planId ?? null, packageId: (p as any).packageId ?? null, interval: p.kind === 'subscription' ? 'month' : null, creditsGranted: (p as any).creditsGranted ?? 0, invoiceNumber: `VP-${p.at.toISOString().slice(0, 7).replace('-', '')}-${crypto.randomBytes(3).toString('hex').toUpperCase()}`, idempotencyKey: `seed:pay:${tid}:${i}`, paidAt: p.at, createdBy: owner.id, createdAt: p.at })
      .returning();
    if (p.kind === 'credits') {
      ledger.push({ at: p.at, type: 'purchase', amount: proPack!.credits, description: `Purchased ${proPack!.name}`, key: `pay-${i}`, ref: { type: 'payment', id: pay!.id } });
      ledger.push({ at: p.at, type: 'grant', amount: proPack!.bonusCredits, description: `Bonus credits (${proPack!.name})`, key: `pay-bonus-${i}`, ref: { type: 'payment', id: pay!.id }, expiresAt: new Date(p.at.getTime() + 90 * DAY) });
    }
  }
  await db.insert(s.subscriptions).values({ tenantId: tid, planId: growth.id, provider: 'sandbox', providerRef: 'sbx_sub_demo_brightline', status: 'active', interval: 'month', currentPeriodStart: ago(12, 10), currentPeriodEnd: new Date(ago(12, 10).getTime() + 30 * DAY), createdAt: ago(72) });
  for (const [m, n] of [
    [mainLine!, 74],
    [outLine!, 60],
  ] as const) {
    for (let k = n; k > 0; k -= 30) ledger.push({ at: ago(k, 0, 5), type: 'consume', amount: -50, description: `Phone number rental ${m.numberE164}`, key: `rental:${m.id}:${k}`, ref: { type: 'phone_number', id: m.id } });
  }

  const ctxBase = { tenantId: tid, tenantName: 'Brightline Solar', timezone: tz, kbTexts: KB_DOCS.map((d) => d.content), ledger, creditsPerMinute: 1 };
  const avaCtx1: CallGenCtx = { ...ctxBase, agent: ava!, agentVersion: 1, config: avaV1, fromNumber: outLine!.numberE164 };
  const avaCtx2: CallGenCtx = { ...ctxBase, agent: ava!, agentVersion: 2, config: avaV2, fromNumber: outLine!.numberE164 };

  const schedule = (weekdays = [0, 1, 2, 3, 4, 5, 6]) => ({ startAt: null, endAt: null, weekdays, windowStart: '07:00', windowEnd: '22:00' });
  const retry = { maxAttempts: 3, retryDelayMinutes: 120, backoffMultiplier: 2, retryOn: ['no_answer', 'busy', 'voicemail'] };
  const mk = async (values: Partial<typeof s.campaigns.$inferInsert>) => (await db.insert(s.campaigns).values({ tenantId: tid, agentId: ava!.id, timezone: tz, retry, maxCallDurationSec: 300, recordingEnabled: true, createdBy: owner.id, ...values } as typeof s.campaigns.$inferInsert).returning())[0]!;
  const shuffled = [...contacts].sort(() => rnd() - 0.5);

  const c1 = await mk({ name: 'Q4 Homeowner Solar Outreach', description: 'Outbound qualification for homeowners who requested a savings estimate.', goal: 'lead_qualification', status: 'completed', agentVersion: 1, phoneNumberId: outLine!.id, schedule: schedule([1, 2, 3, 4, 5]), maxConcurrent: 5, startedAt: ago(30), completedAt: ago(16), createdAt: ago(31) });
  await seedCampaignHistory(avaCtx1, c1.id, shuffled.slice(0, 80), 80, [30, 16]);
  const c3 = await mk({ name: 'Spring Referral Reactivation', description: 'Re-engage referral leads that went quiet.', goal: 'appointment_setting', status: 'paused', pauseReason: 'Paused manually', agentVersion: 1, phoneNumberId: outLine!.id, schedule: schedule([1, 2, 3, 4, 5]), maxConcurrent: 3, startedAt: ago(14), createdAt: ago(15) });
  await seedCampaignHistory(avaCtx1, c3.id, shuffled.slice(80, 112), 20, [14, 9]);
  const c2 = await mk({ name: 'Website Leads — Fast Follow-up', description: 'Calls new website leads within minutes of sign-up. Running live with the call simulator.', goal: 'lead_qualification', status: 'running', agentVersion: 2, phoneNumberId: outLine!.id, schedule: schedule(), maxConcurrent: 3, startedAt: ago(6), createdAt: ago(7) });
  await seedCampaignHistory(avaCtx2, c2.id, shuffled.slice(112, 170), 34, [6, 0]);
  const c4 = await mk({ name: 'Webinar Attendee Follow-up', description: 'Follow up with attendees of the "Going Solar in 2026" webinar.', goal: 'appointment_setting', status: 'scheduled', agentVersion: 2, phoneNumberId: outLine!.id, schedule: { ...schedule([1, 2, 3, 4, 5]), startAt: new Date(Date.now() + 3 * DAY).toISOString() }, maxConcurrent: 4, createdAt: ago(1) });
  for (const c of contacts.filter((x) => x.tags.includes('webinar')).slice(0, 25)) await db.insert(s.campaignContacts).values({ campaignId: c4.id, tenantId: tid, contactId: c.id }).onConflictDoNothing();
  const c5 = await mk({ name: 'Commercial Rooftop Pilot', description: 'Pilot outreach to small business owners for commercial rooftop systems.', goal: 'sales', status: 'draft', phoneNumberId: outLine!.id, schedule: schedule([1, 2, 3, 4, 5]), maxConcurrent: 2, createdAt: ago(0) });
  for (const c of contacts.filter((x) => x.company).slice(0, 10)) await db.insert(s.campaignContacts).values({ campaignId: c5.id, tenantId: tid, contactId: c.id }).onConflictDoNothing();
  const evts = [
    [c1, 'created', 'Campaign created with 80 recipients', 31],
    [c1, 'started', 'Launched with agent v1 — 72 eligible recipients', 30],
    [c1, 'completed', 'All contacts reached a final state. Campaign completed.', 16],
    [c3, 'created', 'Campaign created with 32 recipients', 15],
    [c3, 'started', 'Launched with agent v1 — 29 eligible recipients', 14],
    [c3, 'paused', 'Paused manually. No new calls will be placed; in-progress calls finish normally.', 9],
    [c2, 'created', 'Campaign created with 58 recipients', 7],
    [c2, 'started', 'Launched with agent v2 — 51 eligible recipients', 6],
    [c4, 'created', 'Campaign created with 25 recipients', 1],
    [c4, 'scheduled', 'Scheduled to start in 3 days', 1],
    [c5, 'created', 'Campaign created with 10 recipients', 0],
  ] as const;
  for (const [c, type, message, d] of evts) await db.insert(s.campaignEvents).values({ campaignId: c.id, tenantId: tid, type, message, actorId: owner.id, createdAt: ago(d, 9) });

  // Inbound calls on the main line
  const leoCtx: CallGenCtx = { ...ctxBase, agent: leo!, agentVersion: 1, config: leoCfg, fromNumber: mainLine!.numberE164 };
  for (let i = 0; i < 42; i++) await generateCall(leoCtx, pick(contacts), ago(int(0, 29)), { direction: 'inbound' });
  // A couple of agent test calls
  await generateCall(avaCtx2, contacts[contacts.length - 1]!, ago(8, 11), { isTest: true, outcome: 'answered' });

  const balance = await writeLedger(tid, ledger);

  // Workflows with history
  const wfDefs = [
    { name: 'Hot lead → follow-up task', description: 'Creates a same-day follow-up task and tags the contact when a lead scores hot.', trigger: 'lead.qualified', definition: { match: 'all', conditions: [{ field: 'insights.leadTemperature', op: 'eq', value: 'hot' }], actions: [{ type: 'create_task', config: { title: 'Call {{name}} — hot lead', dueInHours: 4, taskType: 'follow_up' } }, { type: 'add_tag', config: { tag: 'hot-lead' } }] } },
    { name: 'Appointment booked → tag & stage', description: 'Moves the lead to the Appointment stage and tags it for the sales team.', trigger: 'appointment.booked', definition: { match: 'all', conditions: [], actions: [{ type: 'add_tag', config: { tag: 'consult-booked' } }] } },
    { name: 'Negative sentiment → manager review', description: 'Flags unhappy callers for a personal callback from a manager.', trigger: 'call.completed', definition: { match: 'any', conditions: [{ field: 'insights.sentiment', op: 'eq', value: 'negative' }, { field: 'call.disposition', op: 'eq', value: 'escalated' }], actions: [{ type: 'create_task', config: { title: 'Manager review: {{name}}', dueInHours: 24, taskType: 'review' } }] } },
  ];
  for (const w of wfDefs) {
    const [wf] = await db.insert(s.workflows).values({ tenantId: tid, name: w.name, description: w.description, trigger: w.trigger, definition: w.definition, createdBy: owner.id, createdAt: ago(25) }).returning();
    await db.insert(s.workflowVersions).values({ workflowId: wf!.id, version: 1, definition: { trigger: w.trigger, ...w.definition }, createdAt: ago(25) });
    for (let i = 0; i < int(6, 14); i++) {
      const okRun = chance(0.88);
      await db.insert(s.workflowRuns).values({ workflowId: wf!.id, tenantId: tid, workflowVersion: 1, eventId: crypto.randomUUID(), status: okRun ? (chance(0.8) ? 'succeeded' : 'skipped') : 'failed', input: { call: { disposition: 'qualified' } }, output: { actions: w.definition.actions.map((a) => ({ type: a.type })) }, error: okRun ? null : 'Contact was archived before the action ran', createdAt: ago(int(0, 20)), finishedAt: ago(int(0, 20)) });
    }
  }

  // Integrations: webhook endpoint (inactive until the customer sets a real URL), delivery history, API key
  const [ep] = await db.insert(s.webhookEndpoints).values({ tenantId: tid, url: 'https://crm.brightline-solar.example.com/hooks/voxpilot', description: 'CRM sync (disabled in demo — set your own URL)', encryptedSecret: encrypt(`whsec_${crypto.randomBytes(18).toString('base64url')}`), enabledEvents: ['call.completed', 'lead.qualified', 'appointment.booked', 'campaign.completed'], isActive: false, createdAt: ago(30) }).returning();
  for (let i = 0; i < 18; i++) {
    const evType = pick(['call.completed', 'lead.qualified', 'appointment.booked'] as const);
    const okD = chance(0.85);
    const evId = crypto.randomUUID();
    await db.insert(s.webhookDeliveries).values({ tenantId: tid, endpointId: ep!.id, eventId: evId, eventType: evType, payload: { id: evId, type: evType, version: '2026-11-01', data: { sample: true } }, dedupeKey: `seed:${evId}`, status: okD ? 'succeeded' : 'failed', attemptCount: okD ? 1 : 6, responseStatus: okD ? 200 : 503, responseBody: okD ? '{"ok":true}' : 'Service Unavailable', error: okD ? null : 'Endpoint responded with HTTP 503', createdAt: ago(int(1, 28)), lastAttemptAt: ago(int(1, 28)) });
  }
  const demoKey = `vp_live_${crypto.randomBytes(22).toString('base64url')}`;
  await db.insert(s.apiKeys).values({ tenantId: tid, name: 'Zapier — lead sync', prefix: demoKey.slice(0, 14), keyHash: sha256(demoKey), scopes: ['contacts:read', 'contacts:write', 'calls:read'], expiresAt: new Date(Date.now() + 300 * DAY), lastUsedAt: ago(1), createdBy: owner.id, createdAt: ago(28) });

  // Notifications & audit trail
  await db.insert(s.notifications).values([
    { tenantId: tid, type: 'campaign_completed', level: 'success', title: 'Campaign "Q4 Homeowner Solar Outreach" completed', body: 'Open the campaign to review results and analytics.', link: `/app/campaigns/${c1.id}`, createdAt: ago(16), readAt: ago(15) },
    { tenantId: tid, type: 'payment', level: 'success', title: 'Payment received', body: '2,100 credits were added to your balance.', link: '/app/billing', createdAt: ago(20), readAt: ago(19) },
    { tenantId: tid, type: 'knowledge', level: 'info', title: 'Knowledge base indexed', body: '3 sources are ready and attached to Ava and Leo.', link: '/app/knowledge', createdAt: ago(70) },
    { tenantId: tid, type: 'lead', level: 'success', title: 'New hot leads this week', body: 'Ava qualified several hot leads from the website follow-up campaign.', link: '/app/leads', createdAt: ago(0, new Date().getUTCHours(), 0) },
  ]);
  const auditRows = [
    ['auth.login', 'user', owner.id, 0],
    ['agents.published', 'agent', ava!.id, 8],
    ['campaigns.started', 'campaign', c2.id, 6],
    ['campaigns.paused', 'campaign', c3.id, 9],
    ['contacts.imported', 'contact_import', null, 45],
    ['integrations.api_key_created', 'api_key', null, 28],
    ['tenant.compliance_updated', 'tenant', tid, 74],
    ['members.invited', 'invitation', null, 2],
    ['calls.recording_accessed', 'recording', null, 3],
  ] as const;
  for (const [action, type, id, d] of auditRows) await db.insert(s.auditLogs).values({ actorId: owner.id, actorEmail: owner.email, tenantId: tid, action, targetType: type, targetId: id, metadata: {}, ip: '127.0.0.1', createdAt: ago(d) });

  await seedFeatureDemos({ tenantId: tid, timezone: tz, owner, team, ava: ava!, leo: leo!, contacts, mainLine: mainLine!, ago });

  return { tenantId: tid, balance, apiKey: demoKey, owner, team };
}

// ---------------------------------------------------------------- extra tenants (for Super Admin views)
async function seedOtherTenants(plansBySlug: Map<string, typeof s.plans.$inferSelect>) {
  for (const def of OTHER_TENANTS) {
    const plan = plansBySlug.get(def.plan)!;
    const owner = await makeUser(def.owner.email, def.owner.name, DEMO_USER.password);
    const created = ago(int(40, 90));
    const [t] = await db
      .insert(s.tenants)
      .values({ name: def.name, slug: def.slug, timezone: 'America/New_York', country: 'US', industry: def.industry, status: def.status, planId: plan.id, compliance: complianceSettingsSchema.parse({ allowedCountries: ['US'], acknowledgedTerms: true, dncListReviewed: true }), recordingPolicy: defaultRecordingPolicy(), trialEndsAt: def.status === 'trial' ? new Date(Date.now() + 9 * DAY) : null, createdAt: created })
      .returning();
    await db.insert(s.tenantMembers).values({ tenantId: t!.id, userId: owner.id, role: 'owner', createdAt: created });
    const cfg = agentConfig('lead-qualifier', { voice: { provider: 'simulator', voiceId: 'demo-marcus', voiceName: 'Marcus', model: 'eleven_turbo_v2_5', stability: 0.5, similarityBoost: 0.75, style: 0.2, speed: 1 } });
    const [agent] = await db.insert(s.agents).values({ tenantId: t!.id, name: def.agent, language: 'en-US', direction: 'outbound', config: cfg, createdBy: owner.id, createdAt: created }).returning();
    await publishVersions(agent!, owner.id, [{ at: created, notes: 'Launch', config: cfg }]);
    const contacts = await createContacts(t!.id, Math.max(15, Math.round(def.calls * 0.6)), 31, 39, owner.id);
    const ledger: Ledger[] = [{ at: created, type: 'grant', amount: plan.includedCredits || 100, description: `${plan.name} plan included credits`, key: 'plan' }];
    const [camp] = await db.insert(s.campaigns).values({ tenantId: t!.id, name: `${def.industry} outreach`, goal: 'lead_qualification', agentId: agent!.id, agentVersion: 1, status: def.status === 'suspended' ? 'paused' : 'completed', pauseReason: def.status === 'suspended' ? 'Workspace suspended by platform' : null, schedule: { weekdays: [1, 2, 3, 4, 5], windowStart: '09:00', windowEnd: '18:00' }, retry: { maxAttempts: 2, retryDelayMinutes: 60, backoffMultiplier: 1, retryOn: ['no_answer'] }, createdBy: owner.id, startedAt: created, createdAt: created }).returning();
    const ctx: CallGenCtx = { tenantId: t!.id, tenantName: def.name, timezone: 'America/New_York', agent: agent!, agentVersion: 1, config: cfg, kbTexts: KB_DOCS.map((d) => d.content), ledger, fromNumber: '+15555550100', creditsPerMinute: 1 };
    for (let i = 0; i < def.calls; i++) await generateCall(ctx, pick(contacts), ago(int(0, 30)), { campaignId: camp!.id });
    if (def.plan !== 'starter') {
      await db.insert(s.subscriptions).values({ tenantId: t!.id, planId: plan.id, provider: 'sandbox', providerRef: `sbx_sub_${def.slug}`, status: def.status === 'past_due' ? 'past_due' : 'active', interval: def.plan === 'scale' ? 'year' : 'month', currentPeriodStart: ago(10), currentPeriodEnd: new Date(Date.now() + 20 * DAY) });
      for (let m = 0; m < 3; m++) {
        const paidAt = ago(10 + m * 30);
        await db.insert(s.payments).values({ tenantId: t!.id, kind: 'subscription', provider: 'sandbox', amount: def.plan === 'scale' ? plan.priceYearly : plan.priceMonthly, currency: 'USD', status: def.status === 'past_due' && m === 0 ? 'failed' : 'paid', description: `VoxPilot ${plan.name} plan`, planId: plan.id, interval: 'month', idempotencyKey: `seed:pay:${t!.id}:${m}`, paidAt: def.status === 'past_due' && m === 0 ? null : paidAt, invoiceNumber: `VP-${paidAt.toISOString().slice(0, 7).replace('-', '')}-${crypto.randomBytes(3).toString('hex').toUpperCase()}`, createdAt: paidAt });
        if (def.plan === 'scale') break;
      }
    }
    await writeLedger(t!.id, ledger);
    await db.insert(s.auditLogs).values({ actorId: owner.id, actorEmail: owner.email, tenantId: t!.id, action: 'auth.register', targetType: 'tenant', targetId: t!.id, createdAt: created });
  }
}

/** KYC review queue samples from other workspaces (one awaiting review, one sent back). */
async function seedKycQueueSamples() {
  const samples = [
    { slug: 'northwind-realty', status: 'submitted', businessName: 'Northwind Realty LLC', businessType: 'llc', registrationNumber: 'NR-2019-448812', country: 'GB', city: 'London', line1: '18 Harbour Exchange Square', contact: { name: 'Grace Whitfield', email: 'grace@northwind.example.com', phone: '+442079460123' }, notes: null, submittedDays: 1 },
    { slug: 'apex-dental', status: 'rejected', businessName: 'Apex Dental Group Pty Ltd', businessType: 'corporation', registrationNumber: 'ACN 612 448 901', country: 'AU', city: 'Sydney', line1: '200 George Street', contact: { name: 'Dr. Samuel Ortiz', email: 'samuel@apexdental.example.com', phone: '+61255501234' }, notes: 'The proof of address is older than 3 months. Please upload a recent utility bill or lease in the business name.', submittedDays: 6 },
  ] as const;
  const [admin] = await db.select().from(s.users).where(eq(s.users.platformRole, 'super_admin')).limit(1);
  for (const k of samples) {
    const [t] = await db.select({ id: s.tenants.id }).from(s.tenants).where(eq(s.tenants.slug, k.slug));
    if (!t) continue;
    await db.insert(s.kycSubmissions).values({
      tenantId: t.id,
      status: k.status,
      businessName: k.businessName,
      businessType: k.businessType,
      registrationNumber: k.registrationNumber,
      website: '',
      address: { line1: k.line1, city: k.city, country: k.country, postalCode: '', region: '', line2: '' },
      contact: { ...k.contact },
      documents: [],
      reviewNotes: k.notes,
      reviewedBy: k.status === 'rejected' ? (admin?.id ?? null) : null,
      reviewedAt: k.status === 'rejected' ? ago(k.submittedDays - 1) : null,
      submittedAt: ago(k.submittedDays),
      createdAt: ago(k.submittedDays + 1),
    }).onConflictDoNothing();
    await db.update(s.tenants).set({ kycStatus: k.status }).where(eq(s.tenants.id, t.id));
  }
}

// ---------------------------------------------------------------- entry
async function wipeDemo() {
  const slugs = [DEMO_SLUG, ...OTHER_TENANTS.map((t) => t.slug)];
  const ts = await db.select({ id: s.tenants.id }).from(s.tenants).where(inArray(s.tenants.slug, slugs));
  if (ts.length) {
    const ids = ts.map((t) => t.id);
    await db.update(s.phoneNumbers).set({ tenantId: null }).where(inArray(s.phoneNumbers.tenantId, ids));
    await db.delete(s.auditLogs).where(inArray(s.auditLogs.tenantId, ids));
    await db.delete(s.jobs).where(inArray(s.jobs.tenantId, ids));
    await db.delete(s.tenants).where(inArray(s.tenants.id, ids));
  }
  await db.delete(s.phoneNumbers).where(sql`${s.phoneNumbers.numberE164} like '+1%55501%'`);
  const emails = [DEMO_USER.email, 'maya.chen@voxpilot.test', 'raj.patel@voxpilot.test', 'lena.fischer@voxpilot.test', ...OTHER_TENANTS.map((t) => t.owner.email)];
  await db.delete(s.users).where(inArray(s.users.email, emails));
  await db.delete(s.announcements);
}

/**
 * Adds only the demo workspace (owner login + sample data) to a live platform, e.g. a public demo site with
 * DEMO_MODE=true. Never wipes anything and skips the extra tenants, announcements and sample jobs of a full seed.
 */
export async function seedDemoWorkspaceOnly() {
  await runMigrations();
  await ensureBaseData();
  const [existing] = await db.select({ id: s.tenants.id }).from(s.tenants).where(eq(s.tenants.slug, DEMO_SLUG));
  const [taken] = await db.select({ id: s.users.id }).from(s.users).where(eq(s.users.email, DEMO_USER.email));
  if (existing || taken) {
    console.log(`ℹ The demo workspace or ${DEMO_USER.email} already exists. Nothing changed.`);
    return null;
  }
  const plansBySlug = new Map((await db.select().from(s.plans)).map((p) => [p.slug, p]));
  const demo = await seedDemoWorkspace(plansBySlug);
  console.log(`
✔ Demo workspace ready. Owner login: ${DEMO_USER.email}  /  ${DEMO_USER.password}
`);
  return demo;
}

export async function seedDemo(force = false) {
  await runMigrations();
  await ensureBaseData();
  const [existing] = await db.select({ id: s.tenants.id }).from(s.tenants).where(eq(s.tenants.slug, DEMO_SLUG));
  if (existing && !force) {
    console.log('ℹ Demo data already present. Run "npm run db:seed -- --force" to rebuild it.');
    return null;
  }
  if (existing) await wipeDemo();
  const plansBySlug = new Map((await db.select().from(s.plans)).map((p) => [p.slug, p]));
  const started = Date.now();
  const demo = await seedDemoWorkspace(plansBySlug);
  await seedOtherTenants(plansBySlug);
  await seedPlatformFeatures();
  await seedKycQueueSamples();
  const [admin] = await db.select().from(s.users).where(eq(s.users.platformRole, 'super_admin')).limit(1);
  await db.insert(s.announcements).values({ title: 'Welcome to VoxPilot 1.0', body: 'Workflows, signed webhooks and the new CRM pipeline are now available on every paid plan.', level: 'success', audience: 'all', createdBy: admin?.id ?? null, createdAt: ago(2) });
  await db.insert(s.jobs).values([
    { queue: 'webhooks', name: 'webhooks.deliver', status: 'failed', attempts: 1, maxAttempts: 1, data: { deliveryId: crypto.randomUUID() }, lastError: 'Endpoint responded with HTTP 503', tenantId: demo.tenantId, createdAt: ago(3) },
    { queue: 'knowledge', name: 'knowledge.ingest', status: 'failed', attempts: 2, maxAttempts: 2, data: { sourceId: crypto.randomUUID() }, lastError: 'URL returned HTTP 404', tenantId: demo.tenantId, createdAt: ago(5) },
  ]);
  console.log(`\n✔ Demo data ready in ${((Date.now() - started) / 1000).toFixed(1)}s`);
  console.log('──────────────────────────────────────────────────────────');
  console.log(`  Workspace owner : ${DEMO_USER.email}  /  ${DEMO_USER.password}`);
  console.log(`  Team (same pwd) : maya.chen@ (admin), raj.patel@ (campaign manager), lena.fischer@ (analyst) @voxpilot.test`);
  console.log(`  Super Admin     : ${SUPER_ADMIN.email}  /  ${SUPER_ADMIN.password}`);
  console.log(`  Credits balance : ${demo.balance}`);
  console.log(`  Demo API key    : ${demo.apiKey}   (shown once)`);
  console.log('──────────────────────────────────────────────────────────\n');
  return demo;
}

const isMain = process.argv[1] && /seed[\\/]index\.(ts|js)$|seed\.js$/.test(process.argv[1]);
if (isMain) {
  (process.argv.includes('--workspace-only') ? seedDemoWorkspaceOnly() : seedDemo(process.argv.includes('--force')))
    .then(async () => {
      await closeDb();
      process.exit(0);
    })
    .catch(async (err) => {
      console.error('Seed failed:', err);
      await closeDb().catch(() => undefined);
      process.exit(1);
    });
}
