import os from 'node:os';
import { and, eq, inArray, lt, sql } from 'drizzle-orm';
import { db, type DbOrTx } from '../db/client';
import { jobs } from '../db/schema';
import { logger } from '../lib/logger';

/**
 * Durable PostgreSQL-backed job queue (the spec's "Redis + BullMQ or an equivalent durable queue").
 *  - Jobs survive restarts and are claimed with FOR UPDATE SKIP LOCKED, so multiple worker
 *    processes can run safely against the same database.
 *  - Exponential backoff on failure; jobs that exhaust attempts move to `failed` (dead-letter)
 *    and can be inspected and retried from the Super Admin queue monitor.
 *  - Optional dedupe keys make enqueueing idempotent.
 *  - Jobs can be enqueued inside a business transaction (transactional outbox semantics).
 */

export type JobHandler = (data: any, job: typeof jobs.$inferSelect) => Promise<unknown>;

const handlers = new Map<string, JobHandler>();
const QUEUE_OF: Record<string, string> = {};

export function registerJob(name: string, queue: string, handler: JobHandler) {
  handlers.set(name, handler);
  QUEUE_OF[name] = queue;
}

export interface EnqueueOptions {
  delayMs?: number;
  runAt?: Date;
  dedupeKey?: string;
  maxAttempts?: number;
  tenantId?: string | null;
  queue?: string;
  tx?: DbOrTx;
}

export async function enqueue(name: string, data: Record<string, unknown>, opts: EnqueueOptions = {}): Promise<string | null> {
  const runAt = opts.runAt ?? new Date(Date.now() + (opts.delayMs ?? 0));
  const rows = await (opts.tx ?? db)
    .insert(jobs)
    .values({
      name,
      queue: opts.queue ?? QUEUE_OF[name] ?? name.split('.')[0] ?? 'default',
      data,
      runAt,
      dedupeKey: opts.dedupeKey ?? null,
      maxAttempts: opts.maxAttempts ?? 5,
      tenantId: opts.tenantId ?? null,
    })
    .onConflictDoNothing()
    .returning({ id: jobs.id });
  if (rows[0]) wake();
  return rows[0]?.id ?? null;
}

const workerId = `${os.hostname()}:${process.pid}`;
let running = false;
let inFlight = 0;
let wakeResolver: (() => void) | null = null;

function wake() {
  wakeResolver?.();
}

async function claim(limit: number) {
  const result = await db.execute(sql`
    UPDATE jobs SET status = 'running', locked_at = now(), locked_by = ${workerId}, attempts = attempts + 1
    WHERE id IN (
      SELECT id FROM jobs
      WHERE status = 'pending' AND run_at <= now()
      ORDER BY run_at ASC
      LIMIT ${limit}
      FOR UPDATE SKIP LOCKED
    )
    RETURNING id`);
  const ids = ((result as any).rows ?? result).map((r: any) => r.id as string);
  if (!ids.length) return [];
  return db.select().from(jobs).where(inArray(jobs.id, ids));
}

async function runJob(job: typeof jobs.$inferSelect) {
  const handler = handlers.get(job.name);
  try {
    if (!handler) throw new Error(`No handler registered for job "${job.name}"`);
    await handler(job.data, job);
    await db.update(jobs).set({ status: 'completed', completedAt: new Date(), lockedAt: null, lastError: null }).where(eq(jobs.id, job.id));
  } catch (err) {
    const message = (err as Error)?.message ?? String(err);
    const exhausted = job.attempts >= job.maxAttempts;
    const backoffMs = Math.min(10 * 60_000, 2 ** job.attempts * 5_000);
    logger.warn({ job: job.name, jobId: job.id, attempt: job.attempts, err: message }, exhausted ? 'job failed permanently' : 'job failed, retrying');
    await db
      .update(jobs)
      .set({
        status: exhausted ? 'failed' : 'pending',
        runAt: exhausted ? job.runAt : new Date(Date.now() + backoffMs),
        lockedAt: null,
        lastError: message.slice(0, 2000),
      })
      .where(eq(jobs.id, job.id));
  }
}

/** Reset jobs whose worker died mid-run. */
async function recoverStale() {
  await db
    .update(jobs)
    .set({ status: 'pending', lockedAt: null })
    .where(and(eq(jobs.status, 'running'), lt(jobs.lockedAt, new Date(Date.now() - 5 * 60_000))));
}

export function startQueueWorker(opts: { concurrency?: number; pollMs?: number } = {}) {
  if (running) return;
  running = true;
  const concurrency = opts.concurrency ?? 4;
  const pollMs = opts.pollMs ?? 1000;
  void recoverStale();
  const staleTimer = setInterval(() => void recoverStale(), 60_000);

  const loop = async () => {
    while (running) {
      try {
        const free = concurrency - inFlight;
        if (free > 0) {
          const claimed = await claim(free);
          for (const job of claimed) {
            inFlight++;
            void runJob(job).finally(() => {
              inFlight--;
              wake();
            });
          }
          if (claimed.length === free) continue;
        }
      } catch (err) {
        logger.error({ err }, 'queue poll error');
      }
      await new Promise<void>((resolve) => {
        const t = setTimeout(resolve, pollMs);
        wakeResolver = () => {
          clearTimeout(t);
          wakeResolver = null;
          resolve();
        };
      });
    }
    clearInterval(staleTimer);
  };
  void loop();
  logger.info({ workerId, concurrency }, 'queue worker started');
}

export async function stopQueueWorker(timeoutMs = 15_000) {
  running = false;
  wake();
  const deadline = Date.now() + timeoutMs;
  while (inFlight > 0 && Date.now() < deadline) await new Promise((r) => setTimeout(r, 100));
}

/** Process every ready job synchronously (used by tests and the seeder). */
export async function drainQueue(maxRounds = 50) {
  for (let i = 0; i < maxRounds; i++) {
    const claimed = await claim(20);
    if (!claimed.length) return;
    for (const job of claimed) await runJob(job);
  }
}
