import { eq } from 'drizzle-orm';
import type { WebSocket } from 'ws';
import { complianceSettingsSchema } from '@voxpilot/shared';
import { config } from '../../config';
import { db } from '../../db/client';
import { calls, contacts, tenants } from '../../db/schema';
import { logger } from '../../lib/logger';
import { buildSystemPrompt, openingLine, type RuntimeAgent, type RuntimeContext } from '../../engine/agent-runtime';
import { loadRuntimeAgent } from '../../engine/agents';
import { addCallEvent, appendConversation, isTerminal, tagConversationAction } from '../../engine/call-lifecycle';
import { retrieve } from '../../engine/knowledge';
import { asSchedulingTool, runSchedulingTool, schedulingEnvFor } from '../../engine/scheduling-tools';
import { resolveCredential } from '../credentials';
import { getTelephonyByName } from '../telephony';
import type { SipDialTarget } from '../telephony/types';
import { loadDialableTrunk, trunkTarget } from '../telephony/sip';
import type { BridgeHandlers, EngineBridge, ToolResult } from './bridge-types';
import { ElevenLabsBridge, getElevenLabsSignedUrl } from './elevenlabs-bridge';
import { createMediaLeg, parseMediaMessage, type MediaLeg } from './media';
import { AmbienceMixer, AmbientMediaLeg, ambienceActive, recordAmbience } from '../../engine/ambience';
import { OpenAIRealtimeBridge } from './openai-bridge';
import { buildRealtimeSession, realtimeTools, realtimeWsUrl } from './openai-protocol';
import type { MediaProvider } from './token';
import { loadCallVariables } from '../../engine/call-variables';

/** Controls the telephony leg of a realtime call (provider REST API, or OpenAI SIP call endpoints). */
export interface CallController {
  hangup(): Promise<void>;
  transfer(target: string): Promise<boolean>;
}

const REALTIME_ADDENDUM = `
REALTIME VOICE SESSION: You are speaking live on a phone call. Keep turns short and natural, and stop talking when the caller interrupts.
Perform actions by calling functions — never say function names out loud:
- end_call: after you have said goodbye and the conversation is complete.
- mark_do_not_call: the caller asked not to be contacted again (confirm politely first).
- transfer_to_human: the caller wants a person or you cannot help safely (tell them you are connecting them first).
- check_availability: before proposing appointment times — only offer slots it returns.
- book_appointment / schedule_callback: once the caller has agreed to a specific time (confirm it out loud). If book_appointment says the slot is taken, offer the alternatives it returns.
- find_appointments / reschedule_appointment / cancel_appointment: when the caller asks about, wants to move, or wants to cancel their own appointment (confirm before cancelling).
Wherever earlier instructions mention an "action", call the matching function instead.`;

/** System instructions for realtime engines: the same prompt as the pipeline minus the JSON response contract. */
export function realtimeInstructions(agent: RuntimeAgent, ctx: RuntimeContext, knowledge: Awaited<ReturnType<typeof retrieve>>): string {
  return buildSystemPrompt(agent, ctx, knowledge).replace(/\nRespond ONLY with JSON:[\s\S]*$/, '') + REALTIME_ADDENDUM;
}

export interface RealtimeCallContext {
  call: typeof calls.$inferSelect;
  agent: RuntimeAgent;
  ctx: RuntimeContext;
  opening: string;
  instructions: string;
}

/** Load everything a realtime engine needs for a call: agent, prompt, knowledge and the compliant opening line. */
export async function loadRealtimeContext(callId: string): Promise<RealtimeCallContext | null> {
  const [call] = await db.select().from(calls).where(eq(calls.id, callId));
  if (!call?.agentId) return null;
  const agent = await loadRuntimeAgent(call.agentId, call.isTest ? null : call.agentVersion);
  if (!agent) return null;
  const [tenant] = await db.select().from(tenants).where(eq(tenants.id, call.tenantId));
  const [contact] = call.contactId ? await db.select().from(contacts).where(eq(contacts.id, call.contactId)) : [];
  const ctx: RuntimeContext = { companyName: tenant?.name ?? 'our company', contact, variables: await loadCallVariables(call.id) };
  const c = complianceSettingsSchema.parse(tenant?.compliance ?? {});
  const opening = openingLine(agent, ctx, { ai: c.aiDisclosureEnabled ? c.aiDisclosureMessage : null, recording: call.recordingEnabled ? c.recordingDisclosureMessage : null });
  // Realtime sessions have no per-turn retrieval hook, so the most relevant knowledge is preloaded into the instructions.
  const query = [agent.config.objective, agent.config.systemPrompt.slice(0, 400), ...agent.config.qualification.criteria].filter(Boolean).join(' ');
  const knowledge = await retrieve(agent.tenantId, agent.config.knowledgeSourceIds, query || agent.name, 6).catch(() => []);
  return { call, agent, ctx, opening, instructions: realtimeInstructions(agent, ctx, knowledge) };
}

function elapsedSec(call: { answeredAt: Date | null }) {
  return call.answeredAt ? Math.max(0, Math.round((Date.now() - call.answeredAt.getTime()) / 100) / 10) : 0;
}

/** Wait until queued agent audio has played (bounded), so goodbyes are not cut off. */
async function drainPlayback(bridge: EngineBridge | null, maxMs = 8000) {
  const start = Date.now();
  let quiet = 0;
  while (Date.now() - start < maxMs) {
    if (!bridge || bridge.playbackRemainingMs() <= 0) {
      if (++quiet >= 2) return;
    } else quiet = 0;
    await new Promise((r) => setTimeout(r, 300));
  }
}

/** Transcript + tool handlers shared by every realtime engine and transport. */
export function createCallHandlers(rc: RealtimeCallContext, control: CallController, getBridge: () => EngineBridge | null, onEnd: (reason: string) => void): BridgeHandlers & { ending: () => boolean } {
  const { call, agent } = rc;
  let ending = false;
  const finish = async (action: 'end' | 'dnc', meta: Record<string, unknown>) => {
    if (ending) return;
    ending = true;
    await tagConversationAction(call.id, action, meta, undefined, elapsedSec(call));
    void (async () => {
      await drainPlayback(getBridge());
      await control.hangup().catch((e) => logger.warn({ callId: call.id, err: (e as Error).message }, 'realtime hangup failed'));
      onEnd(action === 'dnc' ? 'do_not_call' : 'end_call');
    })();
  };
  return {
    ending: () => ending,
    async onCallerText(text) {
      await appendConversation(call.id, { speaker: 'caller', text: text.slice(0, 2000), at: elapsedSec(call) });
    },
    async onAgentText(text) {
      await appendConversation(call.id, { speaker: 'agent', text: text.slice(0, 2000), at: elapsedSec(call), meta: { engine: call.engine } });
    },
    async onTool(name, args): Promise<ToolResult> {
      const when = typeof args.when === 'string' ? args.when.slice(0, 120) : undefined;
      switch (name) {
        case 'end_call':
          await finish('end', { reason: String(args.reason ?? '').slice(0, 200) });
          return { output: { ok: true }, followUp: 'none' };
        case 'mark_do_not_call':
          await finish('dnc', {});
          return { output: { ok: true }, followUp: 'none' };
        case 'book_appointment':
        case 'check_availability':
        case 'find_appointments':
        case 'reschedule_appointment':
        case 'cancel_appointment': {
          if (!agent.config.tools.includes('book_appointment')) return { output: { ok: false, error: 'Booking is not enabled for this agent' }, followUp: 'respond' };
          const tool = asSchedulingTool(name)!;
          const env = await schedulingEnvFor(agent, call.id);
          const r = await runSchedulingTool(tool, { when: when ?? null, appointmentId: typeof args.appointment_id === 'string' ? args.appointment_id : null, reason: typeof args.reason === 'string' ? args.reason.slice(0, 500) : null, notes: typeof args.notes === 'string' ? args.notes.slice(0, 500) : null }, env);
          const done = (tool === 'book_appointment' && r.status === 'booked') || (tool === 'reschedule_appointment' && r.status === 'rescheduled') || (tool === 'cancel_appointment' && r.status === 'cancelled');
          if (done) await tagConversationAction(call.id, tool, { when: r.slot?.label ?? r.previous?.label ?? when, appointmentId: r.appointment?.id, notes: typeof args.notes === 'string' ? args.notes.slice(0, 500) : undefined }, `(${tool === 'book_appointment' ? 'Appointment booked' : tool === 'reschedule_appointment' ? 'Appointment rescheduled' : 'Appointment cancelled'}: ${r.slot?.label ?? r.previous?.label ?? ''})`, elapsedSec(call));
          // The model phrases the reply itself from the structured result (message = suggested wording).
          return { output: { ok: r.ok, status: r.status, message: r.message, slot: r.slot ?? null, alternatives: r.alternatives ?? [], appointments: r.appointments ?? undefined, previous: r.previous ?? undefined }, followUp: 'respond' };
        }
        case 'schedule_callback':
          await tagConversationAction(call.id, 'callback', { when }, `(Callback scheduled: ${when ?? 'time to confirm'})`, elapsedSec(call));
          return { output: { ok: true, callbackAt: when }, followUp: 'respond' };
        case 'transfer_to_human': {
          const target = agent.config.behavior.escalationEnabled ? agent.config.behavior.escalationNumber : '';
          await tagConversationAction(call.id, 'escalate', { reason: String(args.reason ?? '').slice(0, 200) }, undefined, elapsedSec(call));
          if (!target) return { output: { ok: false, error: 'No team member is available to take the call right now. Offer a callback instead.' }, followUp: 'respond' };
          ending = true;
          void (async () => {
            await drainPlayback(getBridge());
            const ok = await control.transfer(target).catch(() => false);
            await addCallEvent(call.id, call.tenantId, 'call.transfer', { target: target.startsWith('sip:') ? 'sip' : 'number', ok });
            if (!ok) await control.hangup().catch(() => undefined);
            onEnd('transfer');
          })();
          return { output: { ok: true }, followUp: 'none' };
        }
        default:
          return { output: { ok: false, error: `Unknown function ${name}` }, followUp: 'respond' };
      }
    },
    onError(message) {
      void addCallEvent(call.id, call.tenantId, 'engine.error', { engine: call.engine, message: message.slice(0, 300) });
    },
  };
}

/** SIP target for transfers on a call that was placed over a SIP trunk. */
async function trunkDialTarget(call: typeof calls.$inferSelect, target: string): Promise<SipDialTarget | null> {
  if (!call.sipTrunkId || target.startsWith('sip:')) return null;
  const t = await loadDialableTrunk(call.tenantId, call.sipTrunkId);
  return t ? trunkTarget(t, target) : null;
}

/** Controller for Twilio/Plivo calls (REST API of the carrier that owns the call). */
export function providerController(call: typeof calls.$inferSelect, providerCallId: string): CallController {
  return {
    async hangup() {
      const p = await getTelephonyByName(call.provider, call.tenantId);
      await p?.hangup(providerCallId);
    },
    async transfer(target) {
      const p = await getTelephonyByName(call.provider, call.tenantId);
      if (!p?.transfer) return false;
      return p.transfer(providerCallId, target, { callId: call.id, sip: await trunkDialTarget(call, target) });
    },
  };
}

// ------------------------------------------------------------------ media-stream sessions

const active = new Map<string, WebSocket>();
export function activeRealtimeSessions() {
  return active.size;
}

/** Answer URL that forces the turn-based pipeline (used when a realtime engine fails mid-call). */
function pipelineAnswerUrl(provider: MediaProvider, callId: string) {
  const base = `${config.webhookBaseUrl}/api/v1/webhooks`;
  return provider === 'twilio' ? `${base}/twilio/voice?callId=${callId}&engine=pipeline` : `${base}/plivo/answer?callId=${callId}&engine=pipeline`;
}

/** Handle one authenticated provider media WebSocket for `callId`. */
export function handleMediaConnection(ws: WebSocket, provider: MediaProvider, callId: string) {
  if (active.has(callId)) {
    ws.close(1008, 'duplicate stream');
    return;
  }
  active.set(callId, ws);
  let bridge: EngineBridge | null = null;
  let starting = false;
  let ended = false;
  let maxTimer: NodeJS.Timeout | null = null;
  let handlers: ReturnType<typeof createCallHandlers> | null = null;
  let ambientLeg: AmbientMediaLeg | null = null;

  const cleanup = (reason: string) => {
    if (ended) return;
    ended = true;
    if (maxTimer) clearTimeout(maxTimer);
    bridge?.close();
    ambientLeg?.close();
    active.delete(callId);
    if (ws.readyState === 1) ws.close(1000, reason.slice(0, 100));
  };

  const start = async (streamId: string, startCallId: string | null) => {
    const rc = await loadRealtimeContext(callId);
    if (!rc || isTerminal(rc.call.status) || rc.call.engine === 'pipeline' || rc.call.provider !== provider) return cleanup('call not eligible for realtime');
    const providerCallId = provider === 'plivo' ? (startCallId ?? rc.call.providerCallId ?? '') : (rc.call.providerCallId ?? startCallId ?? '');
    let leg: MediaLeg = createMediaLeg(provider, ws, streamId);
    const amb = rc.agent.config.ambience;
    if (ambienceActive(amb)) {
      // Continuous ambience bed under the engine audio (also during silence), ducked while the agent speaks.
      ambientLeg = new AmbientMediaLeg(leg, AmbienceMixer.for(amb, Math.floor(Math.random() * 48_000)));
      leg = ambientLeg;
      if (ended) return ambientLeg.close();
      await recordAmbience(callId, rc.call.tenantId, amb, 'realtime_stream');
    }
    const control = providerController(rc.call, providerCallId);
    handlers = createCallHandlers(rc, control, () => bridge, (r) => cleanup(r));
    const cfg = rc.agent.config;
    const onClose = (reason: string) => {
      if (ended || handlers?.ending()) return;
      // Engine dropped while the caller is still on the line: continue on the pipeline instead of dead air.
      void (async () => {
        await addCallEvent(callId, rc.call.tenantId, 'engine.fallback', { engine: 'pipeline', reason: `Realtime engine disconnected (${reason}); continuing with the standard pipeline` });
        await db.update(calls).set({ engine: 'pipeline' }).where(eq(calls.id, callId));
        const p = await getTelephonyByName(provider, rc.call.tenantId);
        await p?.redirect?.(providerCallId, pipelineAnswerUrl(provider, callId)).catch(() => undefined);
        cleanup('engine disconnected');
      })();
    };
    const h: BridgeHandlers = { ...handlers, onClose };
    try {
      if (rc.call.engine === 'elevenlabs_convai') {
        const cred = await resolveCredential('elevenlabs', rc.call.tenantId);
        const apiKey = cred?.secrets.apiKey;
        if (!apiKey) throw new Error('ElevenLabs API key missing');
        bridge = new ElevenLabsBridge({
          getSignedUrl: () => getElevenLabsSignedUrl(apiKey, cfg.realtime.elevenlabsAgentId),
          leg,
          overrides: { prompt: rc.instructions, firstMessage: rc.opening, language: rc.agent.language },
          dynamicVariables: { company: rc.ctx.companyName, first_name: rc.ctx.contact?.firstName ?? '', agent_name: rc.agent.name },
          handlers: h,
        });
      } else {
        const cred = await resolveCredential('openai', rc.call.tenantId);
        const apiKey = cred?.secrets.apiKey;
        if (!apiKey) throw new Error('OpenAI API key missing');
        bridge = new OpenAIRealtimeBridge({
          url: realtimeWsUrl(config.OPENAI_BASE_URL, { model: cfg.realtime.model }),
          apiKey,
          session: buildRealtimeSession({
            model: cfg.realtime.model,
            reasoningEffort: cfg.realtime.reasoningEffort,
            instructions: rc.instructions,
            voice: cfg.realtime.voice,
            silenceMs: cfg.behavior.turnTimeoutSec * 1000,
            mulaw: true,
            allowInterruptions: cfg.behavior.allowInterruptions,
            tools: realtimeTools(cfg.tools, cfg.behavior.escalationEnabled, cfg.booking),
          }),
          leg,
          greeting: rc.opening,
          allowInterruptions: cfg.behavior.allowInterruptions,
          handlers: h,
        });
      }
      await bridge.start();
      await addCallEvent(callId, rc.call.tenantId, 'engine.connected', { engine: rc.call.engine, provider }, `${callId}:engine-connected`);
      maxTimer = setTimeout(() => {
        void control.hangup().catch(() => undefined);
        cleanup('max duration');
      }, cfg.behavior.maxDurationSec * 1000);
    } catch (err) {
      logger.warn({ callId, err: (err as Error).message }, 'realtime engine failed to start');
      onClose((err as Error).message);
    }
  };

  ws.on('message', (data) => {
    const ev = parseMediaMessage(provider, data.toString());
    if (ev.kind === 'media') bridge?.pushCallerAudio(ev.payload);
    else if (ev.kind === 'start' && !starting) {
      starting = true;
      start(ev.streamId, ev.providerCallId).catch((err) => {
        logger.error({ callId, err }, 'realtime session start failed');
        cleanup('start failed');
      });
    } else if (ev.kind === 'stop') cleanup('stream stopped');
  });
  ws.on('close', () => cleanup('socket closed'));
  ws.on('error', () => cleanup('socket error'));
  // Provider must send "start" promptly; otherwise drop the socket.
  setTimeout(() => {
    if (!starting) cleanup('no start event');
  }, 15_000).unref();
}
