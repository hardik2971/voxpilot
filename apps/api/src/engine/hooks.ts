import { eq } from 'drizzle-orm';
import { db } from '../db/client';
import { domainEvents } from '../db/schema';
import { logger } from '../lib/logger';
import { enqueue, registerJob } from '../queue/queue';

/**
 * In-process subscribers to domain events (Google sync, form filling, messaging…).
 * Each matching hook runs as its own durable job, so one failing integration never blocks
 * webhooks, workflows or other hooks, and failures retry with backoff.
 */
export interface HookEvent {
  id: string;
  type: string;
  tenantId: string;
  depth: number;
  data: Record<string, any>;
  createdAt: Date;
}
type HookHandler = (event: HookEvent) => Promise<void>;

const hooks = new Map<string, { types: string[] | '*'; handler: HookHandler }>();

/** Register once at module load. `name` must be unique and stable (it is part of the job dedupe key). */
export function onDomainEvent(name: string, types: string[] | '*', handler: HookHandler) {
  hooks.set(name, { types, handler });
}

export async function enqueueEventHooks(event: { id: string; type: string; tenantId: string | null }) {
  if (!event.tenantId) return;
  for (const [name, h] of hooks) {
    if (h.types !== '*' && !h.types.includes(event.type)) continue;
    await enqueue('hooks.run', { hook: name, eventId: event.id }, { tenantId: event.tenantId, dedupeKey: `hook:${name}:${event.id}`, maxAttempts: 5 });
  }
}

registerJob('hooks.run', 'hooks', async (d: { hook: string; eventId: string }) => {
  const h = hooks.get(d.hook);
  if (!h) return;
  const [ev] = await db.select().from(domainEvents).where(eq(domainEvents.id, d.eventId));
  if (!ev || !ev.tenantId) return;
  try {
    await h.handler({ id: ev.id, type: ev.type, tenantId: ev.tenantId, depth: ev.depth, data: ((ev.payload as any)?.data ?? {}) as Record<string, any>, createdAt: ev.createdAt });
  } catch (err) {
    logger.warn({ err, hook: d.hook, eventId: d.eventId }, 'event hook failed');
    throw err;
  }
});

// --------------------------------------------------------------- Periodic tasks

const intervals = new Map<string, { everyMs: number; fn: () => Promise<void>; lastRun: number; running: boolean }>();

/** Register a periodic task (e.g. Google Calendar pull, template status sync). Runs inside the worker process. */
export function onInterval(name: string, everyMs: number, fn: () => Promise<void>) {
  intervals.set(name, { everyMs, fn, lastRun: 0, running: false });
}

/** Called by the worker loop every few seconds; runs each task when it is due, never overlapping itself. */
export async function runIntervalTasks(now = Date.now()) {
  for (const [name, t] of intervals) {
    if (t.running || now - t.lastRun < t.everyMs) continue;
    t.running = true;
    t.lastRun = now;
    t.fn()
      .catch((err) => logger.warn({ err, task: name }, 'periodic task failed'))
      .finally(() => {
        t.running = false;
      });
  }
}
