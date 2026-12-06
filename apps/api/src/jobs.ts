// Background jobs (CSV imports, report exports). With REDIS_URL they go through a BullMQ queue with retries;
// without it (tests, quick local runs) they run in-process right after the request returns.
import { Queue, Worker } from 'bullmq';
import { Redis } from 'ioredis';
import { config } from './config.js';
import { repos, type Job, type Repos } from './db.js';
import { log } from './log.js';

type Handler = (job: Job, r: Repos) => Promise<{ output?: string; summary?: unknown }>;
const handlers: Partial<Record<Job['type'], Handler>> = {};
export const defineJob = (type: Job['type'], h: Handler) => { handlers[type] = h; };

// Tasks (expiring an unpaid order, sending an email, the billing sweep) carry only ids and leave no job document.
// `id` names the task instance: scheduling the same name + id twice runs it once (with Redis).
type TaskData = { id: string; store_id?: string } & Record<string, string | undefined>;
const tasks: Record<string, (d: TaskData) => Promise<void>> = {};
export const defineTask = (name: string, fn: (d: TaskData) => Promise<void>) => { tasks[name] = fn; };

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

/** Runs a task after a delay. With Redis the delay survives restarts and failures are retried. */
export async function schedule(name: string, data: TaskData, delayMs: number) {
  if (queue) {
    await queue.add(name, data, {
      jobId: `${name}-${data.id}`.replaceAll(':', '.'), delay: delayMs, attempts: 3, backoff: { type: 'exponential', delay: 2000 }, removeOnComplete: 1000, removeOnFail: 1000,
    });
  } else {
    // shortcut: without Redis the timer is lost if the process restarts; set REDIS_URL in production.
    setTimeout(() => tasks[name](data).catch((err) => log.error({ err, task: name }, 'task failed')), delayMs).unref();
  }
}

/** Runs a task every `everyMs` (one schedule across all API instances when Redis is used). */
export async function every(name: string, everyMs: number) {
  if (queue) await queue.upsertJobScheduler(name, { every: everyMs }, { name, data: { id: name } });
  // shortcut: without Redis each process runs its own timer; fine for one dev process.
  else setInterval(() => tasks[name]({ id: name }).catch((err) => log.error({ err, task: name }, 'task failed')), everyMs).unref();
}

/** Runs a task once a day at `hourUtc`:00 UTC (one schedule across all API instances when Redis is used). */
export async function daily(name: string, hourUtc: number) {
  if (queue) { await queue.upsertJobScheduler(name, { pattern: `0 ${hourUtc} * * *`, tz: 'UTC' }, { name, data: { id: name } }); return; }
  // shortcut: without Redis, an hourly check in this process; a restart during the hour can run it twice.
  let last = '';
  setInterval(() => {
    const now = new Date();
    if (now.getUTCHours() !== hourUtc || last === now.toISOString().slice(0, 10)) return;
    last = now.toISOString().slice(0, 10);
    tasks[name]({ id: name }).catch((err) => log.error({ err, task: name }, 'task failed'));
  }, 3600e3).unref();
}

// shortcut: the worker runs inside the API process; move it to its own process when jobs get heavy.
export function startJobs() {
  if (!config.REDIS_URL) return;
  const connection = new Redis(config.REDIS_URL, { maxRetriesPerRequest: null });
  queue = new Queue(QUEUE, { connection });
  worker = new Worker(QUEUE, (j) => (tasks[j.name] ? tasks[j.name](j.data) : runJob(j.data.store_id, j.data.job_id)), { connection, concurrency: 2 });
  worker.on('failed', (j, err) => log.error({ err, job_id: j?.id, attempts: j?.attemptsMade }, 'job failed'));
}
export async function stopJobs() {
  await worker?.close();
  await queue?.close();
}
