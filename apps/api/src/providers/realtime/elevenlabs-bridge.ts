import WebSocket from 'ws';
import { logger } from '../../lib/logger';
import { PlaybackClock, type BridgeHandlers, type EngineBridge } from './bridge-types';
import { mulawDurationMs, type MediaLeg } from './media';

/**
 * ElevenLabs Conversational AI bridge.
 *
 * Protocol (ConvAI WebSocket):
 *  client → {type:"conversation_initiation_client_data", conversation_config_override:{agent:{prompt:{prompt},first_message,language}}, dynamic_variables}
 *           {user_audio_chunk:"<base64>"}  {type:"pong",event_id}  {type:"client_tool_result",tool_call_id,result,is_error}
 *  server → conversation_initiation_metadata {conversation_initiation_metadata_event:{conversation_id,agent_output_audio_format,user_input_audio_format}}
 *           audio {audio_event:{audio_base_64,event_id}}  interruption {interruption_event}  ping {ping_event:{event_id,ping_ms}}
 *           user_transcript {user_transcription_event:{user_transcript}}  agent_response {agent_response_event:{agent_response}}
 *           client_tool_call {client_tool_call:{tool_name,tool_call_id,parameters}}
 *
 * REQUIREMENTS on the ElevenLabs agent (configured in the ElevenLabs dashboard):
 *  - Input AND output audio format must be μ-law 8000 Hz ("ulaw_8000") — phone audio is forwarded without transcoding.
 *  - "Overrides" for system prompt, first message and language must be allowed in the agent's Security settings,
 *    otherwise ElevenLabs rejects the session; we then retry once without overrides (agent's own prompt is used).
 *  - Optional client tools named end_call / transfer_to_human / book_appointment / schedule_callback / mark_do_not_call
 *    are mapped onto VoxPilot call actions; scheduling client tools check_availability / find_appointments /
 *    reschedule_appointment / cancel_appointment (params: when, appointment_id, reason) run the conflict-checked
 *    scheduling service and return {status, message, slot, alternatives} for the agent to speak.
 */

const ELEVEN_API = 'https://api.elevenlabs.io';

export async function getElevenLabsSignedUrl(apiKey: string, agentId: string, apiBase = ELEVEN_API): Promise<string> {
  const res = await fetch(`${apiBase}/v1/convai/conversation/get-signed-url?agent_id=${encodeURIComponent(agentId)}`, {
    headers: { 'xi-api-key': apiKey },
    signal: AbortSignal.timeout(10_000),
  });
  if (!res.ok) throw new Error(`ElevenLabs signed URL failed (${res.status})`);
  const json = (await res.json()) as { signed_url?: string };
  if (!json.signed_url) throw new Error('ElevenLabs returned no signed_url');
  return json.signed_url;
}

export interface ElevenLabsBridgeOptions {
  getSignedUrl: () => Promise<string>;
  leg: MediaLeg;
  overrides: { prompt: string; firstMessage: string; language: string };
  dynamicVariables?: Record<string, string>;
  handlers: BridgeHandlers;
}

export class ElevenLabsBridge implements EngineBridge {
  private ws: WebSocket | null = null;
  private clock = new PlaybackClock();
  private closed = false;
  private chain: Promise<void> = Promise.resolve();
  private receivedAudio = false;
  private retried = false;

  constructor(private o: ElevenLabsBridgeOptions) {}

  async start(): Promise<void> {
    await this.connect(true);
  }

  private async connect(withOverrides: boolean): Promise<void> {
    const url = await this.o.getSignedUrl();
    return new Promise((resolve, reject) => {
      const ws = new WebSocket(url);
      this.ws = ws;
      const openedAt = Date.now();
      const timer = setTimeout(() => {
        reject(new Error('ElevenLabs connection timed out'));
        ws.terminate();
      }, 10_000);
      ws.on('open', () => {
        clearTimeout(timer);
        const init: Record<string, unknown> = { type: 'conversation_initiation_client_data', dynamic_variables: this.o.dynamicVariables ?? {} };
        if (withOverrides) {
          init.conversation_config_override = {
            agent: { prompt: { prompt: this.o.overrides.prompt }, first_message: this.o.overrides.firstMessage, language: this.o.overrides.language.slice(0, 2).toLowerCase() },
          };
        }
        ws.send(JSON.stringify(init));
        resolve();
      });
      ws.on('message', (d) => this.onMessage(d.toString()));
      ws.on('error', (err) => {
        clearTimeout(timer);
        this.o.handlers.onError?.(err.message);
        reject(err);
      });
      ws.on('close', (code, reason) => {
        clearTimeout(timer);
        if (this.closed) return this.o.handlers.onClose?.('closed');
        // Overrides not permitted on the ElevenLabs agent → retry once with the agent's own configuration.
        if (withOverrides && !this.retried && !this.receivedAudio && Date.now() - openedAt < 5000) {
          this.retried = true;
          this.o.handlers.onError?.(`ElevenLabs rejected the session overrides (${code} ${reason.toString()}); retrying with the agent's own prompt`);
          this.connect(false).catch((e) => {
            this.closed = true;
            this.o.handlers.onClose?.(`elevenlabs retry failed: ${(e as Error).message}`);
          });
          return;
        }
        this.closed = true;
        this.o.handlers.onClose?.(`elevenlabs closed (${code})`);
      });
    });
  }

  private send(obj: unknown) {
    if (this.ws?.readyState === WebSocket.OPEN) this.ws.send(JSON.stringify(obj));
  }

  pushCallerAudio(b64: string) {
    this.send({ user_audio_chunk: b64 });
  }

  playbackRemainingMs() {
    return this.clock.remaining();
  }

  idle() {
    return this.chain;
  }

  private onMessage(raw: string) {
    let m: any;
    try {
      m = JSON.parse(raw);
    } catch {
      return;
    }
    switch (m?.type) {
      case 'audio': {
        const b64 = m.audio_event?.audio_base_64;
        if (typeof b64 === 'string') {
          this.receivedAudio = true;
          this.o.leg.sendAudio(b64);
          this.clock.push(String(m.audio_event?.event_id ?? ''), mulawDurationMs(b64));
        }
        return;
      }
      case 'interruption':
        this.o.leg.clear();
        this.clock.reset();
        return;
      case 'ping':
        this.send({ type: 'pong', event_id: m.ping_event?.event_id });
        return;
      case 'conversation_initiation_metadata': {
        const meta = m.conversation_initiation_metadata_event ?? {};
        const bad = [meta.user_input_audio_format, meta.agent_output_audio_format].filter((f) => f && f !== 'ulaw_8000');
        if (bad.length) this.o.handlers.onError?.(`ElevenLabs agent audio format must be μ-law 8000 Hz (ulaw_8000); got ${bad.join(', ')}`);
        return;
      }
    }
    this.chain = this.chain.then(async () => {
      try {
        if (m.type === 'user_transcript') {
          const t = String(m.user_transcription_event?.user_transcript ?? '').trim();
          if (t) await this.o.handlers.onCallerText(t);
        } else if (m.type === 'agent_response') {
          const t = String(m.agent_response_event?.agent_response ?? '').trim();
          if (t) await this.o.handlers.onAgentText(t);
        } else if (m.type === 'client_tool_call') {
          const c = m.client_tool_call ?? {};
          const r = await this.o.handlers.onTool(String(c.tool_name ?? ''), (c.parameters ?? {}) as Record<string, unknown>);
          this.send({ type: 'client_tool_result', tool_call_id: c.tool_call_id, result: JSON.stringify(r.output), is_error: false });
        }
      } catch (err) {
        logger.warn({ err: (err as Error).message }, 'elevenlabs event handling failed');
      }
    });
  }

  close() {
    if (this.closed) return;
    this.closed = true;
    try {
      this.ws?.close(1000, 'call ended');
    } catch {
      /* ignore */
    }
  }
}
