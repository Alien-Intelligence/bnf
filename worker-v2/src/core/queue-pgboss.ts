/**
 * pg-boss-backed queue — the production bucket transport. Implements the same
 * `QueueClient` contract as MemoryQueue, so stages/tests are identical against
 * either. Mirrors V1's proven pg-boss v10 usage:
 *  - `createQueue(name, policy)` is idempotent; each queue carries its stage's
 *    retry policy (retryLimit/retryDelay/retryBackoff).
 *  - `work(name, {batchSize}, handler)` gets a BATCH of jobs; we Promise.all over
 *    them and `boss.fail(name, job.id)` per-job on throw, so one bad job doesn't
 *    fail the whole batch and pg-boss's retry fires per job.
 *  - `counts()` reads the `pgboss.job` table by state for the progress read-model.
 */
import { setTimeout as delay } from "node:timers/promises";

import PgBoss from "pg-boss";
import { Client, Pool, type PoolConfig } from "pg";

import { assertAttemptsSpent, spentFromRetryLimit } from "./queue-attempts.js";
import type { QueueClient, QueueCounts, QueueMessage, QueuePolicyOpts, SendOpts } from "./types.js";

interface QueuePolicy {
  retryLimit: number;
  retryDelaySec: number;
  retryBackoff: boolean;
  /**
   * pg-boss's per-delivery wall-clock ceiling. Undefined would mean pg-boss's
   * SILENT 15-minute default — the thing that wedged prod run efe5d747 (F7/F10,
   * see PipelineStage.expireInSeconds), so every stage declares it.
   */
  expireInSeconds: number;
}

/**
 * How long `stop()` waits for in-flight handlers before pg-boss stops waiting.
 * The pod's terminationGracePeriodSeconds is 120s, and pg-boss's own default
 * graceful wait is 30s — far under a 135s BnF fetch, so a deploy used to kill
 * in-flight deliveries that (pre-Slice-3) could orphan their doc (F12). 110s
 * leaves ~10s for the rest of shutdown inside the pod's grace window.
 */
const GRACEFUL_STOP_TIMEOUT_MS = 110_000;

/** pg-boss's schema: its default, as PgBoss is constructed without `schema`. */
export const PGBOSS_SCHEMA = "pgboss";

/** The fetch-order index of a pg-boss queue partition (see createQueueWithIndex). */
export function fetchOrderIndexName(partition: string): string {
  return `${partition}_fetch`;
}

/** The order pg-boss v10's fetch reads a queue in (plans.js fetchNextJob), name first. */
export const FETCH_ORDER_COLUMNS = "name, priority DESC, created_on, id";

/**
 * The pg-boss job state the fetch reads below: it takes `state < 'active'`
 * (created and retry), so the index covers exactly those rows.
 */
export const FETCHABLE_BELOW_STATE = "active";

/** Postgres truncates longer identifiers silently; an index name must fit. */
const MAX_IDENTIFIER_LENGTH = 63;

/**
 * Wall-clock ceiling of one fetch-order index build. It reads the whole queue
 * partition: 22 s for the 3.06M-job v2.fetch partition on 2026-10-28. A build
 * cut off by it leaves an INVALID index, which the next start rebuilds.
 */
const FETCH_ORDER_INDEX_BUILD_TIMEOUT_MS = 15 * 60_000;

/**
 * The session advisory lock a worker holds while it creates a queue and its index.
 * Whoever deletes a queue takes it too (through lockQueueSetup): delete_queue and
 * create_queue deadlock on the `queue` and `job` tables otherwise.
 */
export const QUEUE_SETUP_LOCK_KEY = `${PGBOSS_SCHEMA}.queue_setup`;
const QUEUE_SETUP_LOCK_POLL_MS = 250;

/**
 * Wall-clock ceiling of the wait before a queue is created: the advisory setup
 * lock and the `pgboss.job` lock the create takes, together. One index build's
 * own ceiling, since the holder of the advisory lock is usually building one.
 */
const QUEUE_SETUP_LOCK_WAIT_MS = FETCH_ORDER_INDEX_BUILD_TIMEOUT_MS;

/**
 * How long one attempt waits for the ACCESS EXCLUSIVE lock on `pgboss.job`.
 * Short on purpose: from the moment the request is queued, every statement on
 * `pgboss.job` (every send, fetch, complete and fail of every worker) queues
 * behind it, so a long wait would stall the whole pipeline. A timed-out attempt
 * rolls back, which releases that queue at once, and is retried after a pause.
 */
const QUEUE_CREATE_LOCK_TIMEOUT_MS = 1_000;

/** Pause after a timed-out attempt: doubled per attempt, capped, so the others' traffic runs in between. */
const QUEUE_CREATE_RETRY_BASE_MS = 250;
const QUEUE_CREATE_RETRY_MAX_MS = 4_000;

/** Postgres SQLSTATE of a statement cancelled by `lock_timeout`. */
const LOCK_NOT_AVAILABLE = "55P03";

/** The two waits of a queue's setup; overridable so a test need not wait out the real ceiling. */
export interface QueueSetupTimings {
  /** Ceiling of the wait for the setup locks (see QUEUE_SETUP_LOCK_WAIT_MS). */
  lockWaitMs: number;
  /** One attempt's `lock_timeout` on `pgboss.job` (see QUEUE_CREATE_LOCK_TIMEOUT_MS). */
  createLockTimeoutMs: number;
}

const DEFAULT_SETUP_TIMINGS: QueueSetupTimings = {
  lockWaitMs: QUEUE_SETUP_LOCK_WAIT_MS,
  createLockTimeoutMs: QUEUE_CREATE_LOCK_TIMEOUT_MS,
};

/** pg-boss's expiry ceiling (attorney.js POLICY.MAX_EXPIRATION_HOURS). */
const MAX_EXPIRATION_HOURS = 24;

const QUEUE_POLICIES: readonly string[] = ["standard", "short", "singleton", "stately"];

/** The partition table of a queue, or null when the queue does not exist. */
async function queuePartition(client: Client, queue: string): Promise<string | null> {
  const { rows } = await client.query<{ partition_name: string }>(
    `SELECT partition_name FROM ${PGBOSS_SCHEMA}.queue WHERE name = $1`,
    [queue],
  );
  return rows[0]?.partition_name ?? null;
}

async function indexState(client: Client, index: string): Promise<"absent" | "invalid" | "valid"> {
  const { rows } = await client.query<{ valid: boolean }>(
    `SELECT i.indisvalid AS valid
     FROM pg_index i
     JOIN pg_class c ON c.oid = i.indexrelid
     JOIN pg_namespace n ON n.oid = c.relnamespace
     WHERE n.nspname = $1 AND c.relname = $2`,
    [PGBOSS_SCHEMA, index],
  );
  const row = rows[0];
  if (row === undefined) return "absent";
  return row.valid ? "valid" : "invalid";
}

/**
 * Take the setup lock by trying, never by waiting in Postgres: a statement
 * blocked on the lock holds a snapshot, and the CREATE INDEX CONCURRENTLY of the
 * worker that has the lock waits for every older snapshot to end, so the two
 * would deadlock. Bounded by one index build's own ceiling.
 */
export async function lockQueueSetup(client: Client, deadline: number, waitMs: number): Promise<void> {
  for (;;) {
    const { rows } = await client.query<{ locked: boolean }>("SELECT pg_try_advisory_lock(hashtext($1)) AS locked", [
      QUEUE_SETUP_LOCK_KEY,
    ]);
    if (rows[0]?.locked === true) return;
    if (Date.now() >= deadline) {
      throw new Error(`PgBossQueue: another worker held the queue setup lock for ${waitMs} ms`);
    }
    await delay(QUEUE_SETUP_LOCK_POLL_MS);
  }
}

/** Build the fetch-order index of an existing queue unless it is there and valid. Needs the setup lock. */
async function buildFetchOrderIndex(client: Client, queue: string): Promise<void> {
  const table = await queuePartition(client, queue);
  if (table === null) throw new Error(`PgBossQueue: queue ${queue} has no pg-boss partition`);
  const index = fetchOrderIndexName(table);
  if (index.length > MAX_IDENTIFIER_LENGTH) {
    throw new Error(`PgBossQueue: index name ${index} is over ${MAX_IDENTIFIER_LENGTH} characters`);
  }
  const state = await indexState(client, index);
  if (state === "valid") return;
  const schema = client.escapeIdentifier(PGBOSS_SCHEMA);
  if (state === "invalid") {
    await client.query(`DROP INDEX CONCURRENTLY ${schema}.${client.escapeIdentifier(index)}`);
  }
  await client.query(
    `CREATE INDEX CONCURRENTLY ${client.escapeIdentifier(index)}
     ON ${schema}.${client.escapeIdentifier(table)} (${FETCH_ORDER_COLUMNS})
     WHERE state < ${client.escapeLiteral(FETCHABLE_BELOW_STATE)}`,
  );
}

function assertQueueArg(ok: boolean, message: string): void {
  if (!ok) throw new Error(`PgBossQueue: ${message}`);
}

/**
 * The JSON `pgboss.create_queue` takes: the keys, the defaults and the checks of
 * pg-boss 10.4's own `createQueue` (manager.js createQueue, attorney.js
 * checkQueueArgs), which this module no longer calls (see createQueueLocked).
 * A key left undefined is dropped by JSON.stringify, as pg-boss's own call does,
 * and the function then writes NULL. Only the policy has a default, as in pg-boss.
 */
export function queueCreateArgs(options: PgBoss.Queue): string {
  const policy = options.policy ?? "standard";
  assertQueueArg(QUEUE_POLICIES.includes(policy), `${policy} is not a valid queue policy`);
  const { retryLimit, retryDelay, retryBackoff, expireInSeconds, retentionMinutes, deadLetter } = options;
  assertQueueArg(retryDelay === undefined || (Number.isInteger(retryDelay) && retryDelay >= 0), "retryDelay must be an integer >= 0");
  assertQueueArg(retryLimit === undefined || (Number.isInteger(retryLimit) && retryLimit >= 0), "retryLimit must be an integer >= 0");
  assertQueueArg(retryBackoff === undefined || typeof retryBackoff === "boolean", "retryBackoff must be either true or false");
  assertQueueArg(expireInSeconds === undefined || expireInSeconds >= 1, "expireInSeconds must be at least 1");
  assertQueueArg(
    expireInSeconds === undefined || expireInSeconds / 60 / 60 < MAX_EXPIRATION_HOURS,
    `expiration cannot exceed ${MAX_EXPIRATION_HOURS} hours`,
  );
  assertQueueArg(retentionMinutes === undefined || retentionMinutes >= 1, "retentionMinutes must be at least 1");
  assertQueueArg(deadLetter === undefined || typeof deadLetter === "string", "deadLetter must be a string");
  return JSON.stringify({ policy, retryLimit, retryDelay, retryBackoff, expireInSeconds, retentionMinutes, deadLetter });
}

/** Whether a failed statement was cut off by `lock_timeout`. */
function isLockTimeout(err: unknown): boolean {
  return typeof err === "object" && err !== null && "code" in err && err.code === LOCK_NOT_AVAILABLE;
}

/** Undo a failed attempt. A rollback that fails too (a dead connection) must not hide the first error. */
async function rollbackQuietly(client: Client): Promise<void> {
  await client.query("ROLLBACK").catch((e: unknown) => console.error("[pg-boss] queue setup rollback failed:", e));
}

/**
 * Create the queue under ACCESS EXCLUSIVE on `pgboss.job`, unless it exists.
 *
 * pg-boss's `create_queue` ends with ATTACH PARTITION, which only takes SHARE
 * UPDATE EXCLUSIVE on `pgboss.job`. A session that builds its partition list of
 * `pgboss.job` while that attach commits keeps a stale list (Postgres 17, upstream
 * bug #19690, an accepted trade-off): on that pooled connection inserts into the
 * new queue fail with "no partition of relation job found", and reads, fetches,
 * completes and fails of it see no row, until the table is invalidated again.
 * Under ACCESS EXCLUSIVE no session is partway through reading `pgboss.job`, so
 * none can hold a list that the attach then outdates.
 *
 * The transaction holds only the lock, the existence re-check and the create (the
 * fetch-order index is built after it). An attempt that cannot get the lock within
 * `lock_timeout` rolls back and is retried with backoff until `deadline`.
 */
async function createQueueLocked(
  client: Client,
  name: string,
  options: PgBoss.Queue,
  deadline: number,
  timings: QueueSetupTimings,
): Promise<void> {
  const args = queueCreateArgs(options);
  const job = `${client.escapeIdentifier(PGBOSS_SCHEMA)}.job`;
  for (let attempt = 0; ; attempt++) {
    try {
      await client.query("BEGIN");
      await client.query("SELECT set_config('lock_timeout', $1, true)", [`${timings.createLockTimeoutMs}ms`]);
      // ONLY the parent: every session that builds the partition list opens the parent
      // first, so this excludes them all, while work on existing queues' partitions
      // (an index build, a vacuum) neither delays the create nor is delayed by it.
      await client.query(`LOCK TABLE ONLY ${job} IN ACCESS EXCLUSIVE MODE`);
      // Another worker (an older one without the advisory lock) may have created it meanwhile.
      if ((await queuePartition(client, name)) === null) {
        await client.query(`SELECT ${client.escapeIdentifier(PGBOSS_SCHEMA)}.create_queue($1, $2::json)`, [name, args]);
      }
      await client.query("COMMIT");
      return;
    } catch (e) {
      await rollbackQuietly(client);
      if (isAlreadyExists(e)) return;
      if (!isLockTimeout(e)) throw e;
      const pause = Math.min(QUEUE_CREATE_RETRY_MAX_MS, QUEUE_CREATE_RETRY_BASE_MS * 2 ** attempt);
      if (Date.now() + pause >= deadline) {
        throw new Error(
          `PgBossQueue: could not lock ${PGBOSS_SCHEMA}.job to create queue ${name} within ${timings.lockWaitMs} ms ` +
            `(${attempt + 1} attempts: another session kept it)`,
        );
      }
      await delay(pause);
    }
  }
}

/** The policy a caller declares, with the transport's chosen defaults filled in. */
function toPolicy(opts: QueuePolicyOpts): QueuePolicy {
  return {
    retryLimit: opts.retryLimit ?? 3,
    retryDelaySec: Math.max(1, Math.round((opts.retryDelayMs ?? 5_000) / 1000)),
    retryBackoff: opts.retryBackoff ?? true,
    // 600s, not pg-boss's silent 15-min default: a caller that doesn't declare
    // a ceiling still gets a chosen one (see PipelineStage.expireInSeconds).
    expireInSeconds: opts.expireInSeconds ?? 600,
  };
}

/** Postgres codes of a create that lost a race to another creator — the queue exists. */
const ALREADY_EXISTS_CODES = new Set(["23505", "42P07"]);

function isAlreadyExists(err: unknown): boolean {
  return (
    typeof err === "object" &&
    err !== null &&
    "code" in err &&
    typeof err.code === "string" &&
    ALREADY_EXISTS_CODES.has(err.code)
  );
}

export class PgBossQueue implements QueueClient {
  private boss: PgBoss | null = null;
  private pool: Pool | null = null;
  private readonly policies = new Map<string, QueuePolicy>();
  private readonly created = new Set<string>();
  /** The policy last written to each queue's row (identity of the `policies` entry). */
  private readonly applied = new Map<string, QueuePolicy>();
  /** Set on stop() so the sliding-window pumps stop fetching new work. */
  private stopped = false;
  /** The per-queue safety-poll timers, cleared on stop(). */
  private readonly workTimers: NodeJS.Timeout[] = [];
  /** Handlers currently running across ALL queues — what stop() drains on. */
  private inFlight = 0;

  /** pg-boss's own pool — built from the caller's config, so it carries both timeouts. */
  private bossPool: Pool | null = null;

  /**
   * `poolConfig` (config.ts pgPoolConfig) is used for BOTH pools — pg-boss's
   * (through its `db` adapter: its own options cannot carry
   * connectionTimeoutMillis) and the read-model one — so neither a job send
   * nor a count can wait forever for a client or a statement.
   */
  constructor(
    private readonly poolConfig: PoolConfig,
    private readonly timings: QueueSetupTimings = DEFAULT_SETUP_TIMINGS,
  ) {}

  async start(): Promise<void> {
    if (this.boss) return;
    const bossPool = new Pool(this.poolConfig);
    this.bossPool = bossPool;
    const boss = new PgBoss({
      // Off: the timekeeper creates its `__pgboss__send-it` queue through pg-boss's own
      // createQueue, without our setup lock and without ACCESS EXCLUSIVE on pgboss.job
      // (see createQueueLocked). Nothing here uses pg-boss schedules.
      schedule: false,
      db: { executeSql: (text: string, values: unknown[]) => bossPool.query(text, values) },
    });
    boss.on("error", (err: Error) => console.error("[pg-boss] error:", err.message));
    await boss.start();
    this.boss = boss;
    // Read-model pool (counts / countsForDocs / liveDocJobIds) — separate from
    // pg-boss's own. `statement_timeout` because pg has NO query timeout by
    // default: a lock wait or a bad plan would park the caller forever, and one
    // of those callers is now the reconciliation sweep (CLAUDE_ERROR_PATTERNS
    // §14 — every external await bounded). 30s is ~100× the measured cost of
    // these queries, so it only ever fires on something genuinely stuck.
    this.pool = new Pool(this.poolConfig);
  }

  private b(): PgBoss {
    if (!this.boss) throw new Error("PgBossQueue not started");
    return this.boss;
  }

  /**
   * Complete or fail a delivery. After stop() (pg-boss closed) there is
   * nothing to talk to: the job is deliberately left `active` and expires —
   * logged, never a throw out of a finished handler.
   */
  private async settle(
    queue: string,
    jobId: string,
    outcome: { kind: "complete" } | { kind: "fail"; error: string },
  ): Promise<void> {
    const boss = this.boss;
    if (boss === null) {
      console.error(
        `[pg-boss] ${queue}/${jobId} finished after stop(): left active, pg-boss expires it`,
      );
      return;
    }
    const call =
      outcome.kind === "complete" ? boss.complete(queue, jobId) : boss.fail(queue, jobId, { error: outcome.error });
    await call.catch((e: unknown) => console.error(`[pg-boss] ${outcome.kind}() failed:`, e));
  }

  /**
   * Create the queue if absent, then UPDATE its policy if it already existed.
   *
   * The update is not redundant: `create_queue` is `ON CONFLICT DO NOTHING`, so on
   * an existing queue — which is every queue in a deployed environment — a new
   * policy would be silently ignored. That is why prod queues still carried
   * `expire_seconds = NULL` (pg-boss's 15-min default) long after the stages
   * "declared" their retry policy: nothing ever wrote the row again. `updateQueue`
   * COALESCEs each column, so it applies the declared values without clobbering
   * anything we don't set.
   *
   * The early return is for a queue whose CURRENT policy is already written:
   * a `send` before the consuming stage's `work()` (a producer stage that
   * starts first) creates the row without a policy, and the later `work()`
   * must still write it — `applied` tracks which policy the row has.
   */
  private async ensureQueue(name: string): Promise<QueuePolicy> {
    const p = this.policies.get(name);
    if (!p) {
      // A job sent with pg-boss's defaults would carry the silent 15-min
      // expiry and retry_limit 2 (pass-6 item 9): every queue is declared by
      // its consuming stage (Pipeline.start) before anything is sent.
      throw new Error(`PgBossQueue: queue ${name} has no declared policy (declare() it before sending or working)`);
    }
    if (this.created.has(name) && this.applied.get(name) === p) return p;
    const queueOpts = {
      name,
      retryLimit: p.retryLimit,
      retryDelay: p.retryDelaySec,
      retryBackoff: p.retryBackoff,
      expireInSeconds: p.expireInSeconds,
    };
    if (!this.created.has(name)) {
      await this.createQueueWithIndex(name, queueOpts);
      this.created.add(name);
    }
    // A failed policy write throws: the queue is not recorded as applied, so
    // the next send or work() writes it again.
    await this.b().updateQueue(name, queueOpts);
    this.applied.set(name, p);
    return p;
  }

  /**
   * Create the queue if absent, with the index pg-boss v10's fetch needs and does
   * not create. Its fetch orders a
   * queue by `priority desc, created_on, id` (plans.js fetchNextJob), but its
   * partition indexes cover (name, start_after) only, so every fetch sorted the
   * whole backlog: 1.6 s and ~1 GB read per call at 3M queued jobs, which starved
   * the work() pools. Indexed, the call takes 0.5 ms and ALTO throughput rose
   * 3.6× (2026-10-28, ai-memories tech/repos/bnf/ingest-throughput-large-backlog).
   *
   * Built CONCURRENTLY so jobs keep flowing, on a client of its own: CONCURRENTLY
   * cannot run in a transaction (no SET LOCAL), the pool's statement_timeout
   * would cut a large build, and a session SET on a pooled connection would
   * outlive this call. An INVALID index (a build that failed earlier) is dropped
   * and rebuilt.
   *
   * The whole step runs under one advisory lock, taken by every worker for every
   * queue. Two pg-boss `create_queue` calls at once can deadlock: each inserts
   * into `queue`, then needs a stronger lock on that table for its partition's
   * foreign key. The same goes for two concurrent index builds. A queue that is
   * already complete, the normal start, takes no lock.
   */
  private async createQueueWithIndex(name: string, options: PgBoss.Queue): Promise<void> {
    const client = new Client({ ...this.poolConfig, statement_timeout: FETCH_ORDER_INDEX_BUILD_TIMEOUT_MS });
    await client.connect();
    try {
      const before = await queuePartition(client, name);
      if (before !== null && (await indexState(client, fetchOrderIndexName(before))) === "valid") return;

      const deadline = Date.now() + this.timings.lockWaitMs;
      await lockQueueSetup(client, deadline, this.timings.lockWaitMs);
      try {
        if ((await queuePartition(client, name)) === null) {
          await createQueueLocked(client, name, options, deadline, this.timings);
        }
        await buildFetchOrderIndex(client, name);
      } finally {
        await client.query("SELECT pg_advisory_unlock(hashtext($1))", [QUEUE_SETUP_LOCK_KEY]);
      }
    } finally {
      await client.end();
    }
  }

  declare(queue: string, policy: QueuePolicyOpts): void {
    const next = toPolicy(policy);
    const current = this.policies.get(queue);
    const same =
      current !== undefined &&
      current.retryLimit === next.retryLimit &&
      current.retryDelaySec === next.retryDelaySec &&
      current.retryBackoff === next.retryBackoff &&
      current.expireInSeconds === next.expireInSeconds;
    if (!same) this.policies.set(queue, next);
  }

  /** The job-level options every job of `queue` carries (they override the queue row). */
  private jobOpts(p: QueuePolicy, spent: number): Record<string, unknown> {
    return {
      // A hand-back's copy: only what is left of the budget (the attempts
      // are recovered from it, runJob).
      retryLimit: Math.max(0, p.retryLimit - spent),
      retryDelay: p.retryDelaySec,
      retryBackoff: p.retryBackoff,
      expireInSeconds: p.expireInSeconds,
    };
  }

  async send<T>(queue: string, payload: T, opts?: SendOpts): Promise<void> {
    const spent = opts?.attemptsSpent ?? 0;
    assertAttemptsSpent(spent);
    const p = await this.ensureQueue(queue);
    const sendOpts = this.jobOpts(p, spent);
    // Defer delivery (e.g. the OCR poll re-enqueue) — pg-boss takes whole seconds.
    if (opts?.startAfterMs && opts.startAfterMs > 0) {
      sendOpts.startAfter = Math.max(1, Math.round(opts.startAfterMs / 1000));
    }
    await this.b().send(queue, payload as object, sendOpts);
  }

  async sendMany<T>(queue: string, payloads: readonly T[]): Promise<void> {
    const p = await this.ensureQueue(queue);
    const opts = this.jobOpts(p, 0);
    await this.b().insert(
      payloads.map((data) => ({ name: queue, data: data as object, ...opts })),
    );
  }

  /**
   * Consume `queue` with a SLIDING-WINDOW worker pool of up to `concurrency`
   * in-flight jobs — NOT pg-boss's batch handler.
   *
   * The batch handler (`boss.work({batchSize})`) is a BARRIER: it fetches a batch,
   * marks them all `active`, and does not fetch the next batch until the handler
   * resolves for the WHOLE batch (a `Promise.all`). So a batch drains at the speed
   * of its slowest member; during the tail, slots sit idle and no new work is
   * pulled — and a single straggler (a slow BnF fetch, worse with the 135s timeout)
   * freezes every other slot. Measured effect: the fetch stage held ~128 jobs in
   * `active` (the whole checked-out batch) while only ~20 were truly in flight at
   * BnF, capping throughput at ~600/min against a 1000/min quota.
   *
   * Instead we `fetch` exactly the free capacity, start each job independently, and
   * `complete`/`fail` it the instant it finishes — refilling that one slot at once.
   * A straggler holds only its own slot; the rate gate stays continuously fed; the
   * `active` count becomes the TRUE in-flight number, not a checked-out batch.
   */
  async work<T>(
    queue: string,
    handler: (msg: QueueMessage<T>) => Promise<void>,
    opts: QueuePolicyOpts & { concurrency: number },
  ): Promise<void> {
    this.declare(queue, opts);
    const policy = await this.ensureQueue(queue);

    const cap = Math.max(1, Math.floor(opts.concurrency));
    let inFlight = 0; // this queue's slots (the pump's own accounting)
    let pumping = false; // guards against overlapping fetch loops

    const runJob = (job: PgBoss.JobWithMetadata<T>): void => {
      inFlight++;
      this.inFlight++; // process-wide, so stop() can drain across all queues
      void (async () => {
        try {
          // A hand-back's copy was sent with a reduced retry_limit: the
          // deliveries its predecessors spent are the difference.
          const spent = spentFromRetryLimit(policy.retryLimit, job.retryLimit);
          const attempts = spent + (job.retryCount ?? 0) + 1;
          await handler({ id: job.id, payload: job.data, attempts });
          await this.settle(queue, job.id, { kind: "complete" });
        } catch (err) {
          const error = err instanceof Error ? err.message : String(err);
          await this.settle(queue, job.id, { kind: "fail", error });
        } finally {
          inFlight--;
          this.inFlight--;
          void pump(); // a slot freed → refill immediately
        }
      })();
    };

    const pump = async (): Promise<void> => {
      if (this.stopped || pumping) return;
      pumping = true;
      try {
        while (!this.stopped) {
          const free = cap - inFlight;
          if (free <= 0) break; // pool full → completions will re-pump
          const jobs = await this.b().fetch<T>(queue, {
            batchSize: free,
            includeMetadata: true,
          });
          if (!jobs || jobs.length === 0) break; // queue drained → the poll timer retries
          for (const job of jobs) runJob(job);
          if (jobs.length < free) break; // fewer than asked → nothing left to pull now
        }
      } catch (e) {
        console.error(`[pg-boss] fetch() failed for ${queue}:`, e);
      } finally {
        pumping = false;
      }
    };

    // Safety poll: catches jobs that arrive while the pool is idle (the
    // completion-driven re-pump only fires while jobs are draining).
    const timer = setInterval(() => void pump(), 1_000);
    this.workTimers.push(timer);
    void pump();
  }

  async counts(queue: string): Promise<QueueCounts> {
    const pool = this.pool;
    if (!pool) throw new Error("PgBossQueue not started");
    const { rows } = await pool.query<{ state: string; n: string }>(
      `SELECT state, count(*)::text n FROM pgboss.job WHERE name = $1 GROUP BY state`,
      [queue],
    );
    const by = new Map(rows.map((r) => [r.state, Number(r.n)]));
    return {
      queued: (by.get("created") ?? 0) + (by.get("retry") ?? 0),
      running: by.get("active") ?? 0,
      completed: by.get("completed") ?? 0,
      failed: by.get("failed") ?? 0,
    };
  }

  async countsForDocs(queue: string, docJobIds: readonly string[]): Promise<QueueCounts> {
    const pool = this.pool;
    if (!pool) throw new Error("PgBossQueue not started");
    if (docJobIds.length === 0) return { queued: 0, running: 0, completed: 0, failed: 0 };
    // Only the IN-FLIGHT states (active/created/retry) — these are what the card
    // shows per stage, and pg-boss's (name,state) index keeps this cheap even when
    // the queue holds tens of thousands of COMPLETED jobs (which we never scan).
    // completed/failed come from the run-scoped doc-state, not from here.
    const { rows } = await pool.query<{ state: string; n: string }>(
      `SELECT state, count(*)::text n FROM pgboss.job
        WHERE name = $1 AND state IN ('active','created','retry')
          AND data->>'docJobId' = ANY($2)
        GROUP BY state`,
      [queue, docJobIds as string[]],
    );
    const by = new Map(rows.map((r) => [r.state, Number(r.n)]));
    return {
      queued: (by.get("created") ?? 0) + (by.get("retry") ?? 0),
      running: by.get("active") ?? 0,
      completed: 0,
      failed: 0,
    };
  }

  /**
   * ONE query per sweep: the live (`created`/`active`/`retry`) jobs across the
   * given queues whose payload carries one of the given docJobIds. `name = ANY`
   * prunes to those queues' partitions (pg-boss list-partitions `pgboss.job` by
   * queue name) and the state filter keeps it off the completed/failed mass —
   * the same shape countsForDocs already runs in prod, widened to N queues.
   */
  async liveDocJobIds(
    queues: readonly string[],
    docJobIds: readonly string[],
  ): Promise<ReadonlySet<string>> {
    const pool = this.pool;
    if (!pool) throw new Error("PgBossQueue not started");
    if (queues.length === 0 || docJobIds.length === 0) return new Set<string>();
    const { rows } = await pool.query<{ doc_job_id: string }>(
      `SELECT DISTINCT data->>'docJobId' AS doc_job_id FROM pgboss.job
        WHERE name = ANY($1) AND state IN ('active','created','retry')
          AND data->>'docJobId' = ANY($2)`,
      [queues as string[], docJobIds as string[]],
    );
    return new Set(rows.map((r) => r.doc_job_id));
  }

  /**
   * Shutdown phase 1 (QueueClient.drain): stop fetching and wait for the
   * in-flight handlers, up to `budgetMs`, with pg-boss ALIVE — so a handler
   * can still complete, fail, or hand its delivery back (`send`).
   *
   * The drain has to be OURS (F12): pg-boss's graceful stop waits on the work-in-
   * progress of its own `work()` workers, and we consume via `fetch()`.
   */
  async drain(budgetMs: number): Promise<number> {
    this.stopped = true;
    for (const t of this.workTimers) clearInterval(t);
    this.workTimers.length = 0;
    const deadline = Date.now() + budgetMs;
    while (this.inFlight > 0 && Date.now() < deadline) {
      await new Promise((r) => setTimeout(r, 200));
    }
    return this.inFlight;
  }

  /**
   * Shutdown phase 2: drain anything left (if drain() was not called), then
   * shut pg-boss down and end both pools. A handler still running after this
   * leaves its job `active` for pg-boss to expire (settle()).
   */
  async stop(): Promise<void> {
    if (!this.stopped) await this.drain(GRACEFUL_STOP_TIMEOUT_MS);
    if (this.inFlight > 0) {
      console.error(
        `[pg-boss] stopping with ${this.inFlight} handler(s) still in flight` +
          " — their jobs stay `active` until pg-boss expires them",
      );
    }
    await this.boss
      ?.stop({ graceful: true, timeout: 1_000 })
      .catch((e: unknown) => console.error("[pg-boss] stop() failed:", e));
    await this.pool?.end().catch(() => undefined);
    await this.bossPool?.end().catch(() => undefined);
    this.boss = null;
    this.pool = null;
    this.bossPool = null;
  }
}
