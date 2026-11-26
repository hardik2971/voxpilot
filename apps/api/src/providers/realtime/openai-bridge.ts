import WebSocket from 'ws';
import { logger } from '../../lib/logger';
import { PlaybackClock, type BridgeHandlers, type EngineBridge } from './bridge-types';
import { mulawDurationMs, type MediaLeg } from './media';
import { parseRealtimeEvent, realtimeClient } from './openai-protocol';

export interface OpenAIBridgeOptions {
  /** wss://api.openai.com/v1/realtime?model=… (media streams) or ?call_id=… (SIP sideband). */
  url: string;
  apiKey: string;
  /** Session config; omitted for the SIP sideband (the session was configured on accept). */
  session?: Record<string, unknown> | null;
  /** Phone leg for audio; absent for OpenAI SIP where audio flows directly between the carrier and OpenAI. */
  leg?: MediaLeg | null;
  /** Opening line spoken first (greeting + disclosures). */
  greeting?: string | null;
  allowInterruptions: boolean;
  handlers: BridgeHandlers;
  connectTimeoutMs?: number;
}

/** Bridges a phone media stream (or SIP sideband) to an OpenAI Realtime session. */
export class OpenAIRealtimeBridge implements EngineBridge {
  private ws: WebSocket | null = null;
  private clock = new PlaybackClock();
  private seenToolCalls = new Set<string>();
  private closed = false;
  /** Transcript/tool handlers run in order; audio is never queued behind them. */
  private chain: Promise<void> = Promise.resolve();

  constructor(private o: OpenAIBridgeOptions) {}

  start(): Promise<void> {
    return new Promise((resolve, reject) => {
      const ws = new WebSocket(this.o.url, { headers: { Authorization: `Bearer ${this.o.apiKey}` } });
      this.ws = ws;
      const timer = setTimeout(() => {
        reject(new Error('OpenAI Realtime connection timed out'));
        ws.terminate();
      }, this.o.connectTimeoutMs ?? 10_000);
      ws.on('open', () => {
        clearTimeout(timer);
        if (this.o.session) this.send(realtimeClient.sessionUpdate(this.o.session));
        if (this.o.greeting) this.send(realtimeClient.sayExactly(this.o.greeting));
        resolve();
      });
      ws.on('message', (data) => this.onMessage(data.toString()));
      ws.on('error', (err) => {
        clearTimeout(timer);
        this.o.handlers.onError?.(err.message);
        reject(err);
      });
      ws.on('close', (code, reason) => {
        clearTimeout(timer);
        this.closed = true;
        this.o.handlers.onClose?.(`openai closed (${code}${reason.length ? `: ${reason.toString()}` : ''})`);
      });
    });
  }

  private send(obj: unknown) {
    if (this.ws?.readyState === WebSocket.OPEN) this.ws.send(JSON.stringify(obj));
  }

  pushCallerAudio(b64: string) {
    this.send(realtimeClient.appendAudio(b64));
  }

  playbackRemainingMs() {
    return this.clock.remaining();
  }

  /** Resolves when all queued transcript/tool work has been processed (used by tests and graceful shutdown). */
  idle() {
    return this.chain;
  }

  private onMessage(raw: string) {
    for (const ev of parseRealtimeEvent(raw)) {
      if (ev.type === 'audio' || ev.type === 'speech_started') this.handle(ev);
      else this.chain = this.chain.then(() => this.handle(ev));
    }
  }

  private async handle(ev: ReturnType<typeof parseRealtimeEvent>[number]) {
    {
      try {
        switch (ev.type) {
          case 'audio':
            if (this.o.leg) {
              this.o.leg.sendAudio(ev.delta);
              this.clock.push(ev.itemId, mulawDurationMs(ev.delta));
            }
            break;
          case 'speech_started':
            // Barge-in: stop what the caller is hearing and tell OpenAI how much of the reply was actually played.
            if (this.o.leg && this.o.allowInterruptions && this.clock.remaining() > 0) {
              this.o.leg.clear();
              if (this.clock.itemId) this.send(realtimeClient.truncate(this.clock.itemId, this.clock.playedOfItem()));
              this.clock.reset();
            }
            break;
          case 'agent_transcript':
            if (ev.text) await this.o.handlers.onAgentText(ev.text);
            break;
          case 'caller_transcript':
            await this.o.handlers.onCallerText(ev.text);
            break;
          case 'tool_call': {
            if (this.seenToolCalls.has(ev.callId)) break;
            this.seenToolCalls.add(ev.callId);
            const result = await this.o.handlers.onTool(ev.name, ev.args);
            this.send(realtimeClient.toolOutput(ev.callId, result.output));
            if (result.followUp === 'respond') this.send(realtimeClient.respond());
            break;
          }
          case 'error':
            logger.warn({ message: ev.message, code: ev.code }, 'openai realtime error event');
            this.o.handlers.onError?.(ev.message);
            break;
          default:
            break;
        }
      } catch (err) {
        logger.warn({ err: (err as Error).message }, 'openai realtime event handling failed');
      }
    }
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
