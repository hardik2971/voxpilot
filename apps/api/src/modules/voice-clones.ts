import crypto from 'node:crypto';
import path from 'node:path';
import multer from 'multer';
import type { Request, Router } from 'express';
import { and, eq, sql } from 'drizzle-orm';
import { VOICE_CLONE_CONSENT_STATEMENT, VOICE_CLONE_LIMITS, voiceCloneCreateSchema, voiceCloneUpdateSchema } from '@voxpilot/shared';
import { db } from '../db/client';
import { voiceClones } from '../db/schema';
import { AppError, badRequest, limitReached, notFound } from '../lib/errors';
import { logger } from '../lib/logger';
import { requirePermission, tid } from '../middleware/auth';
import { parse } from '../middleware/http';
import { audit } from '../services/audit';
import { getPlanForTenant } from '../services/limits';
import { requirePlugin } from '../services/plugins';
import { deleteObject, putObject } from '../services/storage';
import { resolveCredential } from '../providers/credentials';
import { EL_BASE, cloneVoiceInfo, invalidateVoiceCatalog } from '../providers/voice';
import type { CloneRow } from '../providers/voice/clones';

/**
 * Voice cloning (ElevenLabs Instant Voice Cloning, POST /v1/voices/add multipart: name, files[],
 * description, remove_background_noise → {voice_id, requires_verification}).
 * Every clone requires a consent attestation (who consented + statement + attesting user + time).
 * Without an ElevenLabs key a clearly labelled sandbox clone is created that speaks with a demo voice.
 */

const SANDBOX_BASE_VOICES = ['demo-aria', 'demo-marcus', 'demo-sofia', 'demo-james', 'demo-priya', 'demo-lucas', 'demo-elena', 'demo-noah'];

/** Cheap content sniffing so a renamed non-audio file is rejected. */
const MAGIC: Record<string, (b: Buffer) => boolean> = {
  mp3: (b) => b.subarray(0, 3).toString('latin1') === 'ID3' || (b[0] === 0xff && (b[1]! & 0xe0) === 0xe0),
  wav: (b) => b.subarray(0, 4).toString('latin1') === 'RIFF' && b.subarray(8, 12).toString('latin1') === 'WAVE',
  m4a: (b) => b.subarray(4, 8).toString('latin1') === 'ftyp',
  ogg: (b) => b.subarray(0, 4).toString('latin1') === 'OggS',
  webm: (b) => b.subarray(0, 4).equals(Buffer.from([0x1a, 0x45, 0xdf, 0xa3])),
  flac: (b) => b.subarray(0, 4).toString('latin1') === 'fLaC',
};

export async function cloneLimitFor(tenantId: string): Promise<number> {
  const plan = await getPlanForTenant(tenantId);
  const v = plan?.limits?.voiceClones;
  return typeof v === 'number' ? v : VOICE_CLONE_LIMITS.defaultPerTenant;
}

async function cloneCount(tenantId: string) {
  return (await db.select({ n: sql<number>`count(*)::int` }).from(voiceClones).where(eq(voiceClones.tenantId, tenantId)))[0]?.n ?? 0;
}

export interface CloneSample {
  originalname: string;
  mimetype?: string;
  size: number;
  buffer: Buffer;
}

export function validateSamples(files: CloneSample[]): { ext: string; mime: string; file: CloneSample }[] {
  if (!files.length) throw badRequest('Upload at least one audio sample');
  if (files.length > VOICE_CLONE_LIMITS.maxFiles) throw badRequest(`Upload at most ${VOICE_CLONE_LIMITS.maxFiles} samples`);
  const total = files.reduce((s, f) => s + f.size, 0);
  if (total > VOICE_CLONE_LIMITS.maxTotalBytes) throw new AppError(413, 'too_large', `Samples exceed ${VOICE_CLONE_LIMITS.maxTotalBytes / 1024 / 1024} MB in total`);
  return files.map((file) => {
    const ext = path.extname(file.originalname).slice(1).toLowerCase();
    const mime = VOICE_CLONE_LIMITS.types[ext];
    if (!mime) throw badRequest(`Unsupported sample type ".${ext}". Allowed: ${Object.keys(VOICE_CLONE_LIMITS.types).join(', ')}`);
    if (file.size > VOICE_CLONE_LIMITS.maxFileBytes) throw new AppError(413, 'too_large', `${file.originalname} exceeds ${VOICE_CLONE_LIMITS.maxFileBytes / 1024 / 1024} MB`);
    if (!file.size || !MAGIC[ext]!(file.buffer)) throw badRequest(`${file.originalname} is not a valid ${ext} audio file`);
    return { ext, mime, file };
  });
}

interface CreateCloneInput {
  tenantId: string;
  userId: string | null;
  ip: string | null;
  fields: Record<string, unknown>;
  files: CloneSample[];
}

export async function createVoiceClone(input: CreateCloneInput): Promise<CloneRow> {
  const fields = voiceCloneCreateSchema.safeParse(input.fields);
  if (!fields.success) {
    const consent = fields.error.issues.find((i) => i.path[0] === 'consentConfirmed' || i.path[0] === 'consentGivenBy');
    throw new AppError(consent ? 422 : 400, consent ? 'consent_required' : 'bad_request', consent?.message ?? fields.error.issues[0]?.message ?? 'Invalid input', fields.error.issues);
  }
  const f = fields.data;
  const limit = await cloneLimitFor(input.tenantId);
  if (limit >= 0 && (await cloneCount(input.tenantId)) >= limit) throw limitReached(`Your plan allows ${limit} cloned voice${limit === 1 ? '' : 's'}. Delete one or upgrade to add more.`);
  const samples = validateSamples(input.files);

  const id = crypto.randomUUID();
  const stored: CloneRow['samples'] = [];
  for (const [i, s] of samples.entries()) {
    const key = `tenants/${input.tenantId}/voice-clones/${id}/${i + 1}.${s.ext}`;
    await putObject(key, s.file.buffer);
    stored.push({ key, name: path.basename(s.file.originalname).replace(/[^\w .()-]/g, '_').slice(0, 160), type: s.mime, sizeBytes: s.file.size });
  }

  const cred = await resolveCredential('elevenlabs', input.tenantId);
  const apiKey = cred?.secrets.apiKey;
  let providerVoiceId: string;
  let requiresVerification = false;
  let baseVoiceId: string | null = null;
  if (apiKey) {
    const form = new FormData();
    form.append('name', f.name);
    if (f.description) form.append('description', f.description);
    form.append('remove_background_noise', String(f.removeBackgroundNoise));
    for (const s of samples) form.append('files', new Blob([new Uint8Array(s.file.buffer)], { type: s.mime }), path.basename(s.file.originalname));
    try {
      const res = await fetch(`${EL_BASE}/v1/voices/add`, { method: 'POST', headers: { 'xi-api-key': apiKey }, body: form, signal: AbortSignal.timeout(60_000) });
      const json = (await res.json().catch(() => ({}))) as { voice_id?: string; requires_verification?: boolean; detail?: any };
      if (!res.ok || !json.voice_id) {
        const detail = typeof json.detail === 'string' ? json.detail : (json.detail?.message ?? (Array.isArray(json.detail) ? json.detail[0]?.msg : null));
        throw new AppError(502, 'provider_error', `ElevenLabs rejected the clone (${res.status})${detail ? `: ${String(detail).slice(0, 200)}` : ''}`);
      }
      providerVoiceId = json.voice_id;
      requiresVerification = !!json.requires_verification;
    } catch (err) {
      await Promise.all(stored.map((s) => deleteObject(s.key).catch(() => undefined)));
      if (err instanceof AppError) throw err;
      throw new AppError(502, 'provider_error', `Could not reach ElevenLabs: ${(err as Error).message}`);
    }
  } else {
    providerVoiceId = `sandbox-${id}`;
    baseVoiceId = SANDBOX_BASE_VOICES[parseInt(id.slice(0, 2), 16) % SANDBOX_BASE_VOICES.length]!;
  }

  const [row] = await db
    .insert(voiceClones)
    .values({
      id,
      tenantId: input.tenantId,
      name: f.name,
      description: f.description,
      provider: apiKey ? 'elevenlabs' : 'sandbox',
      providerVoiceId,
      baseVoiceId,
      credentialSource: apiKey ? cred!.source : 'sandbox',
      status: requiresVerification ? 'requires_verification' : 'ready',
      requiresVerification,
      samples: stored,
      consentGivenBy: f.consentGivenBy,
      consentStatement: VOICE_CLONE_CONSENT_STATEMENT,
      consentAttestedBy: input.userId,
      consentAttestedAt: new Date(),
      consentIp: input.ip,
      createdBy: input.userId,
    })
    .returning();
  invalidateVoiceCatalog();
  return row!;
}

async function elevenLabsKeyFor(clone: CloneRow) {
  return (await resolveCredential('elevenlabs', clone.tenantId))?.secrets.apiKey ?? null;
}

export async function deleteVoiceClone(clone: CloneRow) {
  if (clone.provider === 'elevenlabs') {
    const apiKey = await elevenLabsKeyFor(clone);
    if (!apiKey) throw new AppError(409, 'provider_unavailable', 'The ElevenLabs key that owns this voice is no longer configured, so it cannot be deleted at ElevenLabs. Reconnect the key and try again.');
    const res = await fetch(`${EL_BASE}/v1/voices/${encodeURIComponent(clone.providerVoiceId)}`, { method: 'DELETE', headers: { 'xi-api-key': apiKey }, signal: AbortSignal.timeout(20_000) }).catch((e: Error) => {
      throw new AppError(502, 'provider_error', `Could not reach ElevenLabs: ${e.message}`);
    });
    // 404/400 "voice not found" means it is already gone at the provider.
    if (!res.ok && res.status !== 404 && res.status !== 400) throw new AppError(502, 'provider_error', `ElevenLabs could not delete the voice (${res.status})`);
  }
  await Promise.all(clone.samples.map((s) => deleteObject(s.key).catch(() => undefined)));
  await db.delete(voiceClones).where(eq(voiceClones.id, clone.id));
  invalidateVoiceCatalog();
}

export async function renameVoiceClone(clone: CloneRow, patch: { name?: string; description?: string }) {
  const [row] = await db
    .update(voiceClones)
    .set({ ...(patch.name ? { name: patch.name } : {}), ...(patch.description !== undefined ? { description: patch.description } : {}), updatedAt: new Date() })
    .where(eq(voiceClones.id, clone.id))
    .returning();
  if (clone.provider === 'elevenlabs' && patch.name) {
    // Best effort: keep the provider-side name in sync (POST /v1/voices/{id}/edit, multipart).
    const apiKey = await elevenLabsKeyFor(clone);
    if (apiKey) {
      const form = new FormData();
      form.append('name', patch.name);
      if (row?.description) form.append('description', row.description);
      await fetch(`${EL_BASE}/v1/voices/${encodeURIComponent(clone.providerVoiceId)}/edit`, { method: 'POST', headers: { 'xi-api-key': apiKey }, body: form, signal: AbortSignal.timeout(15_000) }).catch((e: Error) =>
        logger.warn({ cloneId: clone.id, err: e.message }, 'elevenlabs voice rename failed'),
      );
    }
  }
  invalidateVoiceCatalog();
  return row!;
}

function publicClone(c: CloneRow) {
  return {
    id: c.id,
    name: c.name,
    description: c.description,
    provider: c.provider,
    sandbox: c.provider === 'sandbox',
    voiceId: c.providerVoiceId,
    baseVoiceId: c.baseVoiceId,
    status: c.status,
    requiresVerification: c.requiresVerification,
    samples: c.samples.map((s) => ({ name: s.name, type: s.type, sizeBytes: s.sizeBytes })),
    consent: { givenBy: c.consentGivenBy, statement: c.consentStatement, attestedBy: c.consentAttestedBy, attestedAt: c.consentAttestedAt },
    createdAt: c.createdAt,
    voice: cloneVoiceInfo(c),
  };
}

async function ownClone(req: Request): Promise<CloneRow> {
  if (!/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(String(req.params.cloneId))) throw notFound('Cloned voice');
  const [row] = await db
    .select()
    .from(voiceClones)
    .where(and(eq(voiceClones.id, String(req.params.cloneId)), eq(voiceClones.tenantId, tid(req))));
  if (!row) throw notFound('Cloned voice');
  return row;
}

const upload = multer({ storage: multer.memoryStorage(), limits: { fileSize: VOICE_CLONE_LIMITS.maxFileBytes, files: VOICE_CLONE_LIMITS.maxFiles, fields: 10 } });

/** Routes live under /providers/voices/clones on the agents router (tenant-scoped). */
export function registerVoiceCloneRoutes(router: Router) {
  const plugin = requirePlugin('voice_cloning');

  router.get('/providers/voices/clones', requirePermission('agents.view'), plugin, async (req, res) => {
    const tenantId = tid(req);
    const rows = await db.select().from(voiceClones).where(eq(voiceClones.tenantId, tenantId)).orderBy(voiceClones.createdAt);
    const cred = await resolveCredential('elevenlabs', tenantId);
    res.json({ items: rows.map(publicClone), limit: await cloneLimitFor(tenantId), used: rows.length, mode: cred?.secrets.apiKey ? 'elevenlabs' : 'sandbox', consentStatement: VOICE_CLONE_CONSENT_STATEMENT, limits: VOICE_CLONE_LIMITS });
  });

  router.post('/providers/voices/clones', requirePermission('voices.clone'), plugin, upload.array('files', VOICE_CLONE_LIMITS.maxFiles), async (req, res) => {
    const files = ((req.files as Express.Multer.File[] | undefined) ?? []).map((f) => ({ originalname: f.originalname, mimetype: f.mimetype, size: f.size, buffer: f.buffer }));
    const row = await createVoiceClone({ tenantId: tid(req), userId: req.auth?.userId ?? null, ip: req.ip ?? null, fields: (req.body ?? {}) as Record<string, unknown>, files });
    await audit(req, 'voice_clone.created', { type: 'voice_clone', id: row.id }, { name: row.name, provider: row.provider, consentGivenBy: row.consentGivenBy, samples: row.samples.length });
    res.status(201).json(publicClone(row));
  });

  router.patch('/providers/voices/clones/:cloneId', requirePermission('voices.clone'), plugin, async (req, res) => {
    const body = parse(voiceCloneUpdateSchema, req.body);
    const clone = await ownClone(req);
    const row = await renameVoiceClone(clone, body);
    await audit(req, 'voice_clone.updated', { type: 'voice_clone', id: row.id }, { from: clone.name, to: row.name });
    res.json(publicClone(row));
  });

  router.delete('/providers/voices/clones/:cloneId', requirePermission('voices.clone'), plugin, async (req, res) => {
    const clone = await ownClone(req);
    await deleteVoiceClone(clone);
    await audit(req, 'voice_clone.deleted', { type: 'voice_clone', id: clone.id }, { name: clone.name, provider: clone.provider });
    res.status(204).end();
  });
}
