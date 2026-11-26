import { VOICE_ENGINE_LABELS, VOICE_ENGINES, type VoiceEngine } from '@voxpilot/shared';
import { config } from '../../config';
import { db } from '../../db/client';
import { callEvents, calls } from '../../db/schema';
import { eq } from 'drizzle-orm';
import { isPluginEnabled } from '../../services/plugins';
import { getSettings } from '../../services/settings';
import { resolveCredential } from '../credentials';
import { getTelephony } from '../telephony';
import { twiml } from '../telephony/twilio';
import { plivoXml } from '../telephony/plivo';
import { mediaStreamUrl, mediaWsBase } from './token';

export interface EngineDecision {
  requested: VoiceEngine;
  engine: VoiceEngine;
  /** Why a realtime engine was not used (null when the requested engine runs). */
  reason: string | null;
}

interface ProviderCaps {
  name: string;
  isSimulated: boolean;
  supportsMediaStreams: boolean;
}

/**
 * Decide which audio engine runs a call when it is answered. Any missing prerequisite falls back to the
 * turn-based pipeline (always available) and the reason is recorded on the call timeline.
 */
export async function decideEngine(tenantId: string, agentConfig: { engine?: VoiceEngine; realtime?: { elevenlabsAgentId?: string } }, provider: ProviderCaps, agentType?: string): Promise<EngineDecision> {
  const requested = (agentConfig.engine ?? 'pipeline') as VoiceEngine;
  const fallback = (reason: string): EngineDecision => ({ requested, engine: 'pipeline', reason });
  if (requested === 'pipeline') return { requested, engine: 'pipeline', reason: null };
  // Speech-to-speech engines cannot execute a flow graph node by node (questions, conditions, delays, audio…).
  if (agentType === 'flow') return fallback('Flow agents run node by node on the standard pipeline');
  if (!(await isPluginEnabled('realtime_voice'))) return fallback('Realtime voice is disabled by the platform administrator');
  if (provider.isSimulated) return fallback('Simulated call: realtime engines need a live Twilio or Plivo media stream');
  if (!provider.supportsMediaStreams) return fallback(`${provider.name} does not support bidirectional media streams`);
  if (requested === 'openai_realtime') {
    const c = await resolveCredential('openai', tenantId);
    if (!c?.secrets.apiKey) return fallback('No OpenAI API key is configured for realtime voice');
  }
  if (requested === 'elevenlabs_convai') {
    if (!agentConfig.realtime?.elevenlabsAgentId) return fallback('No ElevenLabs Conversational AI agent ID is set on this agent');
    const c = await resolveCredential('elevenlabs', tenantId);
    if (!c?.secrets.apiKey) return fallback('No ElevenLabs API key is configured');
  }
  return { requested, engine: requested, reason: null };
}

/** Persist the engine on the call and add a timeline event (idempotent per call). */
export async function recordEngine(callId: string, tenantId: string, d: EngineDecision) {
  await db.update(calls).set({ engine: d.engine, updatedAt: new Date() }).where(eq(calls.id, callId));
  await db
    .insert(callEvents)
    .values({
      callId,
      tenantId,
      eventType: d.reason ? 'engine.fallback' : 'engine.selected',
      dedupeKey: `${callId}:engine`,
      payload: { requested: d.requested, engine: d.engine, ...(d.reason ? { reason: d.reason, message: `Using the standard pipeline: ${d.reason}` } : {}) },
    })
    .onConflictDoNothing();
}

/** TwiML that hands the answered call to a realtime engine over a bidirectional Media Stream. */
export function twilioStreamTwiml(callId: string): string {
  const url = mediaStreamUrl(callId, 'twilio');
  return `<Connect><Stream url="${twiml.escape(url)}"><Parameter name="callId" value="${twiml.escape(callId)}"/></Stream></Connect>`;
}

/** Plivo XML equivalent: bidirectional μ-law 8 kHz stream that keeps the call alive while connected. */
export function plivoStreamXml(callId: string, maxDurationSec: number): string {
  const url = mediaStreamUrl(callId, 'plivo');
  return `<Stream bidirectional="true" keepCallAlive="true" contentType="audio/x-mulaw;rate=8000" streamTimeout="${Math.max(60, maxDurationSec + 30)}">${plivoXml.escape(url)}</Stream>`;
}

/** Which engines a tenant can use right now — no secrets, only presence/source. */
export async function engineAvailability(tenantId: string) {
  const [openai, eleven, twilio, plivo, settings, realtimePlugin, sipPlugin] = await Promise.all([
    resolveCredential('openai', tenantId),
    resolveCredential('elevenlabs', tenantId),
    resolveCredential('twilio', tenantId),
    resolveCredential('plivo', tenantId),
    getSettings(),
    isPluginEnabled('realtime_voice'),
    isPluginEnabled('sip_trunking'),
  ]);
  const telephony = await getTelephony(tenantId).catch(() => null);
  const mediaStreams = !!telephony && !telephony.isSimulated && telephony.supportsMediaStreams;
  const cred = (c: Awaited<ReturnType<typeof resolveCredential>>, k: string) => ({ configured: !!c?.secrets[k], source: c?.secrets[k] ? c.source : null });
  const creds = { openai: cred(openai, 'apiKey'), elevenlabs: cred(eleven, 'apiKey'), twilio: cred(twilio, 'accountSid'), plivo: { ...cred(plivo, 'authId'), enabled: settings.featureFlags.plivo } };

  const engines = VOICE_ENGINES.map((id) => {
    const reasons: string[] = [];
    if (id !== 'pipeline') {
      if (!realtimePlugin) reasons.push('Realtime voice is disabled by the platform administrator');
      if (!mediaStreams) reasons.push(telephony?.isSimulated ? 'Calls are simulated — connect Twilio or Plivo for media streams' : 'No telephony provider with media streams is connected');
      if (id === 'openai_realtime' && !creds.openai.configured) reasons.push('Add an OpenAI API key (Integrations or Super Admin → Providers)');
      if (id === 'elevenlabs_convai' && !creds.elevenlabs.configured) reasons.push('Add an ElevenLabs API key');
    }
    return { id, ...VOICE_ENGINE_LABELS[id], available: reasons.length === 0, reasons };
  });
  const openaiProject = config.OPENAI_PROJECT_ID || null;
  return {
    engines,
    telephony: { provider: telephony?.name ?? null, simulated: telephony?.isSimulated ?? true, mediaStreams },
    credentials: creds,
    plugins: { realtimeVoice: realtimePlugin, sipTrunking: sipPlugin },
    openaiSip: {
      webhookUrl: `${config.webhookBaseUrl}/api/v1/webhooks/openai/sip`,
      webhookSecretConfigured: !!config.OPENAI_SIP_WEBHOOK_SECRET,
      projectId: openaiProject,
      sipUri: openaiProject ? `sip:${openaiProject}@sip.api.openai.com;transport=tls` : null,
    },
    mediaStreamBase: `${mediaWsBase()}/media/{twilio|plivo}`,
    notes: {
      elevenlabs: 'The ElevenLabs agent must use μ-law 8000 Hz for both input and output audio, and allow prompt/first-message/language overrides.',
    },
  };
}
