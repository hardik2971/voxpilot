/**
 * Generates placeholder audio for SIMULATED calls (no real call audio exists). The waveform is
 * a soft two-voice tonal pattern that follows the transcript's turn timing so the player,
 * scrubbing and signed-URL access flow can be demonstrated. Real calls store provider audio.
 */
export function simulatedCallWav(segments: { speaker: string; startSec: number; endSec: number }[], totalSec: number): Buffer {
  const rate = 8000;
  const seconds = Math.max(3, Math.min(totalSec || 10, 900));
  const n = Math.floor(seconds * rate);
  const data = Buffer.alloc(n);
  data.fill(128);
  for (const s of segments) {
    const base = s.speaker === 'agent' ? 210 : 150;
    const start = Math.floor(s.startSec * rate);
    const end = Math.min(n, Math.floor(s.endSec * rate));
    for (let i = start; i < end; i++) {
      const t = i / rate;
      const syllable = Math.max(0, Math.sin(Math.PI * ((t * 4.2) % 1))) ** 2; // ~4 syllables/sec
      const pitch = base * (1 + 0.06 * Math.sin(2 * Math.PI * 0.7 * t));
      const v = (Math.sin(2 * Math.PI * pitch * t) * 0.6 + Math.sin(2 * Math.PI * pitch * 2 * t) * 0.25 + Math.sin(2 * Math.PI * pitch * 3 * t) * 0.1) * syllable * 38;
      data[i] = Math.max(0, Math.min(255, Math.round(128 + v)));
    }
  }
  const header = Buffer.alloc(44);
  header.write('RIFF', 0);
  header.writeUInt32LE(36 + n, 4);
  header.write('WAVE', 8);
  header.write('fmt ', 12);
  header.writeUInt32LE(16, 16);
  header.writeUInt16LE(1, 20); // PCM
  header.writeUInt16LE(1, 22); // mono
  header.writeUInt32LE(rate, 24);
  header.writeUInt32LE(rate, 28);
  header.writeUInt16LE(1, 32);
  header.writeUInt16LE(8, 34);
  header.write('data', 36);
  header.writeUInt32LE(n, 40);
  return Buffer.concat([header, data]);
}
