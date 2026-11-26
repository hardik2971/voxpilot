import crypto from 'node:crypto';
import type { Request, Response } from 'express';
import { and, eq, lt } from 'drizzle-orm';
import { db } from '../db/client';
import { apiIdempotencyKeys } from '../db/schema';
import { AppError, badRequest } from '../lib/errors';

/**
 * Idempotency-Key support for public API writes (Stripe-style):
 *  - same key + same request → the stored response is replayed (header `Idempotent-Replayed: true`);
 *  - same key + different request → 422 `idempotency_key_reused`;
 *  - keys are scoped per workspace and operation and expire after 24 hours;
 *  - 5xx results are never stored, so a retry after a server error runs again.
 */
export const IDEMPOTENCY_TTL_MS = 24 * 60 * 60_000;
const KEY_RE = /^[\w.:-]{8,100}$/;

function stableStringify(v: unknown): string {
  if (Array.isArray(v)) return `[${v.map(stableStringify).join(',')}]`;
  if (v && typeof v === 'object') return `{${Object.keys(v as object).sort().map((k) => `${JSON.stringify(k)}:${stableStringify((v as any)[k])}`).join(',')}}`;
  return JSON.stringify(v ?? null);
}

export function requestFingerprint(req: Request): string {
  return crypto.createHash('sha256').update(stableStringify({ body: req.body ?? null, query: req.query ?? {} })).digest('hex');
}

export async function withIdempotency(req: Request, res: Response, scope: string, run: () => Promise<{ status: number; body: unknown }>) {
  const key = req.get('idempotency-key')?.trim();
  if (!key) {
    const r = await run();
    return res.status(r.status).json(r.body);
  }
  if (!KEY_RE.test(key)) throw badRequest('Idempotency-Key must be 8–100 characters: letters, numbers, _ . : -');
  const tenantId = req.auth!.tenantId!;
  const hash = requestFingerprint(req);
  const cutoff = new Date(Date.now() - IDEMPOTENCY_TTL_MS);
  await db.delete(apiIdempotencyKeys).where(and(eq(apiIdempotencyKeys.tenantId, tenantId), lt(apiIdempotencyKeys.createdAt, cutoff)));
  const [prev] = await db
    .select()
    .from(apiIdempotencyKeys)
    .where(and(eq(apiIdempotencyKeys.tenantId, tenantId), eq(apiIdempotencyKeys.scope, scope), eq(apiIdempotencyKeys.key, key)));
  if (prev) {
    if (prev.requestHash !== hash) throw new AppError(422, 'idempotency_key_reused', 'This Idempotency-Key was already used with a different request body');
    res.setHeader('idempotent-replayed', 'true');
    return res.status(prev.statusCode).json(prev.response);
  }
  const r = await run();
  if (r.status < 500) {
    await db.insert(apiIdempotencyKeys).values({ tenantId, scope, key, requestHash: hash, statusCode: r.status, response: r.body as any }).onConflictDoNothing();
  }
  return res.status(r.status).json(r.body);
}
