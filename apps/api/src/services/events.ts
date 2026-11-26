import { WEBHOOK_PAYLOAD_VERSION, type WebhookEvent } from '@voxpilot/shared';
import { db, type DbOrTx } from '../db/client';
import { domainEvents } from '../db/schema';
import { enqueue } from '../queue/queue';

/** Maximum workflow-triggered event chain depth (prevents infinite loops). */
export const MAX_EVENT_DEPTH = 3;

/**
 * Transactional outbox: the event row is written in the same transaction as the business
 * change, then a job fans it out to webhooks, workflows and notifications.
 */
export async function emitEvent(
  tenantId: string | null,
  type: WebhookEvent,
  data: Record<string, unknown>,
  opts: { tx?: DbOrTx; depth?: number; dedupeKey?: string } = {},
): Promise<string | null> {
  const depth = opts.depth ?? 0;
  if (depth > MAX_EVENT_DEPTH) return null;
  const tx = opts.tx ?? db;
  const [row] = await tx
    .insert(domainEvents)
    .values({
      tenantId,
      type,
      depth,
      dedupeKey: opts.dedupeKey ?? null,
      payload: { version: WEBHOOK_PAYLOAD_VERSION, data },
    })
    .onConflictDoNothing()
    .returning({ id: domainEvents.id });
  if (!row) return null;
  await enqueue('events.dispatch', { eventId: row.id }, { tx, tenantId, dedupeKey: `evt:${row.id}`, maxAttempts: 8 });
  return row.id;
}
