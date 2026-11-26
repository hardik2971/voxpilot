import type { Request } from 'express';
import { db, type DbOrTx } from '../db/client';
import { auditLogs } from '../db/schema';
import { logger } from '../lib/logger';

export interface AuditActor {
  userId?: string | null;
  email?: string | null;
  tenantId?: string | null;
  ip?: string | null;
  userAgent?: string | null;
}

export function actorFromReq(req: Request): AuditActor {
  return {
    userId: req.auth?.userId ?? null,
    email: req.auth?.email ?? null,
    tenantId: req.auth?.tenantId ?? null,
    ip: req.ip ?? null,
    userAgent: req.get('user-agent') ?? null,
  };
}

/** Append-only audit trail for privileged actions and access to sensitive content. */
export async function audit(
  actor: AuditActor | Request,
  action: string,
  target?: { type?: string; id?: string | null; tenantId?: string | null },
  metadata: Record<string, unknown> = {},
  tx: DbOrTx = db,
): Promise<void> {
  const a: AuditActor = 'method' in actor ? actorFromReq(actor as Request) : (actor as AuditActor);
  if ('method' in actor && (actor as Request).auth?.supportGrantId) {
    metadata = { ...metadata, supportGrantId: (actor as Request).auth!.supportGrantId };
  }
  try {
    await tx.insert(auditLogs).values({
      actorId: a.userId ?? null,
      actorEmail: a.email ?? null,
      tenantId: target?.tenantId !== undefined ? target.tenantId : (a.tenantId ?? null),
      action,
      targetType: target?.type ?? null,
      targetId: target?.id ?? null,
      metadata,
      ip: a.ip ?? null,
      userAgent: a.userAgent?.slice(0, 300) ?? null,
    });
  } catch (err) {
    logger.error({ err, action }, 'failed to write audit log');
  }
}
