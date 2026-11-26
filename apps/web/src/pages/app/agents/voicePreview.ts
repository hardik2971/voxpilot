import { api } from '../../../lib/api';

export interface VoiceInfo {
  voiceId: string;
  name: string;
  provider: 'elevenlabs' | 'simulator';
  category: string;
  description: string;
  gender?: string;
  accent?: string;
  age?: string;
  useCase?: string;
  languages: string[];
  previewUrl?: string | null;
  models: string[];
  /** Tenant-owned cloned voice (voice_clones id). */
  cloneId?: string;
  sandbox?: boolean;
  baseVoiceId?: string | null;
}

export interface VoicesResponse {
  items: VoiceInfo[];
  source: 'elevenlabs' | 'demo';
  error?: string;
  models: { id: string; label: string; languages: string }[];
}

let current: HTMLAudioElement | null = null;

export function stopPreview() {
  current?.pause();
  current = null;
  if (typeof window !== 'undefined' && 'speechSynthesis' in window) window.speechSynthesis.cancel();
}

function speakLocally(text: string, voice: Pick<VoiceInfo, 'gender' | 'accent'>, rate = 1): Promise<void> {
  return new Promise((resolve) => {
    if (!('speechSynthesis' in window)) return resolve();
    const synth = window.speechSynthesis;
    const u = new SpeechSynthesisUtterance(text);
    const all = synth.getVoices().filter((v) => v.lang.startsWith('en'));
    const accentLang: Record<string, string> = { British: 'en-GB', Australian: 'en-AU', Indian: 'en-IN', American: 'en-US' };
    const want = accentLang[voice.accent ?? ''] ?? 'en-US';
    const femaleHint = /female|zira|samantha|susan|hazel|libby|aria|jenny|sonia|natasha|karen|moira|tessa|victoria|google uk english female/i;
    const maleHint = /male|david|mark|george|guy|ryan|daniel|alex|fred|google uk english male/i;
    const byGender = all.filter((v) => (voice.gender === 'male' ? maleHint.test(v.name) && !/female/i.test(v.name) : femaleHint.test(v.name)));
    u.voice = byGender.find((v) => v.lang === want) ?? byGender[0] ?? all.find((v) => v.lang === want) ?? all[0] ?? null;
    u.rate = rate;
    u.pitch = voice.gender === 'male' ? 0.9 : 1.05;
    u.onend = () => resolve();
    u.onerror = () => resolve();
    synth.cancel();
    synth.speak(u);
  });
}

/** Play a voice preview: provider sample → server TTS → browser speech synthesis fallback. */
export async function playVoicePreview(voice: VoiceInfo, text?: string, settings?: Record<string, unknown>): Promise<'provider' | 'tts' | 'browser'> {
  stopPreview();
  const line = text ?? `Hi there! I'm ${voice.name}. This is a quick preview of how I'll sound on your calls.`;
  if (voice.previewUrl && !text) {
    current = new Audio(voice.previewUrl);
    await current.play();
    return 'provider';
  }
  try {
    const res = await api.raw('POST', '/providers/voices/preview', { voiceId: voice.voiceId, text: line, settings });
    if (res.status !== 204 && (res.headers.get('content-type') ?? '').startsWith('audio')) {
      const blob = await res.blob();
      current = new Audio(URL.createObjectURL(blob));
      await current.play();
      return 'tts';
    }
  } catch {
    /* fall through to browser speech */
  }
  await speakLocally(line, voice, Number(settings?.speed ?? 1));
  return 'browser';
}
