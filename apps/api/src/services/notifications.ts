import { db, type DbOrTx } from '../db/client';
import { notifications } from '../db/schema';

export async function notify(
  input: { tenantId: string | null; userId?: string | null; type: string; title: string; body?: string; link?: string; level?: 'info' | 'success' | 'warning' | 'error'; dedupeKey?: string },
  tx: DbOrTx = db,
) {
  await tx
    .insert(notifications)
    .values({
      tenantId: input.tenantId,
      userId: input.userId ?? null,
      type: input.type,
      title: input.title,
      body: input.body ?? '',
      link: input.link ?? null,
      level: input.level ?? 'info',
      dedupeKey: input.dedupeKey ?? null,
    })
    .onConflictDoNothing();
}
