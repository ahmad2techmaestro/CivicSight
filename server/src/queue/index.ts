import { Queue, Worker, type Job } from 'bullmq';
import { Redis } from 'ioredis';
import { env } from '../config/env.js';
import { logger } from '../utils/logger.js';

export type JobName = 'detect' | 'notify' | 'investigate';
export type JobCtx = { attempt: number; maxAttempts: number };
type Handler = (data: any, ctx: JobCtx) => Promise<void>;

const MAX_ATTEMPTS = 3;
const handlers = new Map<JobName, Handler>();
export const registerHandler = (name: JobName, fn: Handler) => { handlers.set(name, fn); };

/** Queues need Redis. Without REDIS_URL work runs inline (synchronously, in-process) and the status endpoint says so. */
export const queuesEnabled = () => !!env.REDIS_URL;

let conn: Redis | null = null;
export const redis = () => (conn ??= new Redis(env.REDIS_URL!, { maxRetriesPerRequest: null }));
const queues = new Map<JobName, Queue>();
const workers: Worker[] = [];
const queue = (n: JobName) => { let q = queues.get(n); if (!q) { q = new Queue(n, { connection: redis() }); queues.set(n, q); } return q; };

export async function enqueue(name: JobName, data: unknown, opts: { jobId?: string } = {}) {
  if (!queuesEnabled()) {
    const h = handlers.get(name); if (!h) throw new Error(`no handler for ${name}`);
    await h(data, { attempt: 1, maxAttempts: 1 });
    return { mode: 'inline' as const };
  }
  const job = await queue(name).add(name, data, { ...opts, attempts: MAX_ATTEMPTS, backoff: { type: 'exponential', delay: 2000 }, removeOnComplete: { count: 1000 }, removeOnFail: { count: 5000 } });
  return { mode: 'queue' as const, jobId: job.id };
}

export function startWorkers() {
  if (!queuesEnabled() || env.RUN_WORKERS !== 'true' || workers.length) return;
  for (const [name, concurrency] of [['detect', 2], ['notify', 10], ['investigate', 2]] as const) {
    const w = new Worker(name, async (job: Job) => {
      const h = handlers.get(name); if (!h) throw new Error(`no handler for ${name}`);
      await h(job.data, { attempt: job.attemptsMade + 1, maxAttempts: job.opts.attempts ?? MAX_ATTEMPTS });
    }, { connection: redis(), concurrency });
    w.on('failed', (job, err) => logger.error({ job: job?.id, queue: name, err: err.message }, 'job failed'));
    w.on('error', (err) => logger.error({ queue: name, err: err.message }, 'worker error'));
    workers.push(w);
  }
  logger.info('BullMQ workers started');
}

export async function queueStats() {
  if (!queuesEnabled()) return null;
  const out: Record<string, unknown> = {};
  for (const n of ['detect', 'notify', 'investigate'] as const) out[n] = await queue(n).getJobCounts('waiting', 'active', 'delayed', 'failed', 'completed');
  return out;
}
export async function redisStatus(): Promise<'up' | 'down' | 'not_configured'> {
  if (!queuesEnabled()) return 'not_configured';
  try { return (await redis().ping()) === 'PONG' ? 'up' : 'down'; } catch { return 'down'; }
}
export async function closeQueues() {
  await Promise.all(workers.splice(0).map((w) => w.close()));
  await Promise.all([...queues.values()].map((q) => q.close())); queues.clear();
  if (conn) { await conn.quit().catch(() => {}); conn = null; }
}
