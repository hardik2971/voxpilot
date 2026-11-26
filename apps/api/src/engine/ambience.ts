import { AMBIENCE_DUCK_GAIN, ambienceGain, generateAmbienceBed, type AmbientSound } from '@voxpilot/shared';
import type { MediaLeg } from '../providers/realtime/media';
import { addCallEvent } from './call-lifecycle';

/**
 * Background (ambient) audio for calls.
 *
 * Phone media streams carry G.711 μ-law at 8 kHz. Ambience is mixed in the PCM16 domain:
 * μ-law → PCM16, add (ambience × gain × duck) to the agent's speech, clip to int16, re-encode.
 * The procedural beds come from @voxpilot/shared (same generator as the browser preview).
 */

export const SAMPLE_RATE = 8000;
/** 20 ms of 8 kHz μ-law = 160 bytes — the media-stream frame size. */
export const FRAME_SAMPLES = 160;
export const FRAME_MS = 20;

export interface AmbienceSetting {
  sound: AmbientSound;
  volume: number;
}

export function ambienceActive(a: AmbienceSetting | null | undefined): a is AmbienceSetting {
  return !!a && a.sound !== 'off' && a.volume > 0;
}

// ---------------------------------------------------------------- G.711 μ-law

const MULAW_DECODE = new Int16Array(256);
for (let i = 0; i < 256; i++) {
  const u = ~i & 0xff;
  const sign = u & 0x80;
  const exponent = (u >> 4) & 0x07;
  const mantissa = u & 0x0f;
  const magnitude = (((mantissa << 3) + 0x84) << exponent) - 0x84;
  MULAW_DECODE[i] = sign ? -magnitude : magnitude;
}

export function mulawDecodeSample(b: number): number {
  return MULAW_DECODE[b & 0xff]!;
}

export function mulawEncodeSample(sample: number): number {
  const BIAS = 0x84;
  const CLIP = 32635;
  let s = Math.max(-32768, Math.min(32767, Math.round(sample)));
  const sign = s < 0 ? 0x80 : 0;
  if (s < 0) s = -s;
  if (s > CLIP) s = CLIP;
  s += BIAS;
  let exponent = 7;
  for (let mask = 0x4000; (s & mask) === 0 && exponent > 0; mask >>= 1) exponent--;
  const mantissa = (s >> (exponent + 3)) & 0x0f;
  return ~(sign | (exponent << 4) | mantissa) & 0xff;
}

export function mulawToPcm(buf: Uint8Array): Int16Array {
  const out = new Int16Array(buf.length);
  for (let i = 0; i < buf.length; i++) out[i] = MULAW_DECODE[buf[i]!]!;
  return out;
}

export function pcmToMulaw(pcm: Int16Array): Buffer {
  const out = Buffer.alloc(pcm.length);
  for (let i = 0; i < pcm.length; i++) out[i] = mulawEncodeSample(pcm[i]!);
  return out;
}

export const clip16 = (v: number) => (v > 32767 ? 32767 : v < -32768 ? -32768 : Math.round(v));

// ---------------------------------------------------------------- Mixer

/**
 * Stateful ambience mixer: loops the bed, applies volume, and ducks smoothly while the agent speaks.
 * `bed` is a normalized float bed in [-1, 1] at 8 kHz (tests may inject their own).
 */
export class AmbienceMixer {
  private pos: number;
  private duck = 1;
  readonly gain: number;
  constructor(
    private bed: Float32Array,
    volume: number,
    private opts: { duckGain?: number; startOffset?: number } = {},
  ) {
    this.gain = ambienceGain(volume);
    this.pos = bed.length ? Math.abs(Math.floor(opts.startOffset ?? 0)) % bed.length : 0;
  }

  static for(setting: AmbienceSetting, startOffset = 0) {
    return new AmbienceMixer(generateAmbienceBed(setting.sound, SAMPLE_RATE), setting.volume, { startOffset });
  }

  /**
   * Mix `speech` (PCM16, may be null/empty = silence) over the next `length` ambience samples.
   * `speaking` controls ducking (defaults to "speech present"). The duck ramps over one frame.
   */
  mix(speech: Int16Array | null, length = speech?.length ?? FRAME_SAMPLES, speaking = !!speech?.length): Int16Array {
    const out = new Int16Array(length);
    const target = speaking ? (this.opts.duckGain ?? AMBIENCE_DUCK_GAIN) : 1;
    const step = (target - this.duck) / Math.max(1, Math.min(length, FRAME_SAMPLES));
    const n = this.bed.length;
    for (let i = 0; i < length; i++) {
      if (this.duck !== target) this.duck = Math.abs(target - this.duck) <= Math.abs(step) ? target : this.duck + step;
      const amb = n ? this.bed[this.pos]! * 32767 * this.gain * this.duck : 0;
      if (n) this.pos = (this.pos + 1) % n;
      out[i] = clip16((speech && i < speech.length ? speech[i]! : 0) + amb);
    }
    return out;
  }

  /** μ-law in → μ-law out (null = a frame of pure ambience). */
  mixMulaw(speech: Uint8Array | null, length = speech?.length ?? FRAME_SAMPLES): Buffer {
    return pcmToMulaw(this.mix(speech ? mulawToPcm(speech) : null, length, !!speech?.length));
  }
}

// ---------------------------------------------------------------- Realtime: paced media leg

type QueueItem = { kind: 'audio'; data: Buffer } | { kind: 'mark'; name: string };

/**
 * Wraps a provider media leg so that a continuous ambience bed is sent even while nobody speaks.
 * Engine audio (which arrives in bursts, faster than real time) is queued locally and released in
 * real-time 20 ms frames, each mixed over the ambience (ducked while speech is present). A small
 * lead (`leadFrames`) is kept queued at the carrier to absorb timer jitter. `clear()` (barge-in)
 * drops the local queue and the carrier buffer immediately.
 */
export class AmbientMediaLeg implements MediaLeg {
  readonly provider: MediaLeg['provider'];
  private queue: QueueItem[] = [];
  private partial: Buffer = Buffer.alloc(0);
  private sentFrames = 0;
  private startedAt = 0;
  private timer: NodeJS.Timeout | null = null;
  /** Frames since speech was last present (ducking hangover avoids pumping between words). */
  private sinceSpeech = Number.POSITIVE_INFINITY;

  constructor(
    private inner: MediaLeg,
    private mixer: AmbienceMixer,
    private opts: { leadFrames?: number; autoStart?: boolean; now?: () => number } = {},
  ) {
    this.provider = inner.provider;
    if (opts.autoStart !== false) this.start();
  }

  private now() {
    return this.opts.now ? this.opts.now() : Date.now();
  }

  start() {
    if (this.timer) return;
    this.startedAt = this.now();
    this.sentFrames = 0;
    this.pump();
    this.timer = setInterval(() => this.pump(), FRAME_MS);
    this.timer.unref?.();
  }

  sendAudio(b64: string) {
    this.queue.push({ kind: 'audio', data: Buffer.from(b64, 'base64') });
  }

  clear() {
    this.queue = [];
    this.partial = Buffer.alloc(0);
    this.inner.clear();
    // The carrier buffer is now empty: re-prime the lead right away so ambience does not gap.
    this.startedAt = this.now();
    this.sentFrames = 0;
    if (this.timer) this.pump();
  }

  mark(name: string) {
    this.queue.push({ kind: 'mark', name });
  }

  /** Milliseconds of engine audio still waiting locally (not yet released to the carrier). */
  queuedMs() {
    let bytes = this.partial.length;
    for (const q of this.queue) if (q.kind === 'audio') bytes += q.data.length;
    return bytes / 8;
  }

  /** Pull up to one frame of speech from the queue (sending any marks reached on the way). */
  private takeSpeech(): Buffer | null {
    const chunks: Buffer[] = [];
    let have = 0;
    if (this.partial.length) {
      chunks.push(this.partial);
      have = this.partial.length;
      this.partial = Buffer.alloc(0);
    }
    while (have < FRAME_SAMPLES && this.queue.length) {
      const q = this.queue[0]!;
      if (q.kind === 'mark') {
        if (have > 0) break; // mark must follow the audio already taken
        this.queue.shift();
        this.inner.mark(q.name);
        continue;
      }
      this.queue.shift();
      chunks.push(q.data);
      have += q.data.length;
    }
    if (!have) return null;
    const all = chunks.length === 1 ? chunks[0]! : Buffer.concat(chunks);
    if (all.length > FRAME_SAMPLES) this.partial = all.subarray(FRAME_SAMPLES);
    return all.subarray(0, FRAME_SAMPLES);
  }

  /** Emit every frame that is due by now (bounded so a stalled timer cannot burst). */
  pump() {
    const lead = this.opts.leadFrames ?? 3;
    const due = Math.floor((this.now() - this.startedAt) / FRAME_MS) + lead;
    let budget = Math.min(due - this.sentFrames, lead + 10);
    if (due - this.sentFrames > lead + 10) this.sentFrames = due - (lead + 10);
    while (budget-- > 0) {
      const speech = this.takeSpeech();
      if (speech) this.sinceSpeech = 0;
      else this.sinceSpeech++;
      const pcm = speech ? mulawToPcm(speech) : null;
      const frame = pcmToMulaw(this.mixer.mix(pcm, FRAME_SAMPLES, this.sinceSpeech < 10));
      this.inner.sendAudio(frame.toString('base64'));
      this.sentFrames++;
    }
    // Trailing marks with no audio after them.
    while (this.queue.length && this.queue[0]!.kind === 'mark' && !this.partial.length) {
      const q = this.queue.shift() as { kind: 'mark'; name: string };
      this.inner.mark(q.name);
    }
  }

  close() {
    if (this.timer) clearInterval(this.timer);
    this.timer = null;
    this.queue = [];
  }
}

// ---------------------------------------------------------------- Pipeline: mixed TTS clips

/** PCM16 mono WAV container. */
export function pcm16Wav(pcm: Int16Array, sampleRate = SAMPLE_RATE): Buffer {
  const data = Buffer.from(pcm.buffer, pcm.byteOffset, pcm.byteLength);
  const h = Buffer.alloc(44);
  h.write('RIFF', 0);
  h.writeUInt32LE(36 + data.length, 4);
  h.write('WAVE', 8);
  h.write('fmt ', 12);
  h.writeUInt32LE(16, 16);
  h.writeUInt16LE(1, 20);
  h.writeUInt16LE(1, 22);
  h.writeUInt32LE(sampleRate, 24);
  h.writeUInt32LE(sampleRate * 2, 28);
  h.writeUInt16LE(2, 32);
  h.writeUInt16LE(16, 34);
  h.write('data', 36);
  h.writeUInt32LE(data.length, 40);
  return Buffer.concat([h, data]);
}

/**
 * Turn a synthesized μ-law 8 kHz TTS clip into a WAV with ambience underneath: a short ambience
 * lead-in and tail (so the "room" is audible before and after the line) and ducking while speech
 * is present (frame energy above a small threshold).
 */
export function mixAmbienceIntoClip(mulaw: Uint8Array, setting: AmbienceSetting, opts: { leadInMs?: number; tailMs?: number; startOffset?: number } = {}): Buffer {
  const speech = mulawToPcm(mulaw);
  const lead = Math.floor(((opts.leadInMs ?? 350) * SAMPLE_RATE) / 1000);
  const tail = Math.floor(((opts.tailMs ?? 450) * SAMPLE_RATE) / 1000);
  const total = lead + speech.length + tail;
  const mixer = AmbienceMixer.for(setting, opts.startOffset ?? Math.floor(Math.random() * SAMPLE_RATE * 6));
  const out = new Int16Array(total);
  let hang = 99;
  for (let off = 0; off < total; off += FRAME_SAMPLES) {
    const len = Math.min(FRAME_SAMPLES, total - off);
    const frame = new Int16Array(len);
    let energy = 0;
    for (let i = 0; i < len; i++) {
      const si = off + i - lead;
      const v = si >= 0 && si < speech.length ? speech[si]! : 0;
      frame[i] = v;
      energy += v * v;
    }
    const active = Math.sqrt(energy / len) > 300;
    hang = active ? 0 : hang + 1;
    out.set(mixer.mix(frame, len, hang < 10), off);
  }
  return pcm16Wav(out);
}

/** A few seconds of pure ambience as WAV (API preview / diagnostics). */
export function ambienceSampleWav(setting: AmbienceSetting, seconds = 4): Buffer {
  const mixer = AmbienceMixer.for(setting);
  return pcm16Wav(mixer.mix(null, Math.floor(seconds * SAMPLE_RATE), false));
}

// ---------------------------------------------------------------- Call timeline

const MODE_NOTE: Record<'realtime_stream' | 'pipeline_clips' | 'simulated' | 'unsupported', string> = {
  realtime_stream: 'mixed continuously into the media stream',
  pipeline_clips: 'mixed into the agent’s ElevenLabs speech clips (not during listening pauses or carrier-voice fallbacks)',
  simulated: 'simulated call — recorded for reference; real calls mix it into the audio',
  unsupported: 'not available on this transport',
};

/** Put the background-sound setting on the call timeline once per call. */
export async function recordAmbience(callId: string, tenantId: string, setting: AmbienceSetting | null | undefined, mode: keyof typeof MODE_NOTE) {
  if (!ambienceActive(setting)) return;
  await addCallEvent(callId, tenantId, 'audio.ambience', { sound: setting.sound, volume: setting.volume, mode, message: `Background sound: ${setting.sound} at ${setting.volume}% — ${MODE_NOTE[mode]}` }, `${callId}:ambience`);
}
