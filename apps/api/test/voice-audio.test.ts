import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from 'vitest';
import request from 'supertest';
import { eq } from 'drizzle-orm';
import type { Express } from 'express';
import { AMBIENCE_DUCK_GAIN, AMBIENCE_TARGET_RMS, agentConfigSchema, generateAmbienceBed, realtimeModelSupportsReasoning } from '@voxpilot/shared';
import { runMigrations } from '../src/db/migrate';
import { ensureBaseData } from '../src/db/seed/base';
import { db } from '../src/db/client';
import * as s from '../src/db/schema';
import { createApp } from '../src/app';
import '../src/engine';
import { config } from '../src/config';
import { AmbienceMixer, AmbientMediaLeg, FRAME_SAMPLES, mixAmbienceIntoClip, mulawDecodeSample, mulawEncodeSample, mulawToPcm, pcmToMulaw } from '../src/engine/ambience';
import type { MediaLeg } from '../src/providers/realtime/media';
import { buildRealtimeSession, realtimeTools } from '../src/providers/realtime/openai-protocol';
import { listVoices, synthesize } from '../src/providers/voice';

let app: Express;
const PW = 'Str0ngPassw0rd!';
interface Ctx {
  token: string;
  tenantId: string;
  userId: string;
}
async function register(email: string, company: string): Promise<Ctx> {
  const res = await request(app).post('/api/v1/auth/register').send({ name: 'Test Owner', email, password: PW, companyName: company, acceptTerms: true, country: 'US', timezone: 'UTC' });
  expect(res.status).toBe(201);
  return { token: res.body.accessToken, tenantId: res.body.tenant.id, userId: res.body.user.id };
}
const auth = (c: Ctx) => ({ authorization: `Bearer ${c.token}` });
const saved = { ...config };
let A: Ctx;
let B: Ctx;

// Minimal valid audio files (magic bytes are checked).
const WAV = Buffer.concat([Buffer.from('RIFF'), Buffer.alloc(4), Buffer.from('WAVE'), Buffer.alloc(64)]);
const MP3 = Buffer.concat([Buffer.from('ID3'), Buffer.alloc(128)]);

beforeAll(async () => {
  await runMigrations();
  await ensureBaseData();
  app = createApp();
  A = await register('va-a@example.com', 'Voice Alpha');
  B = await register('va-b@example.com', 'Voice Beta');
});

afterEach(() => {
  vi.restoreAllMocks();
  config.ELEVENLABS_API_KEY = '';
});

afterAll(() => {
  Object.assign(config, saved);
});

const rms = (a: ArrayLike<number>) => Math.sqrt(Array.from(a).reduce((s, v) => s + v * v, 0) / Math.max(1, a.length));

describe('μ-law codec + ambience mixing', () => {
  it('round-trips μ-law within quantization error', () => {
    for (const v of [0, 1, -1, 100, -100, 1000, -5000, 12345, -32000, 32767]) {
      const back = mulawDecodeSample(mulawEncodeSample(v));
      expect(Math.abs(back - v)).toBeLessThanOrEqual(Math.max(8, Math.abs(v) * 0.07));
    }
    // μ-law silence byte decodes to 0
    expect(mulawDecodeSample(0xff)).toBe(0);
  });

  it('procedural beds are deterministic, seamless and normalized', () => {
    for (const sound of ['office', 'call_center', 'cafe', 'soft_static'] as const) {
      const bed = generateAmbienceBed(sound, 8000);
      expect(bed.length).toBe(8000 * 8);
      expect(rms(bed)).toBeCloseTo(AMBIENCE_TARGET_RMS, 2);
      expect(Math.max(...Array.from(bed, Math.abs))).toBeLessThanOrEqual(0.71);
      // Loop seam: last→first sample jump is no larger than typical sample-to-sample movement.
      expect(Math.abs(bed[bed.length - 1]! - bed[0]!)).toBeLessThan(0.5);
    }
    expect(generateAmbienceBed('off').length).toBe(0);
    expect(generateAmbienceBed('cafe', 8000)).toBe(generateAmbienceBed('cafe', 8000)); // cached
  });

  it('silence + ambience = the ambience bed at the configured volume', () => {
    const bed = new Float32Array(FRAME_SAMPLES * 4).fill(0.1); // constant bed → predictable output
    const mixer = new AmbienceMixer(bed, 50);
    const out = mixer.mixMulaw(null); // pure ambience frame (no speech)
    expect(out.length).toBe(FRAME_SAMPLES);
    const pcm = mulawToPcm(out);
    const expected = 0.1 * 32767 * 0.5;
    for (const v of pcm) expect(Math.abs(v - expected)).toBeLessThan(expected * 0.07);
    // Volume 0 leaves speech untouched (apart from μ-law requantization).
    const mute = new AmbienceMixer(bed, 0);
    const speech = pcmToMulaw(new Int16Array(FRAME_SAMPLES).fill(4000));
    expect(Buffer.compare(mute.mixMulaw(speech), speech)).toBe(0);
  });

  it('clips instead of wrapping around', () => {
    const bed = new Float32Array(FRAME_SAMPLES).fill(0.9);
    const mixer = new AmbienceMixer(bed, 100, { duckGain: 1 });
    const loud = new Int16Array(FRAME_SAMPLES).fill(30000);
    const out = mixer.mix(loud);
    for (const v of out) expect(v).toBe(32767);
    const neg = new AmbienceMixer(bed.map(() => -0.9), 100, { duckGain: 1 }).mix(new Int16Array(FRAME_SAMPLES).fill(-30000));
    for (const v of neg) expect(v).toBe(-32768);
  });

  it('ducks the ambience while the agent speaks and recovers afterwards', () => {
    const bed = new Float32Array(FRAME_SAMPLES * 8).fill(0.2);
    const mixer = new AmbienceMixer(bed, 100);
    const level = 0.2 * 32767;
    const idle = mixer.mix(null, FRAME_SAMPLES, false);
    expect(idle[FRAME_SAMPLES - 1]).toBeCloseTo(level, -1);
    // Speech of 0 amplitude isolates the ambience contribution while "speaking".
    mixer.mix(new Int16Array(FRAME_SAMPLES), FRAME_SAMPLES, true); // ramp frame
    const ducked = mixer.mix(new Int16Array(FRAME_SAMPLES), FRAME_SAMPLES, true);
    for (const v of ducked) expect(Math.abs(v - level * AMBIENCE_DUCK_GAIN)).toBeLessThan(2);
    mixer.mix(null, FRAME_SAMPLES, false);
    const back = mixer.mix(null, FRAME_SAMPLES, false);
    expect(back[0]).toBeCloseTo(level, -1);
  });

  it('pipeline clips get a lead-in/tail of ambience as a PCM16 WAV', () => {
    const tts = pcmToMulaw(new Int16Array(8000).fill(6000)); // 1 s of "speech"
    const wav = mixAmbienceIntoClip(tts, { sound: 'office', volume: 20 }, { leadInMs: 250, tailMs: 250, startOffset: 0 });
    expect(wav.subarray(0, 4).toString()).toBe('RIFF');
    expect(wav.readUInt16LE(34)).toBe(16);
    expect(wav.readUInt32LE(24)).toBe(8000);
    const pcm = new Int16Array(wav.buffer.slice(wav.byteOffset + 44, wav.byteOffset + wav.length));
    expect(pcm.length).toBe(2000 + 8000 + 2000);
    const lead = pcm.subarray(0, 1800);
    expect(rms(lead)).toBeGreaterThan(50); // ambience audible before speech
    expect(rms(lead)).toBeLessThan(2000);
  });
});

describe('AmbientMediaLeg (realtime media streams)', () => {
  function fakeLeg() {
    const sent: Buffer[] = [];
    const events: string[] = [];
    const leg: MediaLeg = {
      provider: 'twilio',
      sendAudio: (b64) => {
        sent.push(Buffer.from(b64, 'base64'));
        events.push('audio');
      },
      clear: () => events.push('clear'),
      mark: (n) => events.push(`mark:${n}`),
    };
    return { leg, sent, events };
  }

  it('sends paced ambience frames during silence and mixes queued agent audio', () => {
    let now = 1_000_000;
    const { leg, sent, events } = fakeLeg();
    const bed = new Float32Array(FRAME_SAMPLES * 4).fill(0.05);
    const amb = new AmbientMediaLeg(leg, new AmbienceMixer(bed, 100), { now: () => now, leadFrames: 2, autoStart: false });
    amb.start();
    try {
      expect(sent.length).toBe(2); // lead frames of pure ambience
      for (const f of sent) expect(f.length).toBe(FRAME_SAMPLES);
      expect(Math.abs(rms(mulawToPcm(sent[0]!)) - 0.05 * 32767)).toBeLessThan(120);
      now += 100; // 5 frames due, even though nobody is speaking
      amb.pump();
      expect(sent.length).toBe(7);

      // Engine burst of 60 ms of speech + mark: released at real-time pace, mixed and ducked.
      const speech = pcmToMulaw(new Int16Array(480).fill(8000));
      amb.sendAudio(speech.toString('base64'));
      amb.mark('turn-1');
      expect(amb.queuedMs()).toBe(60);
      now += 40;
      amb.pump();
      expect(sent.length).toBe(9);
      const mixed = mulawToPcm(sent[7]!);
      expect(rms(mixed)).toBeGreaterThan(8000); // speech + ambience
      expect(events.includes('mark:turn-1')).toBe(false); // mark waits for its audio
      now += 40;
      amb.pump();
      expect(events.filter((e) => e === 'mark:turn-1').length).toBe(1);
      expect(events.lastIndexOf('mark:turn-1')).toBeGreaterThan(events.indexOf('audio', 9));

      // Barge-in clears local queue + carrier buffer, then ambience resumes.
      amb.sendAudio(pcmToMulaw(new Int16Array(1600).fill(8000)).toString('base64'));
      const before = sent.length;
      amb.clear();
      expect(events).toContain('clear');
      expect(amb.queuedMs()).toBe(0);
      expect(sent.length).toBe(before + 2); // re-primed lead
      expect(rms(mulawToPcm(sent[sent.length - 1]!))).toBeLessThan(2500);
    } finally {
      amb.close();
    }
  });
});

describe('agent setting: ambience + realtime-2', () => {
  it('defaults: ambience off at 15%, new agents on gpt-realtime-2 with low reasoning', () => {
    const c = agentConfigSchema.parse({});
    expect(c.ambience).toEqual({ sound: 'off', volume: 15 });
    expect(c.realtime.model).toBe('gpt-realtime-2');
    expect(c.realtime.reasoningEffort).toBe('low');
    // Stored configs from before the feature keep their model and gain the new defaults.
    const old = agentConfigSchema.parse({ realtime: { model: 'gpt-realtime', voice: 'marin', elevenlabsAgentId: '' } });
    expect(old.realtime.model).toBe('gpt-realtime');
    expect(old.ambience.sound).toBe('off');
  });

  it('persists and validates the background-sound setting via the API', async () => {
    const create = await request(app).post('/api/v1/agents').set(auth(A)).send({ name: 'Ambient Amy', direction: 'outbound', config: { greeting: 'Hi', systemPrompt: 'Be helpful.' } });
    expect(create.status).toBe(201);
    const id = create.body.id;
    const ok = await request(app).patch(`/api/v1/agents/${id}`).set(auth(A)).send({ config: { ambience: { sound: 'call_center', volume: 22 }, realtime: { model: 'gpt-realtime-2', voice: 'marin', elevenlabsAgentId: '', reasoningEffort: 'high' } } });
    expect(ok.status).toBe(200);
    const got = await request(app).get(`/api/v1/agents/${id}`).set(auth(A));
    expect(got.body.config.ambience).toEqual({ sound: 'call_center', volume: 22 });
    expect(got.body.config.realtime.reasoningEffort).toBe('high');
    expect((await request(app).patch(`/api/v1/agents/${id}`).set(auth(A)).send({ config: { ambience: { sound: 'office', volume: 150 } } })).status).toBe(400);
    expect((await request(app).patch(`/api/v1/agents/${id}`).set(auth(A)).send({ config: { ambience: { sound: 'jungle', volume: 10 } } })).status).toBe(400);
    expect((await request(app).patch(`/api/v1/agents/${id}`).set(auth(A)).send({ config: { realtime: { model: 'gpt-realtime-2', voice: 'marin', elevenlabsAgentId: '', reasoningEffort: 'max' } } })).status).toBe(400);
  });

  it('records the setting on the simulated test call timeline', async () => {
    const create = await request(app).post('/api/v1/agents').set(auth(A)).send({ name: 'Cafe Carl', direction: 'outbound', config: { greeting: 'Hi', systemPrompt: 'Be helpful.', ambience: { sound: 'cafe', volume: 18 } } });
    expect(create.status).toBe(201);
    const call = await request(app).post(`/api/v1/agents/${create.body.id}/test-call`).set(auth(A)).send({ phone: '+14155550123' });
    expect(call.status).toBe(201);
    const ev = await db.select().from(s.callEvents).where(eq(s.callEvents.callId, call.body.callId));
    const amb = ev.find((e) => e.eventType === 'audio.ambience');
    expect(amb?.payload).toMatchObject({ sound: 'cafe', volume: 18, mode: 'simulated' });
    const detail = await request(app).get(`/api/v1/calls/${call.body.callId}`).set(auth(A));
    expect(detail.status).toBe(200);
    expect(detail.body.events.find((e: any) => e.eventType === 'audio.ambience')?.summary).toMatch(/cafe at 18%/);
  });

  it('gpt-realtime-2 session sends reasoning.effort; older models do not', () => {
    const base = { instructions: 'Be nice', voice: 'marin', silenceMs: 1200, mulaw: true, allowInterruptions: true, tools: realtimeTools(['book_appointment'], true) };
    const s2 = buildRealtimeSession({ ...base, model: 'gpt-realtime-2', reasoningEffort: 'medium' }) as any;
    expect(s2.type).toBe('realtime');
    expect(s2.model).toBe('gpt-realtime-2');
    expect(s2.reasoning).toEqual({ effort: 'medium' });
    expect(s2.audio.input.format).toEqual({ type: 'audio/pcmu' });
    expect(s2.audio.output).toMatchObject({ voice: 'marin', format: { type: 'audio/pcmu' } });
    expect(s2.tools.map((t: any) => t.name)).toContain('book_appointment');
    expect((buildRealtimeSession({ ...base, model: 'gpt-realtime-2' }) as any).reasoning).toEqual({ effort: 'low' });
    for (const m of ['gpt-realtime', 'gpt-realtime-mini', 'gpt-realtime-2025-08-28']) {
      expect('reasoning' in (buildRealtimeSession({ ...base, model: m, reasoningEffort: 'high' }) as any)).toBe(false);
      expect(realtimeModelSupportsReasoning(m)).toBe(false);
    }
    // SIP accept payload (no codec) also carries it.
    expect((buildRealtimeSession({ ...base, mulaw: false, model: 'gpt-realtime-2', reasoningEffort: 'xhigh' }) as any).reasoning).toEqual({ effort: 'xhigh' });
  });
});

describe('voice cloning', () => {
  const clone = (c: Ctx, fields: Record<string, string>, files: { name: string; data: Buffer }[] = [{ name: 'sample.wav', data: WAV }]) => {
    let r = request(app).post('/api/v1/providers/voices/clones').set(auth(c));
    for (const [k, v] of Object.entries(fields)) r = r.field(k, v);
    for (const f of files) r = r.attach('files', f.data, f.name);
    return r;
  };
  const consent = { consentConfirmed: 'true', consentGivenBy: 'Jane Speaker' };

  it('refuses without consent attestation', async () => {
    const none = await clone(A, { name: 'No Consent' });
    expect(none.status).toBe(422);
    expect(none.body.error.code).toBe('consent_required');
    const noName = await clone(A, { name: 'No Consent', consentConfirmed: 'true' });
    expect(noName.status).toBe(422);
    const unchecked = await clone(A, { name: 'No Consent', consentConfirmed: 'false', consentGivenBy: 'Jane' });
    expect(unchecked.status).toBe(422);
    expect((await db.select().from(s.voiceClones).where(eq(s.voiceClones.tenantId, A.tenantId))).length).toBe(0);
  });

  it('validates samples (type, content, count)', async () => {
    expect((await clone(A, { name: 'Bad', ...consent }, [])).status).toBe(400);
    expect((await clone(A, { name: 'Bad', ...consent }, [{ name: 'notes.txt', data: Buffer.from('hello') }])).status).toBe(400);
    expect((await clone(A, { name: 'Bad', ...consent }, [{ name: 'fake.mp3', data: Buffer.from('not audio at all') }])).status).toBe(400);
  });

  it('creates a labelled sandbox clone without an ElevenLabs key', async () => {
    const res = await clone(A, { name: 'Sandy', description: 'Test voice', ...consent }, [
      { name: 'a.wav', data: WAV },
      { name: 'b.mp3', data: MP3 },
    ]);
    expect(res.status).toBe(201);
    expect(res.body.sandbox).toBe(true);
    expect(res.body.voiceId).toMatch(/^sandbox-/);
    expect(res.body.baseVoiceId).toMatch(/^demo-/);
    expect(res.body.voice.description).toMatch(/Sandbox clone/);
    expect(res.body.consent).toMatchObject({ givenBy: 'Jane Speaker', attestedBy: A.userId });
    expect(res.body.samples).toHaveLength(2);
    const [row] = await db.select().from(s.voiceClones).where(eq(s.voiceClones.id, res.body.id));
    expect(row!.consentAttestedAt).toBeInstanceOf(Date);
    expect(row!.consentStatement).toMatch(/consent/);
    // Sandbox voices never hit the provider.
    expect(await synthesize(A.tenantId, row!.providerVoiceId, 'hi', { model: 'eleven_turbo_v2_5', stability: 0.5, similarityBoost: 0.75, style: 0.2, speed: 1 })).toBeNull();
    const list = await request(app).get('/api/v1/providers/voices').set(auth(A));
    expect(list.body.items.find((v: any) => v.cloneId === res.body.id)?.sandbox).toBe(true);
    const audits = await db.select().from(s.auditLogs).where(eq(s.auditLogs.tenantId, A.tenantId));
    expect(audits.some((a) => a.action === 'voice_clone.created')).toBe(true);
  });

  it('clones via ElevenLabs IVC, keeps clones tenant-private, renames and deletes at ElevenLabs', async () => {
    config.ELEVENLABS_API_KEY = 'el-test-key';
    const calls: { url: string; method: string; body: any }[] = [];
    const realFetch = globalThis.fetch;
    vi.spyOn(globalThis, 'fetch').mockImplementation(async (input: any, init: any = {}) => {
      const url = String(input instanceof Request ? input.url : input);
      if (!url.startsWith('https://api.elevenlabs.io')) return realFetch(input, init);
      const method = init.method ?? 'GET';
      calls.push({ url, method, body: init.body });
      if (url.endsWith('/v1/voices/add')) return new Response(JSON.stringify({ voice_id: 'el_clone_A1', requires_verification: false }), { status: 200, headers: { 'content-type': 'application/json' } });
      if (url.endsWith('/v1/voices') && method === 'GET')
        return new Response(
          JSON.stringify({
            voices: [
              { voice_id: 'premade_1', name: 'Rachel', category: 'premade', labels: {} },
              { voice_id: 'el_clone_A1', name: 'Alpha Clone', category: 'cloned', labels: {} },
              { voice_id: 'el_clone_other', name: 'Someone Else', category: 'cloned', labels: {} },
            ],
          }),
          { status: 200, headers: { 'content-type': 'application/json' } },
        );
      if (url.includes('/edit')) return new Response('{"status":"ok"}', { status: 200 });
      if (method === 'DELETE') return new Response('{"status":"ok"}', { status: 200 });
      return new Response('{}', { status: 404 });
    });

    const res = await clone(A, { name: 'Alpha Clone', ...consent, removeBackgroundNoise: 'true' });
    expect(res.status).toBe(201);
    expect(res.body.sandbox).toBe(false);
    expect(res.body.voiceId).toBe('el_clone_A1');
    const add = calls.find((c) => c.url.endsWith('/v1/voices/add'))!;
    expect(add.method).toBe('POST');
    const form = add.body as FormData;
    expect(form.get('name')).toBe('Alpha Clone');
    expect(form.get('remove_background_noise')).toBe('true');
    expect(form.getAll('files')).toHaveLength(1);

    // Tenant A sees its own clone; never the unknown private clone from the shared account.
    const listA = await listVoices(A.tenantId);
    const idsA = listA.voices.map((v) => v.voiceId);
    expect(idsA).toContain('el_clone_A1');
    expect(idsA).toContain('premade_1');
    expect(idsA).not.toContain('el_clone_other');
    // Tenant B sees neither clone even though the platform key is shared.
    const listB = await request(app).get('/api/v1/providers/voices').set(auth(B));
    const idsB = listB.body.items.map((v: any) => v.voiceId);
    expect(idsB).toContain('premade_1');
    expect(idsB).not.toContain('el_clone_A1');
    expect(idsB).not.toContain('el_clone_other');
    const clonesB = await request(app).get('/api/v1/providers/voices/clones').set(auth(B));
    expect(clonesB.body.items).toHaveLength(0);
    // B cannot synthesize, rename or delete A's clone.
    expect(await synthesize(B.tenantId, 'el_clone_A1', 'hi', { model: 'eleven_turbo_v2_5', stability: 0.5, similarityBoost: 0.75, style: 0.2, speed: 1 })).toBeNull();
    expect((await request(app).patch(`/api/v1/providers/voices/clones/${res.body.id}`).set(auth(B)).send({ name: 'Stolen' })).status).toBe(404);
    expect((await request(app).delete(`/api/v1/providers/voices/clones/${res.body.id}`).set(auth(B))).status).toBe(404);
    // B cannot assign A's clone to an agent (not in B's catalog).
    const agentB = await request(app).post('/api/v1/agents').set(auth(B)).send({ name: 'Thief', direction: 'outbound', config: { greeting: 'Hi', systemPrompt: 'x', voice: { provider: 'elevenlabs', voiceId: 'el_clone_A1', voiceName: 'x', model: 'eleven_turbo_v2_5' } } });
    if (agentB.status === 201) {
      const pub = await request(app).post(`/api/v1/agents/${agentB.body.id}/publish`).set(auth(B)).send({});
      expect(pub.status).not.toBe(200);
    }

    const ren = await request(app).patch(`/api/v1/providers/voices/clones/${res.body.id}`).set(auth(A)).send({ name: 'Alpha Renamed' });
    expect(ren.status).toBe(200);
    expect(ren.body.name).toBe('Alpha Renamed');
    expect(calls.some((c) => c.url.endsWith('/v1/voices/el_clone_A1/edit'))).toBe(true);

    const del = await request(app).delete(`/api/v1/providers/voices/clones/${res.body.id}`).set(auth(A));
    expect(del.status).toBe(204);
    expect(calls.some((c) => c.method === 'DELETE' && c.url.endsWith('/v1/voices/el_clone_A1'))).toBe(true);
    expect((await db.select().from(s.voiceClones).where(eq(s.voiceClones.id, res.body.id))).length).toBe(0);
  });

  it('keeps the clone when ElevenLabs refuses deletion', async () => {
    config.ELEVENLABS_API_KEY = 'el-test-key';
    vi.spyOn(globalThis, 'fetch').mockImplementation(async (input: any, init: any = {}) => {
      const url = String(input);
      if (url.endsWith('/v1/voices/add')) return new Response(JSON.stringify({ voice_id: 'el_clone_keep', requires_verification: true }), { status: 200 });
      if (init.method === 'DELETE') return new Response('{"detail":"boom"}', { status: 500 });
      return new Response('{"voices":[]}', { status: 200 });
    });
    const res = await clone(A, { name: 'Keeper', ...consent });
    expect(res.status).toBe(201);
    expect(res.body.requiresVerification).toBe(true);
    expect((await request(app).delete(`/api/v1/providers/voices/clones/${res.body.id}`).set(auth(A))).status).toBe(502);
    expect((await db.select().from(s.voiceClones).where(eq(s.voiceClones.id, res.body.id))).length).toBe(1);
  });

  it('enforces the per-tenant clone limit and the plugin flag', async () => {
    await db.insert(s.voiceClones).values(
      Array.from({ length: 10 }, (_, i) => ({ tenantId: B.tenantId, name: `Fill ${i}`, providerVoiceId: `sandbox-fill-${i}`, provider: 'sandbox', consentGivenBy: 'x', consentStatement: 'x', consentAttestedAt: new Date() })),
    );
    const over = await clone(B, { name: 'One Too Many', ...consent });
    expect(over.status).toBe(403);
    expect(over.body.error.code).toBe('plan_limit');

    await db.update(s.plugins).set({ enabled: false }).where(eq(s.plugins.key, 'voice_cloning'));
    const { invalidatePluginCache } = await import('../src/services/plugins');
    invalidatePluginCache();
    try {
      expect((await request(app).get('/api/v1/providers/voices/clones').set(auth(A))).status).toBe(403);
    } finally {
      await db.update(s.plugins).set({ enabled: true }).where(eq(s.plugins.key, 'voice_cloning'));
      invalidatePluginCache();
    }
  });
});
