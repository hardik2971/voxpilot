import crypto from 'node:crypto';
import { Router, type Request, type Response } from 'express';
import { and, eq } from 'drizzle-orm';
import { complianceSettingsSchema, type FlowCue } from '@voxpilot/shared';
import { db } from '../db/client';
import { agents, calls, contacts, phoneNumbers, recordings, tenants } from '../db/schema';
import { logger } from '../lib/logger';
import { isWithinWindow } from '../lib/time';
import { addDays } from '../lib/time';
import { resolveCredential } from '../providers/credentials';
import { getTelephonyByName } from '../providers/telephony';
import { mapTwilioStatus, twiml } from '../providers/telephony/twilio';
import { mapPlivoStatus, plivoXml } from '../providers/telephony/plivo';
import { loadDialableTrunk, trunkTarget } from '../providers/telephony/sip';
import type { SipDialTarget } from '../providers/telephony/types';
import { decideEngine, plivoStreamXml, recordEngine, twilioStreamTwiml, type EngineDecision } from '../providers/realtime/engine';
import { forgetWebhook, handleOpenAISipEvent, markWebhookSeen, verifyStandardWebhook } from '../providers/realtime/openai-sip';
import { synthesize } from '../providers/voice';
import { ambienceActive, mixAmbienceIntoClip, recordAmbience } from '../engine/ambience';
import { handlePaymentWebhook } from '../services/billing';
import { putObject, signedObjectUrl } from '../services/storage';
import { agentTurn, openingCues, openingLine, type RuntimeAgent } from '../engine/agent-runtime';
import { resolveCueMedia } from '../engine/flow-runtime';
import { assertPublicUrl } from '../lib/ssrf';
import { compactScheduling } from '../engine/scheduling-tools';
import { loadRuntimeAgent } from '../engine/agents';
import { appendConversation, applyCallStatus } from '../engine/call-lifecycle';
import { callbackUrls } from '../engine/dialer';
import { enqueue, registerJob } from '../queue/queue';
import { reserveForCall } from '../services/credits';
import { estimateReserve } from '../engine/dialer';
import { config } from '../config';
import { loadCallVariables } from '../engine/call-variables';

export const providerWebhooksRouter = Router();

type CallRow = typeof calls.$inferSelect;
type ProviderName = 'twilio' | 'plivo';

/** Seconds of caller silence that end a speech turn → provider attribute ('auto' below one second). */
export function speechTimeoutAttr(turnTimeoutSec: number | undefined): string {
  const s = Number(turnTimeoutSec ?? 1.2);
  return !Number.isFinite(s) || s < 1 ? 'auto' : String(Math.round(s));
}

/** Every provider webhook must carry a valid signature for the account that owns the call. */
async function verifyProvider(name: ProviderName, req: Request, tenantId: string | null): Promise<boolean> {
  const provider = await getTelephonyByName(name, tenantId);
  if (!provider) return false;
  return provider.verifyWebhook(req);
}

/**
 * XML dialect per carrier so the answer/turn loop is written once.
 * Twilio: <Gather input="speech">; Plivo: <GetInput inputType="speech"> — both post the caller's words to our action URL.
 */
interface Dialect {
  name: ProviderName;
  send(res: Response, inner: string): void;
  say(text: string, lang: string): string;
  play(url: string): string;
  /** Silence for n seconds (Twilio <Pause>, Plivo <Wait>). */
  pause(seconds: number): string;
  /** Whether pause() may be nested inside gather() (Plivo GetInput only nests Speak/Play). */
  pauseNests: boolean;
  hangup: string;
  gather(callId: string, agent: RuntimeAgent, inner: string): string;
  dial(target: string, sip: SipDialTarget | null): string;
  speech(body: Record<string, string>): string;
}

const TWILIO: Dialect = {
  name: 'twilio',
  send: (res, inner) => void res.type('text/xml').send(twiml.response(inner)),
  say: (text, lang) => `<Say voice="Polly.Joanna-Neural" language="${twiml.escape(lang)}">${twiml.escape(text)}</Say>`,
  play: (url) => `<Play>${twiml.escape(url)}</Play>`,
  pause: (n) => `<Pause length="${Math.max(1, Math.min(60, Math.round(n)))}"/>`,
  pauseNests: true,
  hangup: '<Hangup/>',
  gather(callId, agent, inner) {
    const action = `${config.webhookBaseUrl}/api/v1/webhooks/twilio/gather?callId=${callId}`;
    const b = agent.config.behavior;
    return `<Gather input="speech" action="${twiml.escape(action)}" method="POST" speechTimeout="${speechTimeoutAttr(b.turnTimeoutSec)}" timeout="${b.silenceTimeoutSec}" language="${twiml.escape(agent.language)}" bargeIn="${b.allowInterruptions}">${inner}</Gather><Redirect method="POST">${twiml.escape(action + '&silence=1')}</Redirect>`;
  },
  dial: (target, sip) => twiml.dial(target, sip),
  speech: (body) => (body.SpeechResult ?? '').trim(),
};

const PLIVO: Dialect = {
  name: 'plivo',
  send: (res, inner) => void res.type('text/xml').send(plivoXml.response(inner)),
  say: (text, lang) => `<Speak voice="Polly.Joanna" language="${plivoXml.escape(lang)}">${plivoXml.escape(text)}</Speak>`,
  play: (url) => `<Play>${plivoXml.escape(url)}</Play>`,
  pause: (n) => `<Wait length="${Math.max(1, Math.min(60, Math.round(n)))}"/>`,
  pauseNests: false,
  hangup: '<Hangup/>',
  gather(callId, agent, inner) {
    const action = `${config.webhookBaseUrl}/api/v1/webhooks/plivo/input?callId=${callId}`;
    const b = agent.config.behavior;
    return `<GetInput action="${plivoXml.escape(action)}" method="POST" inputType="speech" executionTimeout="${b.silenceTimeoutSec}" speechEndTimeout="${speechTimeoutAttr(b.turnTimeoutSec)}" language="${plivoXml.escape(agent.language)}" redirect="true">${inner}</GetInput><Redirect method="POST">${plivoXml.escape(action + '&silence=1')}</Redirect>`;
  },
  dial: (target) => plivoXml.dial(target),
  speech: (body) => (body.Speech ?? body.UnstableSpeech ?? '').trim(),
};

/**
 * Speak text with the agent's ElevenLabs voice when available; fall back to the carrier's TTS.
 * With background sound enabled the clip is synthesized as μ-law 8 kHz and mixed with the ambience
 * bed (lead-in, ducked under speech, tail) into a WAV — carrier <Say> fallbacks stay dry.
 */
async function speak(d: Dialect, tenantId: string, agent: RuntimeAgent | null, text: string): Promise<string> {
  if (agent?.config.voice.voiceId && !agent.config.voice.voiceId.startsWith('demo-')) {
    const amb = agent.config.ambience;
    if (ambienceActive(amb)) {
      const raw = await synthesize(tenantId, agent.config.voice.voiceId, text, agent.config.voice, { outputFormat: 'ulaw_8000' }).catch(() => null);
      if (raw?.audio.length) {
        const key = `tenants/${tenantId}/tts/${crypto.randomUUID()}.wav`;
        await putObject(key, mixAmbienceIntoClip(raw.audio, amb));
        const { url } = signedObjectUrl(key, { ttlSec: 600, mimeType: 'audio/wav', tenantId, absolute: true });
        return d.play(url);
      }
    }
    const audio = await synthesize(tenantId, agent.config.voice.voiceId, text, agent.config.voice).catch(() => null);
    if (audio) {
      const key = `tenants/${tenantId}/tts/${crypto.randomUUID()}.mp3`;
      await putObject(key, audio.audio);
      const { url } = signedObjectUrl(key, { ttlSec: 600, mimeType: audio.mimeType, tenantId, absolute: true });
      return d.play(url);
    }
  }
  return d.say(text, agent?.language ?? 'en-US');
}

/**
 * Render flow cues (speech, Delay pauses, Play Audio files) in order. Returns the part that must run
 * before the caller can answer (`outer`, e.g. Plivo <Wait>, which GetInput cannot nest) and the part
 * that goes inside the gather (`inner`, barge-in allowed).
 */
export async function renderCues(d: Dialect, tenantId: string, agent: RuntimeAgent, cues: FlowCue[]): Promise<{ outer: string; inner: string }> {
  const parts: { xml: string; nests: boolean }[] = [];
  for (const c of resolveCueMedia(cues, tenantId, { absolute: true })) {
    if (c.kind === 'say') parts.push({ xml: await speak(d, tenantId, agent, c.text), nests: true });
    else if (c.kind === 'pause') parts.push({ xml: d.pause(c.seconds), nests: d.pauseNests });
    else if (c.url) {
      // HTTPS URLs entered in the builder are re-checked here (no private / metadata hosts); uploads are signed URLs.
      if (!c.url.startsWith(config.webhookBaseUrl)) {
        const ok = await assertPublicUrl(c.url).then(() => true).catch(() => false);
        if (!ok) continue;
      }
      parts.push({ xml: d.play(c.url), nests: true });
    }
  }
  let cut = -1;
  parts.forEach((p, i) => {
    if (!p.nests) cut = i;
  });
  return { outer: parts.slice(0, cut + 1).map((p) => p.xml).join(''), inner: parts.slice(cut + 1).map((p) => p.xml).join('') };
}
const hasMedia = (cues: FlowCue[] | undefined | null): cues is FlowCue[] => !!cues?.some((c) => c.kind !== 'say');

/** Inactive (paused) flows / agents take no calls. */
async function agentPaused(agentId: string): Promise<boolean> {
  const [a] = await db.select({ status: agents.status }).from(agents).where(eq(agents.id, agentId));
  return a?.status === 'paused';
}

const e164 = (v: string | undefined) => {
  const digits = String(v ?? '').replace(/[^\d]/g, '');
  return digits ? `+${digits}` : '';
};

/** Inbound call to an assigned number → call record (idempotent per provider call id). */
async function createInboundCall(d: Dialect, req: Request, res: Response, to: string, from: string, providerCallId: string): Promise<CallRow | null> {
  const [number] = await db.select().from(phoneNumbers).where(eq(phoneNumbers.numberE164, to));
  if (!number?.tenantId) {
    d.send(res, `${d.say('This number is not in service.', 'en-US')}${d.hangup}`);
    return null;
  }
  if (!(await verifyProvider(d.name, req, number.tenantId))) {
    res.status(403).send('Invalid signature');
    return null;
  }
  const [tenant] = await db.select().from(tenants).where(eq(tenants.id, number.tenantId));
  const hours = number.businessHours as { enabled?: boolean; start: string; end: string; weekdays: number[]; timezone: string } | null;
  if (hours?.enabled && !isWithinWindow(new Date(), hours.timezone || tenant!.timezone, hours.weekdays, hours.start, hours.end)) {
    d.send(res, `${d.say(number.afterHoursMessage || `Thanks for calling ${tenant!.name}. We're currently closed. Please call back during business hours.`, 'en-US')}${d.hangup}`);
    return null;
  }
  if (!number.inboundAgentId || (await agentPaused(number.inboundAgentId))) {
    d.send(res, `${d.say(number.afterHoursMessage || 'Thanks for calling. Please try again later.', 'en-US')}${d.hangup}`);
    return null;
  }
  const [contact] = await db.select().from(contacts).where(and(eq(contacts.tenantId, number.tenantId), eq(contacts.phoneE164, from)));
  const [agentRow] = await db.select().from(agents).where(eq(agents.id, number.inboundAgentId));
  const reserve = await estimateReserve(300);
  const key = `${d.name}:${providerCallId}`;
  const inserted = await db
    .insert(calls)
    .values({
      tenantId: number.tenantId,
      agentId: number.inboundAgentId,
      agentVersion: agentRow?.publishedVersion ?? null,
      contactId: contact?.id ?? null,
      direction: 'inbound',
      channel: number.sipTrunkId ? 'sip' : 'phone',
      sipTrunkId: number.sipTrunkId ?? null,
      provider: d.name,
      providerCallId,
      fromNumber: from,
      toNumber: to,
      status: 'in_progress',
      startedAt: new Date(),
      answeredAt: new Date(),
      creditsReserved: reserve,
      recordingEnabled: ((tenant!.recordingPolicy as any)?.enabled ?? true) as boolean,
      idempotencyKey: key,
    })
    .onConflictDoNothing()
    .returning();
  const call = inserted[0] ?? (await db.select().from(calls).where(eq(calls.idempotencyKey, key)))[0];
  if (inserted[0]) {
    try {
      await reserveForCall(number.tenantId, call!.id, reserve);
    } catch {
      d.send(res, `${d.say('We are unable to take your call right now. Please try again later.', 'en-US')}${d.hangup}`);
      return null;
    }
  }
  return call ?? null;
}

/** Answered call (outbound or inbound) → pick the engine, then realtime media stream or pipeline turn loop. */
async function answer(d: Dialect, req: Request, res: Response, call: CallRow, opts: { providerCallId: string; machine: string | null; forcePipeline: boolean }) {
  const agent = call.agentId ? await loadRuntimeAgent(call.agentId, call.isTest ? null : call.agentVersion) : null;
  if (opts.machine) {
    await applyCallStatus(call.id, 'in_progress', { dedupeKey: `${opts.providerCallId}:answered`, answeredBy: opts.machine });
    const vm = agent?.config.behavior.voicemailMessage;
    return d.send(res, vm ? `${await speak(d, call.tenantId, agent, vm)}${d.hangup}` : d.hangup);
  }
  if (!agent) return d.send(res, `${d.say('Sorry, this agent is unavailable.', 'en-US')}${d.hangup}`);
  const [tenant] = await db.select().from(tenants).where(eq(tenants.id, call.tenantId));
  const [contact] = call.contactId ? await db.select().from(contacts).where(eq(contacts.id, call.contactId)) : [];
  const c = complianceSettingsSchema.parse(tenant?.compliance ?? {});
  await applyCallStatus(call.id, 'in_progress', { dedupeKey: `${opts.providerCallId}:answered` });
  await db.update(calls).set({ recordingConsent: call.recordingEnabled }).where(eq(calls.id, call.id));

  let recordTwiml = '';
  if (d.name === 'twilio' && call.direction === 'inbound' && call.recordingEnabled) {
    // Inbound recording starts with the call; the disclosure is part of the opening line.
    recordTwiml = `<Start><Recording recordingStatusCallback="${twiml.escape(callbackUrls(call.id).recordingCallbackUrl)}" recordingStatusCallbackMethod="POST"/></Start>`;
  }

  // Engine selection (recorded once per call). A pipeline redirect after a realtime failure is already on the timeline.
  let decision: EngineDecision;
  if (opts.forcePipeline) decision = { requested: agent.config.engine, engine: 'pipeline', reason: 'Realtime engine unavailable during the call' };
  else {
    const provider = await getTelephonyByName(d.name, call.tenantId);
    decision = provider ? await decideEngine(call.tenantId, agent.config, provider, agent.agentType) : { requested: agent.config.engine, engine: 'pipeline', reason: `${d.name} credentials not found` };
    await recordEngine(call.id, call.tenantId, decision);
  }
  if (decision.engine !== 'pipeline') {
    // The realtime engine speaks the opening (greeting + disclosures) itself; transcripts arrive from the bridge.
    if (d.name === 'twilio') return d.send(res, recordTwiml + twilioStreamTwiml(call.id));
    return d.send(res, plivoStreamXml(call.id, agent.config.behavior.maxDurationSec));
  }
  await recordAmbience(call.id, call.tenantId, agent.config.ambience, 'pipeline_clips').catch(() => undefined);
  const variables = await loadCallVariables(call.id);
  const opening = openingLine(agent, { companyName: tenant!.name, contact, variables }, { ai: c.aiDisclosureEnabled ? c.aiDisclosureMessage : null, recording: call.recordingEnabled ? c.recordingDisclosureMessage : null });
  if (!opts.forcePipeline || !(call.conversation ?? []).length) await appendConversation(call.id, { speaker: 'agent', text: opening, at: 0 });
  const resumed = opts.forcePipeline && (call.conversation ?? []).length;
  const cues = resumed ? null : openingCues(agent, { companyName: tenant!.name, contact, variables }, { ai: c.aiDisclosureEnabled ? c.aiDisclosureMessage : null, recording: call.recordingEnabled ? c.recordingDisclosureMessage : null });
  if (cues) {
    const r = await renderCues(d, call.tenantId, agent, cues);
    return d.send(res, recordTwiml + r.outer + d.gather(call.id, agent, r.inner));
  }
  const first = resumed ? agent.config.behavior.fallbackResponse : opening;
  d.send(res, recordTwiml + d.gather(call.id, agent, await speak(d, call.tenantId, agent, first)));
}

async function escalationDial(d: Dialect, call: CallRow, target: string) {
  let sip: SipDialTarget | null = null;
  if (call.sipTrunkId && !target.startsWith('sip:')) {
    const trunk = await loadDialableTrunk(call.tenantId, call.sipTrunkId);
    if (trunk) sip = trunkTarget(trunk, target);
  }
  return d.dial(target, sip);
}

/** Each caller utterance → agent turn (LLM + RAG) → XML response. */
async function turn(d: Dialect, req: Request, res: Response) {
  const callId = String(req.query.callId ?? '');
  const [call] = callId ? await db.select().from(calls).where(eq(calls.id, callId)) : [];
  if (!call) return d.send(res, d.hangup);
  if (!(await verifyProvider(d.name, req, call.tenantId))) return res.status(403).send('Invalid signature');
  const agent = call.agentId ? await loadRuntimeAgent(call.agentId, call.isTest ? null : call.agentVersion) : null;
  if (!agent) return d.send(res, d.hangup);
  const body = req.body as Record<string, string>;
  const speech = d.speech(body);
  const elapsed = call.answeredAt ? (Date.now() - call.answeredAt.getTime()) / 1000 : 0;
  if (elapsed > agent.config.behavior.maxDurationSec) return d.send(res, `${await speak(d, call.tenantId, agent, agent.config.closing || 'Thank you for your time. Goodbye.')}${d.hangup}`);
  if (!speech) {
    const silences = (call.conversation ?? []).filter((c: any) => c.meta?.silence).length;
    if (silences >= 2) return d.send(res, `${await speak(d, call.tenantId, agent, 'It seems we got disconnected. I will follow up later. Goodbye.')}${d.hangup}`);
    await appendConversation(call.id, { speaker: 'agent', text: agent.config.behavior.fallbackResponse, at: elapsed, meta: { silence: true } });
    return d.send(res, d.gather(call.id, agent, await speak(d, call.tenantId, agent, agent.config.behavior.fallbackResponse)));
  }
  await appendConversation(call.id, { speaker: 'caller', text: speech.slice(0, 2000), at: elapsed });
  const [fresh] = await db.select({ conversation: calls.conversation }).from(calls).where(eq(calls.id, call.id));
  const history = (fresh?.conversation ?? []).map((c: any) => ({ role: c.speaker === 'agent' ? ('assistant' as const) : ('user' as const), content: c.text as string }));
  const [tenant] = await db.select().from(tenants).where(eq(tenants.id, call.tenantId));
  const [contact] = call.contactId ? await db.select().from(contacts).where(eq(contacts.id, call.contactId)) : [];
  const t = await agentTurn(agent, { companyName: tenant!.name, contact, variables: await loadCallVariables(call.id) }, history, { callId: call.id });
  await appendConversation(call.id, { speaker: 'agent', text: t.reply, at: elapsed + 1, ...(t.action !== 'continue' ? { action: t.action } : {}), meta: { ...(t.appointmentHint ? { when: t.appointmentHint } : {}), ...(t.scheduling ? { scheduling: compactScheduling(t.scheduling) } : {}), sources: t.sources.slice(0, 2), model: t.model } });
  // Flow turns with Delay / Play Audio nodes render their cues in order; everything else is one spoken reply.
  const media = hasMedia(t.cues) ? await renderCues(d, call.tenantId, agent, t.cues) : null;
  const said = media ? media.outer + media.inner : await speak(d, call.tenantId, agent, t.reply);
  if (t.action === 'escalate' && agent.config.behavior.escalationNumber) return d.send(res, `${said}${await escalationDial(d, call, agent.config.behavior.escalationNumber)}`);
  if (['end', 'dnc', 'book_appointment', 'callback', 'escalate'].includes(t.action)) return d.send(res, `${said}${d.hangup}`);
  d.send(res, media ? media.outer + d.gather(call.id, agent, media.inner) : d.gather(call.id, agent, said));
}

// ---------------------------------------------------------------- Twilio

/** Answer webhook (outbound answered, or inbound call to an assigned number). */
providerWebhooksRouter.post('/webhooks/twilio/voice', async (req, res) => {
  const body = req.body as Record<string, string>;
  const callId = String(req.query.callId ?? '');
  let call = callId ? (await db.select().from(calls).where(eq(calls.id, callId)))[0] : undefined;
  if (!call) {
    const created = await createInboundCall(TWILIO, req, res, body.To ?? '', body.From ?? '', body.CallSid ?? '');
    if (!created) return;
    call = created;
  } else if (!(await verifyProvider('twilio', req, call.tenantId))) {
    return res.status(403).send('Invalid signature');
  }
  await answer(TWILIO, req, res, call, { providerCallId: body.CallSid ?? call.providerCallId ?? call.id, machine: body.AnsweredBy?.startsWith('machine') ? body.AnsweredBy : null, forcePipeline: req.query.engine === 'pipeline' });
});

providerWebhooksRouter.post('/webhooks/twilio/gather', (req, res) => turn(TWILIO, req, res));

/** Call status callbacks → state machine (duplicates are ignored via dedupe keys). */
providerWebhooksRouter.post('/webhooks/twilio/status', async (req, res) => {
  const body = req.body as Record<string, string>;
  const callId = String(req.query.callId ?? '');
  const [call] = callId ? await db.select().from(calls).where(eq(calls.id, callId)) : await db.select().from(calls).where(and(eq(calls.provider, 'twilio'), eq(calls.providerCallId, body.CallSid ?? '')));
  if (!call) return res.status(200).send('ignored');
  if (!(await verifyProvider('twilio', req, call.tenantId))) return res.status(403).send('Invalid signature');
  const status = mapTwilioStatus(body.CallStatus ?? '');
  await applyCallStatus(call.id, status, {
    dedupeKey: `${body.CallSid}:${body.CallStatus}:${body.SequenceNumber ?? ''}`,
    durationSec: body.CallDuration ? Number(body.CallDuration) : undefined,
    failureCode: body.ErrorCode,
    failureReason: body.ErrorMessage ?? (status === 'failed' ? 'Provider reported failure' : undefined),
    answeredBy: body.AnsweredBy,
    payload: { CallStatus: body.CallStatus, SequenceNumber: body.SequenceNumber, ErrorCode: body.ErrorCode },
  });
  res.status(204).end();
});

/** Recording callback → download into private storage (only when recording + consent apply). */
providerWebhooksRouter.post('/webhooks/twilio/recording', async (req, res) => {
  const body = req.body as Record<string, string>;
  const [call] = await db.select().from(calls).where(eq(calls.id, String(req.query.callId ?? '')));
  if (!call) return res.status(200).send('ignored');
  if (!(await verifyProvider('twilio', req, call.tenantId))) return res.status(403).send('Invalid signature');
  if (body.RecordingStatus === 'completed' && call.recordingEnabled && call.recordingConsent) {
    await enqueue('recordings.fetch', { callId: call.id, recordingUrl: body.RecordingUrl, recordingSid: body.RecordingSid, durationSec: Number(body.RecordingDuration ?? 0) }, { tenantId: call.tenantId, dedupeKey: `rec:${body.RecordingSid}` });
  }
  res.status(204).end();
});

registerJob('recordings.fetch', 'recordings', async (d: { callId: string; recordingUrl: string; recordingSid: string; durationSec: number }) => {
  const [call] = await db.select().from(calls).where(eq(calls.id, d.callId));
  if (!call) return;
  const provider = await getTelephonyByName('twilio', call.tenantId);
  if (!provider?.downloadRecording) return;
  const audio = await provider.downloadRecording(d.recordingUrl);
  const key = `tenants/${call.tenantId}/recordings/${call.id}.wav`;
  const stored = await putObject(key, audio, { contentType: 'audio/wav' });
  const [tenant] = await db.select().from(tenants).where(eq(tenants.id, call.tenantId));
  await db
    .insert(recordings)
    .values({ callId: call.id, tenantId: call.tenantId, storageKey: key, providerRecordingId: d.recordingSid, source: 'provider', durationSec: d.durationSec, sizeBytes: audio.byteLength, mimeType: 'audio/wav', retentionUntil: addDays(new Date(), Number((tenant?.recordingPolicy as any)?.retentionDays ?? 90)), storageBackend: stored.backend })
    .onConflictDoNothing();
});

// ---------------------------------------------------------------- Plivo (feature flag `plivo`)

/** Answer URL: outbound (callId in the signed URL) or inbound to an assigned number (routed by `To`). */
providerWebhooksRouter.post('/webhooks/plivo/answer', async (req, res) => {
  const body = req.body as Record<string, string>;
  const callId = String(req.query.callId ?? '');
  let call = callId ? (await db.select().from(calls).where(eq(calls.id, callId)))[0] : undefined;
  if (!call) {
    const created = await createInboundCall(PLIVO, req, res, e164(body.To), e164(body.From), body.CallUUID ?? '');
    if (!created) return;
    call = created;
  } else {
    if (!(await verifyProvider('plivo', req, call.tenantId))) return res.status(403).send('Invalid signature');
    // Plivo returns a request_uuid when dialing; the live call is identified by CallUUID from here on.
    if (body.CallUUID && body.CallUUID !== call.providerCallId) await db.update(calls).set({ providerCallId: body.CallUUID }).where(eq(calls.id, call.id));
  }
  await answer(PLIVO, req, res, call, { providerCallId: body.CallUUID ?? call.providerCallId ?? call.id, machine: body.Machine === 'true' ? 'machine' : null, forcePipeline: req.query.engine === 'pipeline' });
});

providerWebhooksRouter.post('/webhooks/plivo/input', (req, res) => turn(PLIVO, req, res));

/** Transfer target for a live Plivo call (realtime transfer_to_human). */
providerWebhooksRouter.post('/webhooks/plivo/transfer', async (req, res) => {
  const [call] = await db.select().from(calls).where(eq(calls.id, String(req.query.callId ?? '')));
  if (!call) return PLIVO.send(res, PLIVO.hangup);
  if (!(await verifyProvider('plivo', req, call.tenantId))) return res.status(403).send('Invalid signature');
  const agent = call.agentId ? await loadRuntimeAgent(call.agentId, call.isTest ? null : call.agentVersion) : null;
  const target = agent?.config.behavior.escalationEnabled ? agent.config.behavior.escalationNumber : '';
  PLIVO.send(res, target ? await escalationDial(PLIVO, call, target) : PLIVO.hangup);
});

/** Hangup / ring callbacks → state machine. */
providerWebhooksRouter.post('/webhooks/plivo/status', async (req, res) => {
  const body = req.body as Record<string, string>;
  const callId = String(req.query.callId ?? '');
  const [call] = callId ? await db.select().from(calls).where(eq(calls.id, callId)) : await db.select().from(calls).where(and(eq(calls.provider, 'plivo'), eq(calls.providerCallId, body.CallUUID ?? '')));
  if (!call) return res.status(200).send('ignored');
  if (!(await verifyProvider('plivo', req, call.tenantId))) return res.status(403).send('Invalid signature');
  const status = mapPlivoStatus(body.CallStatus ?? '');
  await applyCallStatus(call.id, status, {
    dedupeKey: `${body.CallUUID ?? body.RequestUUID}:${body.CallStatus}`,
    durationSec: body.BillDuration ? Number(body.BillDuration) : body.Duration ? Number(body.Duration) : undefined,
    failureCode: status === 'failed' ? body.HangupCauseCode || body.HangupCause : undefined,
    failureReason: status === 'failed' ? body.HangupCause || 'Provider reported failure' : undefined,
    payload: { CallStatus: body.CallStatus, HangupCause: body.HangupCause },
  });
  res.status(204).end();
});

// ---------------------------------------------------------------- OpenAI Realtime SIP

/** `realtime.call.incoming` (Standard Webhooks signature, 5-minute tolerance, replay-protected). */
providerWebhooksRouter.post('/webhooks/openai/sip', async (req, res) => {
  const platform = await resolveCredential('openai', null);
  const secret = config.OPENAI_SIP_WEBHOOK_SECRET || platform?.secrets.sipWebhookSecret || '';
  const raw = req.rawBody ?? Buffer.from(JSON.stringify(req.body ?? {}));
  const v = verifyStandardWebhook(secret, { id: req.get('webhook-id') ?? undefined, timestamp: req.get('webhook-timestamp') ?? undefined, signature: req.get('webhook-signature') ?? undefined }, raw);
  if (!v.ok) {
    logger.warn({ reason: v.reason }, 'openai sip webhook rejected');
    return res.status(secret ? 401 : 503).json({ error: { code: 'invalid_signature', message: 'Webhook signature verification failed' } });
  }
  if (!markWebhookSeen(req.get('webhook-id')!)) return res.status(200).json({ duplicate: true });
  try {
    const out = await handleOpenAISipEvent(req.body);
    res.status(out.status).json(out.body);
  } catch (err) {
    logger.error({ err }, 'openai sip webhook failed');
    forgetWebhook(req.get('webhook-id')!); // allow OpenAI's retry
    res.status(500).json({ received: false });
  }
});

// ---------------------------------------------------------------- Payments (raw body captured for signature verification)
providerWebhooksRouter.post('/webhooks/payments/:provider', async (req, res) => {
  const raw = req.rawBody ?? Buffer.from(JSON.stringify(req.body ?? {}));
  const headers = Object.fromEntries(Object.entries(req.headers).map(([k, v]) => [k.toLowerCase(), Array.isArray(v) ? v[0] : v]));
  try {
    const result = await handlePaymentWebhook(String(req.params.provider), raw, headers);
    res.status(result.status).json({ received: result.ok, duplicate: !!result.duplicate });
  } catch (err) {
    logger.error({ err, provider: req.params.provider }, 'payment webhook processing failed');
    res.status(500).json({ received: false });
  }
});
