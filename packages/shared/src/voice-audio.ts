import { z } from 'zod';
import type { AmbientSound } from './constants';

/**
 * Procedural ambience beds (background sound for calls) and voice-cloning contracts.
 *
 * Ambience is synthesized in code from a seeded PRNG — no third-party audio is shipped. The same
 * generator runs on the API (mixed into phone audio at 8 kHz) and in the browser (settings preview),
 * so what users preview is what callers hear. Beds are normalized to a fixed RMS so the 0–100 volume
 * setting means the same loudness for every sound.
 */

export const AMBIENCE_LOOP_SEC = 8;
/** Bed RMS at volume 100 (≈ −18 dBFS); volume scales linearly from there. */
export const AMBIENCE_TARGET_RMS = 0.125;
/** Ambience gain while the agent is speaking (≈ −4.4 dB). */
export const AMBIENCE_DUCK_GAIN = 0.6;

function mulberry32(seed: number) {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

/** RBJ band-pass biquad (constant 0 dB peak gain) with a settable centre frequency. */
class BandPass {
  private x1 = 0;
  private x2 = 0;
  private y1 = 0;
  private y2 = 0;
  private b0 = 0;
  private b2 = 0;
  private a1 = 0;
  private a2 = 0;
  constructor(
    private sr: number,
    freq: number,
    private q: number,
  ) {
    this.set(freq);
  }
  set(freq: number) {
    const w = (2 * Math.PI * Math.min(freq, this.sr * 0.45)) / this.sr;
    const alpha = Math.sin(w) / (2 * this.q);
    const a0 = 1 + alpha;
    this.b0 = alpha / a0;
    this.b2 = -alpha / a0;
    this.a1 = (-2 * Math.cos(w)) / a0;
    this.a2 = (1 - alpha) / a0;
  }
  run(x: number) {
    const y = this.b0 * x + this.b2 * this.x2 - this.a1 * this.y1 - this.a2 * this.y2;
    this.x2 = this.x1;
    this.x1 = x;
    this.y2 = this.y1;
    this.y1 = y;
    return y;
  }
}

const onePole = (sr: number, cutoff: number) => {
  const k = Math.exp((-2 * Math.PI * cutoff) / sr);
  let y = 0;
  return (x: number) => (y = (1 - k) * x + k * y);
};

/** One distant talker: glottal buzz + breath through two moving formants, chopped into syllables and phrases. */
function talker(out: Float32Array, sr: number, rnd: () => number, level: number) {
  const f1 = new BandPass(sr, 500, 4);
  const f2 = new BandPass(sr, 1500, 6);
  const muffle = onePole(sr, 1800 + rnd() * 900);
  let pitch = 95 + rnd() * 130;
  let phase = 0;
  let sylLeft = 0;
  let sylLen = 1;
  let sylAmp = 0;
  let pause = Math.floor(rnd() * sr * 1.5);
  let env = 0;
  for (let i = 0; i < out.length; i++) {
    if (pause > 0) pause--;
    else if (sylLeft <= 0) {
      // New syllable; ~12% chance of a phrase break.
      if (rnd() < 0.12) pause = Math.floor(sr * (0.25 + rnd() * 1.1));
      sylLen = Math.floor(sr * (0.11 + rnd() * 0.17));
      sylLeft = sylLen;
      sylAmp = 0.45 + rnd() * 0.55;
      f1.set(300 + rnd() * 550);
      f2.set(900 + rnd() * 1300);
      pitch = Math.max(80, Math.min(260, pitch * (0.93 + rnd() * 0.14)));
    }
    let target = 0;
    if (pause <= 0 && sylLeft > 0) {
      const p = 1 - sylLeft / sylLen;
      target = sylAmp * Math.sin(Math.PI * p);
      sylLeft--;
    }
    env += (target - env) * 0.02;
    phase += pitch / sr;
    if (phase >= 1) phase -= 1;
    const src = (phase * 2 - 1) * 0.7 + (rnd() * 2 - 1) * 0.3;
    out[i]! += muffle(f1.run(src) * 1.4 + f2.run(src) * 0.8) * env * level;
  }
}

function brownNoise(out: Float32Array, rnd: () => number, level: number) {
  let b = 0;
  for (let i = 0; i < out.length; i++) {
    b = (b + (rnd() * 2 - 1) * 0.02) * 0.998;
    out[i]! += b * level * 8;
  }
}

function hiss(out: Float32Array, sr: number, rnd: () => number, level: number, cutoff = 3000) {
  const lp = onePole(sr, cutoff);
  const hp = onePole(sr, 250);
  for (let i = 0; i < out.length; i++) {
    const x = lp(rnd() * 2 - 1);
    out[i]! += (x - hp(x)) * level;
  }
}

/** Short decaying noise bursts in typing runs. */
function keyboard(out: Float32Array, sr: number, rnd: () => number, level: number) {
  const bp = new BandPass(sr, 2400, 1.5);
  let i = Math.floor(rnd() * sr);
  while (i < out.length) {
    const keys = 4 + Math.floor(rnd() * 14);
    for (let k = 0; k < keys && i < out.length; k++) {
      const amp = level * (0.5 + rnd() * 0.5);
      const len = Math.floor(sr * 0.018);
      for (let j = 0; j < len && i + j < out.length; j++) out[i + j]! += bp.run((rnd() * 2 - 1) * amp * Math.exp(-j / (sr * 0.004)));
      i += Math.floor(sr * (0.08 + rnd() * 0.14));
    }
    i += Math.floor(sr * (0.8 + rnd() * 2.5));
  }
}

/** Cup/cutlery clinks: a few inharmonic partials with fast decay. */
function clinks(out: Float32Array, sr: number, rnd: () => number, level: number, perSec: number) {
  const count = Math.max(1, Math.round((out.length / sr) * perSec));
  for (let c = 0; c < count; c++) {
    const at = Math.floor(rnd() * out.length);
    const base = 1700 + rnd() * 1300;
    const amp = level * (0.4 + rnd() * 0.6);
    const len = Math.floor(sr * 0.35);
    for (let j = 0; j < len && at + j < out.length; j++) {
      const t = j / sr;
      const v = Math.sin(2 * Math.PI * base * t) + 0.5 * Math.sin(2 * Math.PI * base * 2.76 * t) + 0.25 * Math.sin(2 * Math.PI * Math.min(base * 1.51, sr * 0.45) * t);
      out[at + j]! += v * amp * Math.exp(-t * 18);
    }
  }
}

function normalize(buf: Float32Array, rms: number, peak = 0.6) {
  let sum = 0;
  for (const v of buf) sum += v * v;
  const cur = Math.sqrt(sum / Math.max(1, buf.length)) || 1;
  const g = rms / cur;
  for (let i = 0; i < buf.length; i++) {
    const v = buf[i]! * g;
    // Soft-limit rare transients (clinks) so they never dominate.
    buf[i] = Math.abs(v) > peak ? Math.sign(v) * (peak + Math.tanh((Math.abs(v) - peak) * 4) * 0.1) : v;
  }
  return buf;
}

const bedCache = new Map<string, Float32Array>();

/**
 * Seamlessly looping ambience bed in [-1, 1] at `sampleRate`, normalized to AMBIENCE_TARGET_RMS.
 * Deterministic for a given (sound, sampleRate). Returns an empty array for 'off'.
 */
export function generateAmbienceBed(sound: AmbientSound, sampleRate = 8000, seconds = AMBIENCE_LOOP_SEC): Float32Array {
  if (sound === 'off') return new Float32Array(0);
  const key = `${sound}:${sampleRate}:${seconds}`;
  const hit = bedCache.get(key);
  if (hit) return hit;
  const n = Math.floor(sampleRate * seconds);
  const fade = Math.floor(sampleRate * 0.5);
  const raw = new Float32Array(n + fade);
  const seed = { office: 11, call_center: 23, cafe: 37, soft_static: 41 }[sound];
  const rnd = mulberry32(seed * 7919 + sampleRate);
  const sr = sampleRate;
  switch (sound) {
    case 'office':
      brownNoise(raw, rnd, 0.5);
      hiss(raw, sr, rnd, 0.05, 1500);
      for (let v = 0; v < 2; v++) talker(raw, sr, rnd, 0.35);
      keyboard(raw, sr, rnd, 0.5);
      break;
    case 'call_center':
      brownNoise(raw, rnd, 0.35);
      for (let v = 0; v < 7; v++) talker(raw, sr, rnd, 0.45 + rnd() * 0.3);
      keyboard(raw, sr, rnd, 0.2);
      break;
    case 'cafe':
      brownNoise(raw, rnd, 0.45);
      hiss(raw, sr, rnd, 0.05, 2500);
      for (let v = 0; v < 5; v++) talker(raw, sr, rnd, 0.4 + rnd() * 0.3);
      clinks(raw, sr, rnd, 0.9, 0.6);
      break;
    case 'soft_static': {
      hiss(raw, sr, rnd, 1, 3200);
      // Occasional faint crackle.
      for (let c = 0; c < Math.round(seconds * 3); c++) {
        const at = Math.floor(rnd() * raw.length);
        raw[at] = raw[at]! + (rnd() * 2 - 1) * 2;
      }
      break;
    }
  }
  // Crossfade the tail into the head so the loop has no seam.
  const out = raw.slice(0, n);
  for (let i = 0; i < fade; i++) {
    const w = i / fade;
    out[i] = raw[i]! * w + raw[n + i]! * (1 - w);
  }
  normalize(out, AMBIENCE_TARGET_RMS);
  bedCache.set(key, out);
  return out;
}

/** Linear gain applied to a normalized bed for a 0–100 volume setting. */
export function ambienceGain(volume: number): number {
  return Math.max(0, Math.min(100, Number.isFinite(volume) ? volume : 0)) / 100;
}

// ---------------------------------------------------------------- Voice cloning

export const VOICE_CLONE_LIMITS = {
  maxFiles: 10,
  maxFileBytes: 10 * 1024 * 1024,
  maxTotalBytes: 40 * 1024 * 1024,
  /** Accepted sample types (extension → MIME). */
  types: {
    mp3: 'audio/mpeg',
    wav: 'audio/wav',
    m4a: 'audio/mp4',
    ogg: 'audio/ogg',
    webm: 'audio/webm',
    flac: 'audio/flac',
  } as Record<string, string>,
  /** Default per-tenant cap when the plan does not set limits.voiceClones. */
  defaultPerTenant: 10,
};

export const VOICE_CLONE_CONSENT_STATEMENT =
  'I confirm that I have the explicit, informed consent of the person whose voice is in these recordings to create and use an AI clone of their voice, or that the voice is my own.';

/** Multipart text fields of POST /providers/voices/clones (booleans arrive as strings). */
export const voiceCloneCreateSchema = z.object({
  name: z.string().trim().min(2).max(60),
  description: z.string().trim().max(300).default(''),
  consentConfirmed: z.union([z.literal(true), z.literal('true'), z.literal('on'), z.literal('1')], { message: 'Consent attestation is required to clone a voice' }),
  consentGivenBy: z.string().trim().min(2, 'Enter the name of the person who consented').max(120),
  removeBackgroundNoise: z
    .union([z.boolean(), z.enum(['true', 'false', 'on', '1', '0'])])
    .optional()
    .transform((v) => v === true || v === 'true' || v === 'on' || v === '1'),
});
export const voiceCloneUpdateSchema = z.object({
  name: z.string().trim().min(2).max(60).optional(),
  description: z.string().trim().max(300).optional(),
});
