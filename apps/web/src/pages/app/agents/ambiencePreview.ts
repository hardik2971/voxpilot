import { AMBIENCE_DUCK_GAIN, ambienceGain, generateAmbienceBed, type AmbientSound } from '@voxpilot/shared';

/**
 * Browser preview of call background sound. Uses the exact procedural bed the API mixes into
 * phone audio (8 kHz), plays it for a few seconds and speaks a sample line over it with the
 * browser's speech synthesis, ducking the ambience while the line plays — like on a call.
 */

let ctx: AudioContext | null = null;
let stopCurrent: (() => void) | null = null;

export function stopAmbiencePreview() {
  stopCurrent?.();
  stopCurrent = null;
}

export async function playAmbiencePreview(sound: AmbientSound, volume: number, opts: { seconds?: number; line?: string; onEnd?: () => void } = {}): Promise<void> {
  stopAmbiencePreview();
  if (sound === 'off') return;
  const AC = window.AudioContext ?? (window as any).webkitAudioContext;
  if (!AC) throw new Error('Audio playback is not supported in this browser');
  ctx ??= new AC();
  await ctx.resume();
  const bed = generateAmbienceBed(sound, 8000);
  const buf = ctx.createBuffer(1, bed.length, 8000);
  buf.getChannelData(0).set(bed);
  const src = ctx.createBufferSource();
  src.buffer = buf;
  src.loop = true;
  const gain = ctx.createGain();
  const level = ambienceGain(volume);
  gain.gain.value = level;
  src.connect(gain).connect(ctx.destination);
  src.start();

  const seconds = opts.seconds ?? 7;
  let done = false;
  const finish = () => {
    if (done) return;
    done = true;
    try {
      gain.gain.setTargetAtTime(0, ctx!.currentTime, 0.08);
      src.stop(ctx!.currentTime + 0.4);
    } catch {
      /* already stopped */
    }
    if ('speechSynthesis' in window) window.speechSynthesis.cancel();
    clearTimeout(timer);
    opts.onEnd?.();
  };
  const timer = setTimeout(finish, seconds * 1000);
  stopCurrent = finish;

  if (opts.line !== '' && 'speechSynthesis' in window) {
    const u = new SpeechSynthesisUtterance(opts.line ?? 'Hi, this is Ava from the support team. Do you have a quick minute?');
    u.onstart = () => !done && gain.gain.setTargetAtTime(level * AMBIENCE_DUCK_GAIN, ctx!.currentTime, 0.05);
    u.onend = () => !done && gain.gain.setTargetAtTime(level, ctx!.currentTime, 0.2);
    // Let the room be heard first.
    setTimeout(() => !done && window.speechSynthesis.speak(u), 900);
  }
}
