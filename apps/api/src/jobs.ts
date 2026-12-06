// Background jobs (CSV imports, report exports). With REDIS_URL they go through a BullMQ queue with retries;
// without it (tests, quick local runs) they run in-process right after the request returns.
import { Queue, Worker } from 'bullmq';
import { Redis } from 'ioredis';
import { config } from './config.js';
import { repos, type Job, type Repos } from './db.js';

type Handler = (job: Job, r: Repos) => Promise<{ output?: string; summary?: unknown }>;
const handlers: Partial<Record<Job['type'], Handler>> = {};
export const defineJob = (type: Job['type'], h: Handler) => { handlers[type] = h; };

const QUEUE = 'jobs';
let queue: Queue | null = null;
let worker: Worker | null = null;

/** Runs one job by id. Safe to re-run: a finished job is skipped, and handlers are idempotent. */
export async function runJob(storeId: string, jobId: string) {
  const r = repos(storeId);
  const job = await r.jobs.findById(jobId);
  if (!job || job.status === 'done') return;
  await r.jobs.update(jobId, { status: 'running' });
  try {
    const result = await handlers[job.type]!(job, r);
    await r.jobs.update(jobId, { status: 'done', output: result.output, summary: result.summary, error: undefined });
  } catch (e) {
    await r.jobs.update(jobId, { status: 'failed', error: e instanceof Error ? e.message : String(e) });
    throw e;
  }
}

export async function enqueue(r: Repos, type: Job['type'], userId: string, params: Record<string, unknown>, input?: string) {
  const job = await r.jobs.insert({ type, params, input, user_id: userId });
  const storeId = r.jobs.storeId;
  if (queue) {
    await queue.add(type, { store_id: storeId, job_id: job.id }, {
      jobId: job.id, attempts: 3, backoff: { type: 'exponential', delay: 2000 }, removeOnComplete: 1000, removeOnFail: 1000,
    });
  } else {
    setImmediate(() => runJob(storeId, job.id).catch(() => { /* recorded on the job */ }));
  }
  return job;
}

// shortcut: the worker runs inside the API process; move it to its own process when jobs get heavy.
export function startJobs(log: { error: (o: object, m: string) => void }) {
  if (!config.REDIS_URL) return;
  const connection = new Redis(config.REDIS_URL, { maxRetriesPerRequest: null });
  queue = new Queue(QUEUE, { connection });
  worker = new Worker(QUEUE, (j) => runJob(j.data.store_id, j.data.job_id), { connection, concurrency: 2 });
  worker.on('failed', (j, err) => log.error({ err, job_id: j?.id, attempts: j?.attemptsMade }, 'job failed'));
}
export async function stopJobs() {
  await worker?.close();
  await queue?.close();
}
