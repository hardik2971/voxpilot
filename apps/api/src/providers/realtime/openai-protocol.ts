/**
 * OpenAI Realtime protocol mapping — isolated here so shape changes are a one-file fix.
 *
 * Based on the GA Realtime API (gpt-realtime, 2025-08+):
 *  - client: session.update {session:{type:"realtime", model, instructions, audio:{input:{format, turn_detection, transcription},
 *            output:{format, voice}}, tools, tool_choice}}, input_audio_buffer.append {audio}, response.create {response},
 *            conversation.item.create {item:{type:"function_call_output", call_id, output}}, conversation.item.truncate
 *            {item_id, content_index, audio_end_ms}
 *  - server: response.output_audio.delta {delta,item_id}, response.output_audio_transcript.done {transcript,item_id},
 *            conversation.item.input_audio_transcription.completed {transcript}, input_audio_buffer.speech_started,
 *            response.function_call_arguments.done {call_id,name,arguments} and/or response.done {response:{output:[…function_call]}},
 *            error {error:{message}}
 * gpt-realtime-2 (reasoning model): same session shape plus session.reasoning = {effort: minimal|low|medium|high|xhigh}
 *   (API default "low"); only sent for reasoning-capable models (not part of the gpt-realtime / -mini contract).
 *   Ref: https://developers.openai.com/api/reference/resources/realtime/client-events (RealtimeSessionCreateRequest.reasoning)
 * Beta-era names (response.audio.delta, response.audio_transcript.done) are accepted too.
 * Audio: G.711 μ-law ("audio/pcmu") both ways, which matches Twilio/Plivo media streams byte-for-byte.
 * OpenAI SIP: the codec is negotiated over SIP, so no audio.format is sent in the accept payload.
 */

import { realtimeModelSupportsReasoning, type RealtimeReasoningEffort } from '@voxpilot/shared';

export interface RealtimeSessionOptions {
  model: string;
  /** session.reasoning.effort for reasoning-capable models (gpt-realtime-2); ignored for others. */
  reasoningEffort?: RealtimeReasoningEffort | null;
  instructions: string;
  voice: string;
  /** Caller silence that ends a turn (agent behavior.turnTimeoutSec × 1000). */
  silenceMs: number;
  /** Media-stream bridges use μ-law; SIP sessions leave the codec to SIP negotiation. */
  mulaw: boolean;
  allowInterruptions: boolean;
  tools: RealtimeTool[];
  transcriptionModel?: string;
}

export interface RealtimeTool {
  type: 'function';
  name: string;
  description: string;
  parameters: Record<string, unknown>;
}

/** Function tools mapped onto VoxPilot call actions (see engine/insights + post-call). */
export function realtimeTools(agentTools: string[], escalationEnabled: boolean, booking: { allowReschedule: boolean; allowCancel: boolean } = { allowReschedule: true, allowCancel: true }): RealtimeTool[] {
  const t: RealtimeTool[] = [
    {
      type: 'function',
      name: 'end_call',
      description: 'Hang up the call after you have said goodbye. Use when the conversation is complete or the caller wants to stop.',
      parameters: { type: 'object', properties: { reason: { type: 'string', description: 'Short reason, e.g. "completed", "not interested".' } }, required: [] },
    },
    {
      type: 'function',
      name: 'mark_do_not_call',
      description: 'The caller asked never to be contacted again. Confirm politely, then call this; the call ends afterwards.',
      parameters: { type: 'object', properties: {}, required: [] },
    },
  ];
  if (escalationEnabled) {
    t.push({
      type: 'function',
      name: 'transfer_to_human',
      description: 'Transfer the caller to a human team member when they ask for a person, are upset, or you cannot help safely. Tell the caller you are connecting them first.',
      parameters: { type: 'object', properties: { reason: { type: 'string' } }, required: [] },
    });
  }
  if (agentTools.includes('book_appointment')) {
    const when = { type: 'string', description: 'Day and time, e.g. "Thursday 10am", "tomorrow afternoon", or an ISO time returned by check_availability.' };
    t.push(
      {
        type: 'function',
        name: 'check_availability',
        description: 'Look up free appointment slots before proposing times. Pass the day/time the caller mentioned, or nothing for the next free slots.',
        parameters: { type: 'object', properties: { when }, required: [] },
      },
      {
        type: 'function',
        name: 'book_appointment',
        description: 'Book an appointment once the caller has agreed to a specific day/time. If the slot is taken or outside hours, the result lists the nearest free alternatives to offer instead. Confirm the booked time out loud.',
        parameters: { type: 'object', properties: { when: { ...when, description: 'Date/time the caller agreed to, e.g. "tomorrow 10am".' }, notes: { type: 'string' } }, required: ['when'] },
      },
      {
        type: 'function',
        name: 'find_appointments',
        description: "List this caller's own upcoming appointments.",
        parameters: { type: 'object', properties: {}, required: [] },
      },
    );
    if (booking.allowReschedule) {
      t.push({
        type: 'function',
        name: 'reschedule_appointment',
        description: "Move the caller's upcoming appointment to a new day/time (availability is checked; alternatives are returned if taken).",
        parameters: { type: 'object', properties: { when, appointment_id: { type: 'string', description: 'Id from find_appointments (optional; defaults to the next upcoming one).' }, reason: { type: 'string' } }, required: ['when'] },
      });
    }
    if (booking.allowCancel) {
      t.push({
        type: 'function',
        name: 'cancel_appointment',
        description: "Cancel the caller's upcoming appointment after they confirm. Pass their reason.",
        parameters: { type: 'object', properties: { reason: { type: 'string' }, appointment_id: { type: 'string' } }, required: [] },
      });
    }
  }
  if (agentTools.includes('schedule_callback')) {
    t.push({
      type: 'function',
      name: 'schedule_callback',
      description: 'Schedule a call back when the caller asks to be called later. Confirm the time first.',
      parameters: { type: 'object', properties: { when: { type: 'string' } }, required: ['when'] },
    });
  }
  return t;
}

export function buildRealtimeSession(o: RealtimeSessionOptions) {
  const input: Record<string, unknown> = {
    turn_detection: {
      type: 'server_vad',
      threshold: 0.5,
      prefix_padding_ms: 300,
      silence_duration_ms: Math.round(o.silenceMs),
      create_response: true,
      interrupt_response: o.allowInterruptions,
    },
    transcription: { model: o.transcriptionModel ?? 'gpt-4o-mini-transcribe' },
  };
  const output: Record<string, unknown> = { voice: o.voice };
  if (o.mulaw) {
    input.format = { type: 'audio/pcmu' };
    output.format = { type: 'audio/pcmu' };
  }
  const session: Record<string, unknown> = {
    type: 'realtime',
    model: o.model,
    instructions: o.instructions,
    output_modalities: ['audio'],
    audio: { input, output },
    tools: o.tools,
    tool_choice: 'auto',
  };
  if (realtimeModelSupportsReasoning(o.model)) session.reasoning = { effort: o.reasoningEffort ?? 'low' };
  return session;
}

export type RealtimeServerEvent =
  | { type: 'audio'; delta: string; itemId: string | null }
  | { type: 'speech_started' }
  | { type: 'agent_transcript'; text: string; itemId: string | null }
  | { type: 'caller_transcript'; text: string }
  | { type: 'tool_call'; callId: string; name: string; args: Record<string, unknown> }
  | { type: 'response_done' }
  | { type: 'error'; message: string; code?: string }
  | { type: 'session_ready' }
  | { type: 'ignore' };

function parseArgs(raw: unknown): Record<string, unknown> {
  if (raw && typeof raw === 'object') return raw as Record<string, unknown>;
  try {
    const v = JSON.parse(String(raw ?? '{}'));
    return v && typeof v === 'object' ? v : {};
  } catch {
    return {};
  }
}

/** Normalize one server event. `response.done` may yield several tool calls, hence the array. */
export function parseRealtimeEvent(raw: string): RealtimeServerEvent[] {
  let e: any;
  try {
    e = JSON.parse(raw);
  } catch {
    return [{ type: 'ignore' }];
  }
  switch (e?.type) {
    case 'session.created':
    case 'session.updated':
      return [{ type: 'session_ready' }];
    case 'response.output_audio.delta':
    case 'response.audio.delta':
      return typeof e.delta === 'string' ? [{ type: 'audio', delta: e.delta, itemId: e.item_id ?? null }] : [{ type: 'ignore' }];
    case 'input_audio_buffer.speech_started':
      return [{ type: 'speech_started' }];
    case 'response.output_audio_transcript.done':
    case 'response.audio_transcript.done':
    case 'response.output_text.done':
      return e.transcript || e.text ? [{ type: 'agent_transcript', text: String(e.transcript ?? e.text).trim(), itemId: e.item_id ?? null }] : [{ type: 'ignore' }];
    case 'conversation.item.input_audio_transcription.completed':
      return e.transcript?.trim() ? [{ type: 'caller_transcript', text: String(e.transcript).trim() }] : [{ type: 'ignore' }];
    case 'response.function_call_arguments.done':
      return e.call_id && e.name ? [{ type: 'tool_call', callId: e.call_id, name: e.name, args: parseArgs(e.arguments) }] : [{ type: 'ignore' }];
    case 'response.done': {
      const out: RealtimeServerEvent[] = [];
      for (const item of e.response?.output ?? []) {
        if (item?.type === 'function_call' && item.call_id && item.name) out.push({ type: 'tool_call', callId: item.call_id, name: item.name, args: parseArgs(item.arguments) });
      }
      out.push({ type: 'response_done' });
      return out;
    }
    case 'error':
      return [{ type: 'error', message: String(e.error?.message ?? 'Realtime error'), code: e.error?.code }];
    default:
      return [{ type: 'ignore' }];
  }
}

export const realtimeClient = {
  sessionUpdate: (session: unknown) => ({ type: 'session.update', session }),
  appendAudio: (audio: string) => ({ type: 'input_audio_buffer.append', audio }),
  /** Speak an exact line (used for the compliant opening: greeting + AI/recording disclosures). */
  sayExactly: (text: string) => ({ type: 'response.create', response: { instructions: `Say exactly the following to the caller, word for word, then wait for their reply: "${text.replace(/"/g, "'")}"` } }),
  respond: () => ({ type: 'response.create' }),
  toolOutput: (callId: string, output: unknown) => ({ type: 'conversation.item.create', item: { type: 'function_call_output', call_id: callId, output: JSON.stringify(output) } }),
  truncate: (itemId: string, audioEndMs: number) => ({ type: 'conversation.item.truncate', item_id: itemId, content_index: 0, audio_end_ms: Math.max(0, Math.round(audioEndMs)) }),
};

/** Realtime WebSocket URL derived from OPENAI_BASE_URL (https://api.openai.com/v1 → wss://api.openai.com/v1/realtime). */
export function realtimeWsUrl(baseUrl: string, q: { model?: string; callId?: string }): string {
  const base = baseUrl.replace(/\/$/, '').replace(/^http/i, 'ws');
  const params = new URLSearchParams();
  if (q.callId) params.set('call_id', q.callId);
  else if (q.model) params.set('model', q.model);
  return `${base}/realtime?${params}`;
}
