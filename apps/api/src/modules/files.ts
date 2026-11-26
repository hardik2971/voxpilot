import { Router } from 'express';
import { eq } from 'drizzle-orm';
import { db } from '../db/client';
import { recordings, transcripts } from '../db/schema';
import { simulatedCallWav } from '../engine/audio';
import { logger } from '../lib/logger';
import { hasObject, objectStream, presignedDownloadUrl, putObject, verifyObjectAccess } from '../services/storage';

export const filesRouter = Router();

/**
 * Serves private objects only with a valid, unexpired signed token. Objects in an S3-compatible
 * bucket are streamed through the API (default) or, with OBJECT_STORAGE_DOWNLOAD_MODE=redirect,
 * redirected to a presigned bucket URL that expires no later than the API token.
 */
filesRouter.get('/files/:token', async (req, res) => {
  const access = verifyObjectAccess(String(req.params.token));
  if (!access) return res.status(403).json({ error: { code: 'forbidden', message: 'This link is invalid or has expired' } });
  if (!(await hasObject(access.key))) {
    // Simulated-call recordings are rendered lazily on first authorized access.
    const m = access.key.match(/recordings\/([0-9a-f-]{36})\.wav$/);
    const [rec] = m ? await db.select().from(recordings).where(eq(recordings.callId, m[1]!)) : [];
    if (!rec || rec.source !== 'simulator' || rec.deletedAt) return res.status(404).json({ error: { code: 'not_found', message: 'File not found' } });
    const [t] = await db.select().from(transcripts).where(eq(transcripts.callId, rec.callId));
    const stored = await putObject(access.key, simulatedCallWav(t?.segments ?? [], rec.durationSec), { contentType: 'audio/wav' });
    await db.update(recordings).set({ storageBackend: stored.backend }).where(eq(recordings.id, rec.id));
  }
  res.setHeader('cache-control', 'private, no-store');
  const ttl = Math.max(1, Math.min(300, access.expiresAt - Math.floor(Date.now() / 1000)));
  const presigned = await presignedDownloadUrl(access.key, ttl, access.mimeType);
  if (presigned) return res.redirect(302, presigned);
  res.setHeader('content-type', access.mimeType);
  res.setHeader('x-content-type-options', 'nosniff');
  res.setHeader('content-disposition', 'inline');
  const stream = objectStream(access.key);
  stream.on('error', (err) => {
    logger.warn({ err: err.message }, 'file stream failed');
    if (!res.headersSent) res.status(404).json({ error: { code: 'not_found', message: 'File not found' } });
    else res.destroy(err);
  });
  stream.pipe(res);
});
