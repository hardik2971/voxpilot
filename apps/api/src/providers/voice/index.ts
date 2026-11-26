import { and, eq, sql } from 'drizzle-orm';
import { db } from '../../db/client';
import { providerAccounts } from '../../db/schema';
import { decryptJson } from '../../lib/crypto';
import { resolveCredential } from '../credentials';
import { PRIVATE_VOICE_CATEGORIES, cloneByVoiceId, foreignCloneIds, tenantClones, type CloneRow } from './clones';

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
  /** Set for the tenant's own cloned voices (voice_clones.id). */
  cloneId?: string;
  /** Sandbox clone (no ElevenLabs key): speaks with baseVoiceId. */
  sandbox?: boolean;
  baseVoiceId?: string | null;
}

export interface VoiceSettings {
  model: string;
  stability: number;
  similarityBoost: number;
  style: number;
  speed: number;
}

export const EL_BASE = 'https://api.elevenlabs.io';
export const ELEVENLABS_MODELS = [
  { id: 'eleven_flash_v2_5', label: 'Flash v2.5 — lowest latency', languages: 'multilingual' },
  { id: 'eleven_turbo_v2_5', label: 'Turbo v2.5 — fast, multilingual', languages: 'multilingual' },
  { id: 'eleven_multilingual_v2', label: 'Multilingual v2 — 29 languages, highest stability', languages: 'multilingual' },
  { id: 'eleven_v3', label: 'Eleven v3 — most expressive (70+ languages)', languages: 'multilingual' },
];

/**
 * Demo voice catalog used ONLY when no ElevenLabs key is configured, so the product can be
 * explored offline. Real deployments always fetch the live provider catalog (catalogs change).
 */
const DEMO_VOICES: VoiceInfo[] = [
  ['demo-aria', 'Aria', 'female', 'American', 'young', 'Warm, confident sales voice', 'conversational'],
  ['demo-marcus', 'Marcus', 'male', 'American', 'middle aged', 'Calm, trustworthy advisor', 'conversational'],
  ['demo-sofia', 'Sofia', 'female', 'British', 'young', 'Bright and articulate', 'customer support'],
  ['demo-james', 'James', 'male', 'British', 'middle aged', 'Polished executive tone', 'narration'],
  ['demo-priya', 'Priya', 'female', 'Indian', 'young', 'Friendly and clear', 'conversational'],
  ['demo-lucas', 'Lucas', 'male', 'Australian', 'young', 'Upbeat and energetic', 'sales'],
  ['demo-elena', 'Elena', 'female', 'Spanish', 'middle aged', 'Empathetic, reassuring', 'customer support'],
  ['demo-noah', 'Noah', 'male', 'American', 'old', 'Deep, measured, authoritative', 'narration'],
].map(([voiceId, name, gender, accent, age, description, useCase]) => ({
  voiceId: voiceId!,
  name: name!,
  provider: 'simulator' as const,
  category: 'demo',
  description: description!,
  gender,
  accent,
  age,
  useCase,
  languages: accent === 'Spanish' ? ['es', 'en'] : ['en'],
  previewUrl: null,
  models: ELEVENLABS_MODELS.map((m) => m.id),
}));

let catalogCache: { at: number; key: string; voices: VoiceInfo[] } | null = null;

/** Pick the healthiest ElevenLabs key: pool keys (least loaded first), else tenant/platform/env. */
export async function getElevenLabsKey(tenantId?: string | null): Promise<{ apiKey: string; accountId: string | null } | null> {
  const pool = await db
    .select()
    .from(providerAccounts)
    .where(and(eq(providerAccounts.provider, 'elevenlabs'), eq(providerAccounts.isPool, true), eq(providerAccounts.status, 'active'), sql`${providerAccounts.currentLoad} < ${providerAccounts.maxConcurrency}`))
    .orderBy(sql`${providerAccounts.currentLoad}::float / greatest(${providerAccounts.maxConcurrency}, 1)`)
    .limit(1);
  if (pool[0]) return { apiKey: decryptJson<{ apiKey: string }>(pool[0].encryptedSecret).apiKey, accountId: pool[0].id };
  const cred = await resolveCredential('elevenlabs', tenantId);
  return cred?.secrets.apiKey ? { apiKey: cred.secrets.apiKey, accountId: cred.accountId } : null;
}

export function cloneVoiceInfo(c: CloneRow): VoiceInfo {
  const sandbox = c.provider === 'sandbox';
  const base = sandbox ? DEMO_VOICES.find((v) => v.voiceId === c.baseVoiceId) : undefined;
  return {
    voiceId: c.providerVoiceId,
    name: c.name,
    provider: sandbox ? 'simulator' : 'elevenlabs',
    category: 'cloned',
    description: sandbox ? `Sandbox clone — no ElevenLabs key, previews with demo voice ${base?.name ?? 'Aria'}${c.description ? ` · ${c.description}` : ''}` : c.description,
    gender: base?.gender,
    accent: base?.accent,
    languages: [],
    previewUrl: null,
    models: ELEVENLABS_MODELS.map((m) => m.id),
    cloneId: c.id,
    sandbox,
    baseVoiceId: c.baseVoiceId,
  };
}

/** Is the key that serves this tenant's catalog the tenant's own ElevenLabs account? */
async function servesOwnAccount(tenantId: string): Promise<boolean> {
  const [cred, key] = await Promise.all([resolveCredential('elevenlabs', tenantId), getElevenLabsKey(tenantId)]);
  return cred?.source === 'tenant' && !!key && key.apiKey === cred.secrets.apiKey;
}

/**
 * Voice catalog for a tenant: provider (or demo) voices + the tenant's own clones. Account-private
 * voices (clones made by other tenants on the shared platform key) are never exposed.
 */
export async function listVoices(tenantId?: string | null): Promise<{ voices: VoiceInfo[]; source: 'elevenlabs' | 'demo'; error?: string }> {
  const base = await listCatalog(tenantId);
  const own = tenantId ? await tenantClones(tenantId) : [];
  const ownIds = new Set(own.map((c) => c.providerVoiceId));
  const ownAccount = base.source === 'elevenlabs' && tenantId ? await servesOwnAccount(tenantId) : false;
  const foreign = await foreignCloneIds(tenantId, base.voices.map((v) => v.voiceId));
  const visible = base.voices.filter((v) => !foreign.has(v.voiceId) && !ownIds.has(v.voiceId) && (ownAccount || !PRIVATE_VOICE_CATEGORIES.has(v.category)));
  return { ...base, voices: [...own.map(cloneVoiceInfo), ...visible] };
}

export function invalidateVoiceCatalog() {
  catalogCache = null;
}

async function listCatalog(tenantId?: string | null): Promise<{ voices: VoiceInfo[]; source: 'elevenlabs' | 'demo'; error?: string }> {
  const key = await getElevenLabsKey(tenantId);
  if (!key) return { voices: DEMO_VOICES, source: 'demo' };
  if (catalogCache && catalogCache.key === key.apiKey.slice(-6) && Date.now() - catalogCache.at < 10 * 60_000) return { voices: catalogCache.voices, source: 'elevenlabs' };
  try {
    const res = await fetch(`${EL_BASE}/v1/voices`, { headers: { 'xi-api-key': key.apiKey }, signal: AbortSignal.timeout(15_000) });
    if (!res.ok) throw new Error(`ElevenLabs ${res.status}`);
    const json = (await res.json()) as { voices: any[] };
    const voices: VoiceInfo[] = json.voices.map((v) => ({
      voiceId: v.voice_id,
      name: v.name,
      provider: 'elevenlabs',
      category: v.category ?? 'premade',
      description: v.labels?.description ?? v.description ?? '',
      gender: v.labels?.gender,
      accent: v.labels?.accent,
      age: v.labels?.age,
      useCase: v.labels?.use_case ?? v.labels?.['use case'],
      languages: [...new Set<string>((v.verified_languages ?? []).map((l: any) => l.language).filter(Boolean))],
      previewUrl: v.preview_url ?? null,
      models: v.high_quality_base_model_ids?.length ? v.high_quality_base_model_ids : ELEVENLABS_MODELS.map((m) => m.id),
    }));
    catalogCache = { at: Date.now(), key: key.apiKey.slice(-6), voices };
    return { voices, source: 'elevenlabs' };
  } catch (err) {
    return { voices: DEMO_VOICES, source: 'demo', error: (err as Error).message };
  }
}

/** Validate that a voice supports the chosen model/language (spec §4.5). */
export function validateVoiceSelection(voice: VoiceInfo | undefined, model: string, language: string): string | null {
  if (!voice) return 'Selected voice was not found in the provider catalog';
  // Eleven v3 works with every voice in the library even when the catalog does not list it per voice.
  if (model !== 'eleven_v3' && voice.models.length && !voice.models.includes(model)) return `Voice "${voice.name}" does not support model ${model}`;
  const lang = language.split('-')[0]!;
  const multilingual = model.includes('multilingual') || model.includes('v2_5') || model === 'eleven_v3';
  if (!multilingual && voice.languages.length && !voice.languages.includes(lang)) return `Voice "${voice.name}" does not list ${language}`;
  return null;
}

/** mp3 for browser playback; ulaw_8000 (raw G.711 μ-law, 8 kHz) when the clip is mixed with call ambience. */
export type TtsOutputFormat = 'mp3_44100_128' | 'ulaw_8000';

export async function synthesize(tenantId: string | null, voiceId: string, text: string, s: VoiceSettings, opts: { outputFormat?: TtsOutputFormat } = {}): Promise<{ audio: Buffer; mimeType: string } | null> {
  if (voiceId.startsWith('demo-') || voiceId.startsWith('sandbox-')) return null;
  const format = opts.outputFormat ?? 'mp3_44100_128';
  // A cloned voice lives on the account that created it and is usable only by its owning tenant.
  const clone = await cloneByVoiceId(voiceId);
  if (clone && clone.tenantId !== tenantId) return null;
  const cloneCred = clone ? await resolveCredential('elevenlabs', clone.tenantId) : null;
  const key = clone ? (cloneCred?.secrets.apiKey ? { apiKey: cloneCred.secrets.apiKey, accountId: null } : null) : await getElevenLabsKey(tenantId);
  if (!key) return null;
  if (key.accountId) await db.update(providerAccounts).set({ currentLoad: sql`${providerAccounts.currentLoad} + 1`, usageCount: sql`${providerAccounts.usageCount} + 1` }).where(eq(providerAccounts.id, key.accountId));
  try {
    const res = await fetch(`${EL_BASE}/v1/text-to-speech/${encodeURIComponent(voiceId)}?output_format=${format}`, {
      method: 'POST',
      headers: { 'xi-api-key': key.apiKey, 'content-type': 'application/json', accept: format === 'ulaw_8000' ? '*/*' : 'audio/mpeg' },
      body: JSON.stringify({
        text: text.slice(0, 2500),
        model_id: s.model,
        voice_settings: { stability: s.stability, similarity_boost: s.similarityBoost, style: s.style, speed: s.speed, use_speaker_boost: true },
      }),
      signal: AbortSignal.timeout(20_000),
    });
    if (!res.ok) throw new Error(`ElevenLabs TTS ${res.status}`);
    return { audio: Buffer.from(await res.arrayBuffer()), mimeType: format === 'ulaw_8000' ? 'audio/basic' : 'audio/mpeg' };
  } finally {
    if (key.accountId) await db.update(providerAccounts).set({ currentLoad: sql`greatest(${providerAccounts.currentLoad} - 1, 0)` }).where(eq(providerAccounts.id, key.accountId));
  }
}

export async function elevenLabsHealth(apiKey: string): Promise<{ ok: boolean; message: string; voices?: number }> {
  try {
    const res = await fetch(`${EL_BASE}/v1/user/subscription`, { headers: { 'xi-api-key': apiKey }, signal: AbortSignal.timeout(10_000) });
    if (!res.ok) return { ok: false, message: `HTTP ${res.status}` };
    const j = (await res.json()) as any;
    return { ok: true, message: `Tier ${j.tier}: ${j.character_count}/${j.character_limit} characters used` };
  } catch (err) {
    return { ok: false, message: (err as Error).message };
  }
}
