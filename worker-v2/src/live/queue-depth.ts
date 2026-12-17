/**
 * Queue-depth heartbeat — one structured `queue_depth` event every
 * QUEUE_DEPTH_INTERVAL_MS (default 60 s), built from the queue read-model
 * (`QueueClient.counts`, the same global counts the status CLI and the
 * progress card's "folios ahead" read).
 *
 * It is also THE worker heartbeat: an alert fires when the event is ABSENT, so
 *
 *  - it is emitted on every tick, all-zero counts included (an idle worker is
 *    alive, not silent);
 *  - a tick whose counts cannot be computed logs `queue_depth_failed` (error)
 *    and the next tick runs regardless — the timer never stops and no error
 *    is swallowed;
 *  - the timer is cleared by stop() (shutdown), so no interval dangles.
 *
 * Bounded (CLAUDE_ERROR_PATTERNS §14): each query runs on a pool with a
 * statement_timeout and a connection timeout (config.ts pgPoolConfig), and the
 * whole tick additionally has a wall-clock deadline below, so a hung read can
 * not park the heartbeat. A tick never overlaps the previous one.
 *
 * Per-lane depth: the lane queues (assemble = text, describe = vision,
 * ocr.submit = mistral; LANE_QUEUE) are among the queues reported, so lane
 * depth is read straight off `queues`. `completed` is deliberately left out:
 * it is an unbounded historical tally, not a depth.
 */
import type { Logger, QueueClient } from "../core/types.js";
import { Q } from "../domain/queues.js";

/** The event name — the alert's match key. */
export const QUEUE_DEPTH_EVENT = "queue_depth";
/** The error event a failed tick logs. */
export const QUEUE_DEPTH_FAILED_EVENT = "queue_depth_failed";

/**
 * Wall-clock ceiling of ONE tick's counts. Under the default 60 s cadence and
 * above the 30 s statement_timeout + 10 s connect timeout of the pool, so the
 * pool's own bounds fire first and this only catches what they cannot.
 */
export const QUEUE_DEPTH_TICK_DEADLINE_MS = 45_000;

/** Every bucket reported — the sweep's list, so a new queue is covered automatically. */
const REPORTED_QUEUES: readonly string[] = Object.values(Q);

export interface QueueDepth {
  queued: number;
  running: number;
  failed: number;
}

const errMsg = (e: unknown): string => (e instanceof Error ? e.message : String(e));

export class QueueDepthReporter {
  private timer: NodeJS.Timeout | null = null;
  /** True while a tick runs — a tick that lands on it is skipped (and said so). */
  private inFlight = false;
  private readonly log: Logger;

  constructor(
    private readonly queue: QueueClient,
    log: Logger,
    private readonly intervalMs: number,
    /** Injected so tests pin the event timestamp; production passes Date.now. */
    private readonly now: () => number = Date.now,
  ) {
    this.log = log;
  }

  /** First event now (a booted worker is visible at once), then every interval. */
  start(): void {
    if (this.timer) throw new Error("queue depth reporter already started");
    this.timer = setInterval(() => void this.tick(), this.intervalMs);
    void this.tick();
  }

  stop(): void {
    if (this.timer) clearInterval(this.timer);
    this.timer = null;
  }

  /** One guarded tick. Never throws: a failure is logged and the next tick runs. */
  async tick(): Promise<void> {
    if (this.inFlight) {
      this.log.warn("queue_depth_tick_skipped", { reason: "tick_in_flight" });
      return;
    }
    this.inFlight = true;
    try {
      const queues = await this.readDepths();
      const totals = sumDepths(Object.values(queues));
      this.log.info(QUEUE_DEPTH_EVENT, {
        ts: new Date(this.now()).toISOString(),
        intervalMs: this.intervalMs,
        queues,
        totals,
      });
    } catch (e) {
      this.log.error(QUEUE_DEPTH_FAILED_EVENT, {
        ts: new Date(this.now()).toISOString(),
        error: errMsg(e),
      });
    } finally {
      this.inFlight = false;
    }
  }

  private async readDepths(): Promise<Record<string, QueueDepth>> {
    const work = Promise.all(
      REPORTED_QUEUES.map(async (name) => {
        const c = await this.queue.counts(name);
        return [name, { queued: c.queued, running: c.running, failed: c.failed }] as const;
      }),
    );
    let deadline: NodeJS.Timeout | undefined;
    let expiredFlag = false;
    const expired = new Promise<never>((_, reject) => {
      deadline = setTimeout(() => {
        expiredFlag = true;
        reject(new Error(`queue counts exceeded ${QUEUE_DEPTH_TICK_DEADLINE_MS} ms`));
      }, QUEUE_DEPTH_TICK_DEADLINE_MS);
    });
    try {
      return Object.fromEntries(await Promise.race([work, expired]));
    } finally {
      clearTimeout(deadline);
      if (expiredFlag) {
        // The tick already reported the timeout; a later failure of the
        // abandoned read is logged, never an unhandled rejection.
        work.catch((e: unknown) => this.log.error("queue_depth_late_failure", { error: errMsg(e) }));
      }
    }
  }
}

function sumDepths(all: readonly QueueDepth[]): QueueDepth {
  return all.reduce(
    (t, d) => ({ queued: t.queued + d.queued, running: t.running + d.running, failed: t.failed + d.failed }),
    { queued: 0, running: 0, failed: 0 },
  );
}
