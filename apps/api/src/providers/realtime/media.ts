import type { WebSocket } from 'ws';
import type { MediaProvider } from './token';

/**
 * Provider media-stream protocol mapping (Twilio Media Streams / Plivo Audio Streams).
 * Both carry base64 G.711 μ-law 8 kHz mono frames, which is what the realtime engines are configured for,
 * so audio is forwarded without transcoding.
 *
 * Twilio (bidirectional <Connect><Stream>):
 *   in : {event:"connected"} {event:"start",start:{streamSid,callSid,customParameters}} {event:"media",media:{payload}}
 *        {event:"mark",mark:{name}} {event:"stop"}
 *   out: {event:"media",streamSid,media:{payload}} {event:"clear",streamSid} {event:"mark",streamSid,mark:{name}}
 * Plivo (<Stream bidirectional="true">):
 *   in : {event:"start",start:{streamId,callId}} {event:"media",media:{payload,track}} {event:"playedStream",name} {event:"stop"}
 *   out: {event:"playAudio",media:{contentType:"audio/x-mulaw",sampleRate:8000,payload}} {event:"clearAudio",streamId}
 *        {event:"checkpoint",streamId,name}
 */
export type MediaEvent =
  | { kind: 'start'; streamId: string; providerCallId: string | null; params: Record<string, string> }
  | { kind: 'media'; payload: string }
  | { kind: 'mark'; name: string }
  | { kind: 'stop' }
  | { kind: 'other' };

export function parseMediaMessage(provider: MediaProvider, raw: string): MediaEvent {
  let m: any;
  try {
    m = JSON.parse(raw);
  } catch {
    return { kind: 'other' };
  }
  switch (m?.event) {
    case 'start':
      return provider === 'twilio'
        ? { kind: 'start', streamId: String(m.start?.streamSid ?? m.streamSid ?? ''), providerCallId: m.start?.callSid ?? null, params: m.start?.customParameters ?? {} }
        : { kind: 'start', streamId: String(m.start?.streamId ?? m.streamId ?? ''), providerCallId: m.start?.callId ?? null, params: m.extra_headers ?? {} };
    case 'media':
      if (m.media?.track && !['inbound', 'inbound_track'].includes(m.media.track)) return { kind: 'other' };
      return typeof m.media?.payload === 'string' ? { kind: 'media', payload: m.media.payload } : { kind: 'other' };
    case 'mark':
      return { kind: 'mark', name: String(m.mark?.name ?? '') };
    case 'playedStream':
      return { kind: 'mark', name: String(m.name ?? '') };
    case 'stop':
      return { kind: 'stop' };
    default:
      return { kind: 'other' };
  }
}

/** Outbound side of a provider media stream. */
export interface MediaLeg {
  readonly provider: MediaProvider;
  sendAudio(b64: string): void;
  /** Stop playback of everything queued (barge-in). */
  clear(): void;
  mark(name: string): void;
}

export function createMediaLeg(provider: MediaProvider, ws: Pick<WebSocket, 'send' | 'readyState'>, streamId: string): MediaLeg {
  const send = (obj: unknown) => {
    if (ws.readyState === 1) ws.send(JSON.stringify(obj));
  };
  if (provider === 'twilio') {
    return {
      provider,
      sendAudio: (payload) => send({ event: 'media', streamSid: streamId, media: { payload } }),
      clear: () => send({ event: 'clear', streamSid: streamId }),
      mark: (name) => send({ event: 'mark', streamSid: streamId, mark: { name } }),
    };
  }
  return {
    provider,
    sendAudio: (payload) => send({ event: 'playAudio', media: { contentType: 'audio/x-mulaw', sampleRate: 8000, payload } }),
    clear: () => send({ event: 'clearAudio', streamId }),
    mark: (name) => send({ event: 'checkpoint', streamId, name }),
  };
}

/** μ-law 8 kHz: 8000 bytes per second → 8 bytes per millisecond. */
export function mulawDurationMs(b64: string): number {
  const bytes = Math.floor((b64.length * 3) / 4) - (b64.endsWith('==') ? 2 : b64.endsWith('=') ? 1 : 0);
  return bytes / 8;
}
