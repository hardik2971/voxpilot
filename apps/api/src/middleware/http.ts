import crypto from 'node:crypto';
import type { NextFunction, Request, Response } from 'express';
import { ZodError, type z } from 'zod';
import { AppError, badRequest } from '../lib/errors';
import { logger } from '../lib/logger';
import { getSettings } from '../services/settings';

export function parse<T extends z.ZodTypeAny>(schema: T, data: unknown): z.infer<T> {
  const r = schema.safeParse(data);
  if (!r.success) {
    const issues = r.error.issues.map((i) => ({ path: i.path.join('.'), message: i.message }));
    throw badRequest(issues[0] ? `${issues[0].path ? issues[0].path + ': ' : ''}${issues[0].message}` : 'Invalid input', issues);
  }
  return r.data;
}

const isPlainObject = (v: unknown): v is Record<string, unknown> => !!v && typeof v === 'object' && !Array.isArray(v);

/**
 * zod's `.partial()` still applies field defaults, so a parsed partial body contains every key that has a default.
 * Keep only the paths the client actually sent (validated values from `parsed`, shape from `raw`).
 */
export function pickSent(parsed: unknown, raw: unknown): unknown {
  if (!isPlainObject(parsed) || !isPlainObject(raw)) return parsed;
  const out: Record<string, unknown> = {};
  for (const k of Object.keys(raw)) if (k in parsed) out[k] = pickSent(parsed[k], raw[k]);
  return out;
}

/**
 * `parse` for PATCH bodies: validates, then drops the values zod filled in from defaults for keys the client
 * did not send, so an edit of one field never resets the others.
 */
export function parsePatch<T extends z.ZodTypeAny>(schema: T, data: unknown): z.infer<T> {
  return pickSent(parse(schema, data), data) as z.infer<T>;
}

export function requestId(req: Request, res: Response, next: NextFunction) {
  const incoming = req.get('x-request-id');
  req.requestId = incoming && /^[\w-]{6,64}$/.test(incoming) ? incoming : crypto.randomUUID();
  res.setHeader('x-request-id', req.requestId);
  next();
}

export function pagination(q: Record<string, unknown>) {
  const page = Math.max(1, Number(q.page ?? 1) || 1);
  const pageSize = Math.min(200, Math.max(1, Number(q.pageSize ?? 25) || 25));
  return { page, pageSize, offset: (page - 1) * pageSize };
}

export function paged<T>(items: T[], total: number, page: number, pageSize: number) {
  return { items, total, page, pageSize, pageCount: Math.max(1, Math.ceil(total / pageSize)) };
}

/** Blocks tenant traffic during maintenance; platform admins and auth keep working. */
export async function maintenanceGate(req: Request, res: Response, next: NextFunction) {
  const s = await getSettings();
  if (!s.maintenance.enabled) return next();
  if (req.auth?.platformRole) return next();
  if (/^\/api\/v1\/(auth|public|webhooks|health)/.test(req.originalUrl)) return next();
  res.status(503).json({ error: { code: 'maintenance', message: s.maintenance.message } });
}

export function notFoundHandler(req: Request, res: Response) {
  res.status(404).json({ error: { code: 'not_found', message: `No route for ${req.method} ${req.path}` } });
}

// eslint-disable-next-line @typescript-eslint/no-unused-vars
export function errorHandler(err: unknown, req: Request, res: Response, _next: NextFunction) {
  if (err instanceof AppError) {
    return res.status(err.status).json({ error: { code: err.code, message: err.message, details: err.details } });
  }
  if (err instanceof ZodError) {
    return res.status(400).json({ error: { code: 'bad_request', message: err.issues[0]?.message ?? 'Invalid input', details: err.issues } });
  }
  const e = err as { type?: string; status?: number; message?: string; code?: string };
  if (e?.type === 'entity.too.large') return res.status(413).json({ error: { code: 'too_large', message: 'Request body is too large' } });
  if (e?.type === 'entity.parse.failed') return res.status(400).json({ error: { code: 'bad_json', message: 'Malformed JSON body' } });
  if (e?.code === 'LIMIT_FILE_SIZE') return res.status(413).json({ error: { code: 'too_large', message: 'File exceeds the 10 MB limit' } });
  logger.error({ err, requestId: req.requestId, path: req.path }, 'unhandled error');
  res.status(500).json({ error: { code: 'internal', message: 'Something went wrong. Please try again.', requestId: req.requestId } });
}
