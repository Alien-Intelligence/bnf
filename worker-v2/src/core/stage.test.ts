/**
 * Unit tests for PipelineStage (core/stage.ts) — the framework's core lifecycle.
 *
 * The base owns the identical-for-every-stage flow so a concrete stage only writes
 * `process()`. This suite proves that flow end-to-end against the memory
 * collaborators (MemoryQueue + MemoryBlobStore + memory logger):
 *
 *   consume → [cache hit ⇒ skip process(), re-dispatch cached outcome]
 *           → rate.acquire() (if rate-capped)
 *           → process()
 *           → persist outcome to blob (emit|done) so a replay resumes
 *           → dispatch: emit → outputQueue | done | skip | fail(retry|terminal)
 *
 * Every test drives real delivery: wire the stage, `start()`, `send()` the input,
 * `await queue.idle()`, then assert on queue counts / collected emits / blob state /
 * log lines / process call count.
 */
import { test } from "node:test";
import assert from "node:assert/strict";

import { MemoryBlobStore } from "./blob.js";
import { createMemoryLogger } from "./logger.js";
import { MemoryQueue } from "./queue-memory.js";
import { DEFAULT_EXPIRE_IN_SECONDS, DeliveryExpiredError, PipelineStage, type StageDeps } from "./stage.js";
import { RateLimiter } from "./rate.js";
import type {
  QueueClient,
  QueueCounts,
  QueueMessage,
  RateGate,
  StageContext,
  StageOutcome,
} from "./types.js";

const IN_Q = "in";
const OUT_Q = "out";

interface Item {
  ark: string;
}

/**
 * A configurable concrete stage. `process()` returns whatever `outcomeFor`
 * produces (defaulting to a fixed outcome) and records every call so tests can
 * assert how many times the work actually ran.
 */
class TestStage extends PipelineStage<Item, Item> {
  readonly name = "test-stage";
  readonly inputQueue = IN_Q;
  readonly outputQueue?: string;
  readonly concurrency = 1; // deterministic ordering for assertions
  readonly rate?: RateGate;
  readonly queueRetryDelayMs?: number;
  override readonly expireInSeconds: number;

  /** Records the payload of every process() invocation. */
  readonly processed: Item[] = [];
  /** Records onExhausted calls (payload + reason) — the run-completion safety net. */
  readonly exhausted: Array<{ payload: Item; reason: string }> = [];

  private readonly outcomeFor: (payload: Item) => StageOutcome<Item>;
  private readonly keyFor: (payload: Item) => string | null;

  constructor(opts: {
    deps: StageDeps;
    outcome?: StageOutcome<Item> | ((payload: Item) => StageOutcome<Item>);
    outputQueue?: string;
    rate?: RateGate;
    retryAttempts?: number;
    artifactKey?: (payload: Item) => string | null;
    queueRetryDelayMs?: number;
    expireInSeconds?: number;
  }) {
    super(opts.deps);
    this.outputQueue = opts.outputQueue;
    this.rate = opts.rate;
    this.queueRetryDelayMs = opts.queueRetryDelayMs;
    this.expireInSeconds = opts.expireInSeconds ?? DEFAULT_EXPIRE_IN_SECONDS;
    if (opts.retryAttempts !== undefined) {
      this.retry = { attempts: opts.retryAttempts, baseMs: 1, maxDelayMs: 1 };
    }
    const o = opts.outcome ?? ({ kind: "done" } as StageOutcome<Item>);
    this.outcomeFor = typeof o === "function" ? o : () => o;
    this.keyFor = opts.artifactKey ?? (() => null);
  }

  // `retry` is `readonly` on the base; the constructor reassigns it before start().
  declare readonly retry: PipelineStage<Item, Item>["retry"];

  override artifactKey(payload: Item): string | null {
    return this.keyFor(payload);
  }

  override async process(payload: Item, _ctx: StageContext): Promise<StageOutcome<Item>> {
    this.processed.push(payload);
    return this.outcomeFor(payload);
  }

  protected override async onExhausted(payload: Item, reason: string): Promise<void> {
    this.exhausted.push({ payload, reason });
  }
}

/** A RateGate that just counts acquisitions. */
class CountingRate implements RateGate {
  readonly ratePerMin = 60;
  acquired = 0;
  async acquire(): Promise<void> {
    this.acquired += 1;
  }
}

/**
 * A QueueClient that records every `work()` call's options and otherwise does
 * nothing — for asserting exactly what a stage's `start()` passes downstream
 * (queueRetryDelayMs plumbing) without needing real delivery.
 */
interface SpyWorkOpts {
  concurrency: number;
  retryLimit?: number;
  retryDelayMs?: number;
  retryBackoff?: boolean;
  expireInSeconds?: number;
}

class SpyQueue implements QueueClient {
  readonly workCalls: Array<{ queue: string; opts: SpyWorkOpts }> = [];
  readonly declareCalls: Array<{ queue: string; opts: SpyWorkOpts }> = [];

  declare(queue: string, opts: SpyWorkOpts): void {
    this.declareCalls.push({ queue, opts });
  }

  async send(): Promise<void> {}
  async sendMany(): Promise<void> {}
  async work<T>(
    queue: string,
    _handler: (msg: QueueMessage<T>) => Promise<void>,
    opts: SpyWorkOpts,
  ): Promise<void> {
    this.workCalls.push({ queue, opts });
  }
  async counts(): Promise<QueueCounts> {
    return { queued: 0, running: 0, completed: 0, failed: 0 };
  }
  async countsForDocs(): Promise<QueueCounts> {
    return { queued: 0, running: 0, completed: 0, failed: 0 };
  }
  async liveDocJobIds(): Promise<ReadonlySet<string>> {
    return new Set<string>();
  }
  async drain(): Promise<number> {
    return 0;
  }
  async stop(): Promise<void> {}
}

/** Stand up the shared collaborators. */
function deps(): { deps: StageDeps; blob: MemoryBlobStore; lines: Array<Record<string, unknown>> } {
  const { logger, lines } = createMemoryLogger();
  const blob = new MemoryBlobStore();
  const queue = new MemoryQueue();
  return { deps: { queue, blob, isCancelled: async () => false, log: logger }, blob, lines };
}

/**
 * A second worker that drains the output queue into an array, so tests can assert
 * exactly what was emitted (not just a count).
 */
function collectFrom(queue: MemoryQueue, name: string): Item[] {
  const collected: Item[] = [];
  void queue.work<Item>(
    name,
    async (m: QueueMessage<Item>) => {
      collected.push(m.payload);
    },
    { concurrency: 1 },
  );
  return collected;
}

test("emit → items land on the output queue", async () => {
  const d = deps();
  const queue = d.deps.queue as MemoryQueue;
  const collected = collectFrom(queue, OUT_Q);

  const stage = new TestStage({
    deps: d.deps,
    outputQueue: OUT_Q,
    outcome: (p) => ({ kind: "emit", items: [p, { ark: `${p.ark}-b` }] }),
  });
  await stage.start();

  await queue.send(IN_Q, { ark: "ark:/1" });
  await queue.idle();

  assert.equal(stage.processed.length, 1, "process ran once");
  assert.deepEqual(
    collected,
    [{ ark: "ark:/1" }, { ark: "ark:/1-b" }],
    "both emitted items landed on the output queue in order",
  );
  const outCounts = await queue.counts(OUT_Q);
  assert.equal(outCounts.completed, 2, "two items completed on the output queue");
});

test("done → no emit, message completes", async () => {
  const d = deps();
  const queue = d.deps.queue as MemoryQueue;
  const collected = collectFrom(queue, OUT_Q);

  const stage = new TestStage({ deps: d.deps, outputQueue: OUT_Q, outcome: { kind: "done" } });
  await stage.start();

  await queue.send(IN_Q, { ark: "ark:/1" });
  await queue.idle();

  assert.equal(stage.processed.length, 1, "process ran once");
  assert.deepEqual(collected, [], "nothing emitted on done");
  const inCounts = await queue.counts(IN_Q);
  assert.equal(inCounts.completed, 1, "input message completed");
  assert.equal(inCounts.failed, 0, "no failure");
});

test("skip → no emit, no throw, completes, and is logged", async () => {
  const d = deps();
  const queue = d.deps.queue as MemoryQueue;
  const collected = collectFrom(queue, OUT_Q);

  const stage = new TestStage({
    deps: d.deps,
    outputQueue: OUT_Q,
    outcome: { kind: "skip", reason: "not-in-lane" },
  });
  await stage.start();

  await queue.send(IN_Q, { ark: "ark:/1" });
  await queue.idle();

  assert.deepEqual(collected, [], "nothing emitted on skip");
  const inCounts = await queue.counts(IN_Q);
  assert.equal(inCounts.completed, 1, "input message completed");
  assert.equal(inCounts.failed, 0, "skip is not a failure");

  const skipLog = d.lines.find((l) => l.event === "stage_skip");
  assert.ok(skipLog, "a stage_skip line was logged");
  assert.equal(skipLog?.reason, "not-in-lane", "skip reason carried into the log");
});

test("fail non-terminal → process runs retry.attempts times, message ends failed", async () => {
  const d = deps();
  const queue = d.deps.queue as MemoryQueue;

  const stage = new TestStage({
    deps: d.deps,
    retryAttempts: 3,
    outcome: { kind: "fail", reason: "transient" }, // non-terminal (terminal undefined)
  });
  await stage.start();

  await queue.send(IN_Q, { ark: "ark:/1" });
  await queue.idle();

  assert.equal(stage.processed.length, 3, "process retried up to retry.attempts (3) times");
  const inCounts = await queue.counts(IN_Q);
  assert.equal(inCounts.failed, 1, "message ends in the failed state after retries exhausted");
  assert.equal(inCounts.completed, 0, "non-terminal fail does not complete");
});

test("fail terminal → process runs once, no retry, message completes (swallowed)", async () => {
  const d = deps();
  const queue = d.deps.queue as MemoryQueue;

  const stage = new TestStage({
    deps: d.deps,
    retryAttempts: 3,
    outcome: { kind: "fail", reason: "permanent", terminal: true },
  });
  await stage.start();

  await queue.send(IN_Q, { ark: "ark:/1" });
  await queue.idle();

  assert.equal(stage.processed.length, 1, "terminal fail is not retried — process ran once");
  const inCounts = await queue.counts(IN_Q);
  assert.equal(inCounts.completed, 1, "terminal fail is swallowed → message completes");
  assert.equal(inCounts.failed, 0, "terminal fail does not surface as a queue failure");

  const failLog = d.lines.find((l) => l.event === "stage_fail" && l.terminal === true);
  assert.ok(failLog, "terminal stage_fail logged");
});

test("process that throws is coerced to a non-terminal fail (→ retried)", async () => {
  const d = deps();
  const queue = d.deps.queue as MemoryQueue;

  const stage = new TestStage({
    deps: d.deps,
    retryAttempts: 2,
    outcome: () => {
      throw new Error("boom");
    },
  });
  await stage.start();

  await queue.send(IN_Q, { ark: "ark:/1" });
  await queue.idle();

  assert.equal(stage.processed.length, 2, "thrown error coerced to non-terminal fail → retried");
  const inCounts = await queue.counts(IN_Q);
  assert.equal(inCounts.failed, 1, "exhausted retries end failed");

  const failLog = d.lines.find((l) => l.event === "stage_fail");
  assert.ok(failLog, "a stage_fail was logged for the coerced failure");
  assert.match(String(failLog?.reason), /boom/, "the thrown message is the fail reason");
});

test("onExhausted fires once on the final failed attempt (run-completion safety net)", async () => {
  const d = deps();
  const queue = d.deps.queue as MemoryQueue;

  const stage = new TestStage({
    deps: d.deps,
    retryAttempts: 3,
    outcome: { kind: "fail", reason: "transient" }, // non-terminal, every attempt
  });
  await stage.start();
  await queue.send(IN_Q, { ark: "ark:/strand" });
  await queue.idle();

  assert.equal(stage.processed.length, 3, "retried up to retry.attempts");
  assert.equal(stage.exhausted.length, 1, "onExhausted called exactly once — on the last attempt");
  assert.equal(stage.exhausted[0]?.payload.ark, "ark:/strand");
  assert.match(String(stage.exhausted[0]?.reason), /transient/);
  assert.ok(
    d.lines.find((l) => l.event === "stage_exhausted"),
    "a stage_exhausted warning is logged",
  );
});

test("onExhausted does NOT fire when an attempt eventually succeeds", async () => {
  const d = deps();
  const queue = d.deps.queue as MemoryQueue;

  let n = 0;
  const stage = new TestStage({
    deps: d.deps,
    retryAttempts: 3,
    outcome: () => (++n < 2 ? { kind: "fail", reason: "blip" } : { kind: "done" }),
  });
  await stage.start();
  await queue.send(IN_Q, { ark: "ark:/ok" });
  await queue.idle();

  assert.equal(stage.exhausted.length, 0, "a recovered item never strands");
});

test("resume / idempotency: cache hit skips process() yet re-dispatches the cached emit", async () => {
  const d = deps();
  const queue = d.deps.queue as MemoryQueue;
  const blob = d.blob;
  const collected = collectFrom(queue, OUT_Q);

  const stage = new TestStage({
    deps: d.deps,
    outputQueue: OUT_Q,
    artifactKey: () => "fixed-key",
    outcome: (p) => ({ kind: "emit", items: [p] }),
  });
  await stage.start();

  // First delivery: process runs, outcome persisted, emit appears.
  await queue.send(IN_Q, { ark: "ark:/1" });
  await queue.idle();

  assert.equal(stage.processed.length, 1, "first delivery ran process()");
  assert.equal(await blob.has("fixed-key"), true, "outcome persisted to blob");
  assert.deepEqual(collected, [{ ark: "ark:/1" }], "first delivery emitted");

  // Second delivery with the SAME artifact key: cache hit.
  await queue.send(IN_Q, { ark: "ark:/1" });
  await queue.idle();

  assert.equal(stage.processed.length, 1, "process() was NOT called again on the cache hit");
  assert.deepEqual(
    collected,
    [{ ark: "ark:/1" }, { ark: "ark:/1" }],
    "cached outcome was still re-dispatched — emit re-appeared on the output queue",
  );

  const hitLog = d.lines.find((l) => l.event === "stage_cache_hit");
  assert.ok(hitLog, "cache hit logged");
  assert.equal(hitLog?.key, "fixed-key", "logged the artifact key");
});

test("rate gate is acquired once per processed item, never on a cache hit", async () => {
  const d = deps();
  const queue = d.deps.queue as MemoryQueue;
  const rate = new CountingRate();

  // The stage emits to OUT_Q; attach a consumer so emitted messages drain.
  // (MemoryQueue.idle() scans every queue, so an un-consumed emit would hang it.)
  collectFrom(queue, OUT_Q);

  const stage = new TestStage({
    deps: d.deps,
    outputQueue: OUT_Q,
    rate,
    artifactKey: () => "rate-key",
    outcome: (p) => ({ kind: "emit", items: [p] }),
  });
  await stage.start();

  // First delivery: rate acquired, process runs.
  await queue.send(IN_Q, { ark: "ark:/1" });
  await queue.idle();
  assert.equal(rate.acquired, 1, "rate acquired once for the processed item");
  assert.equal(stage.processed.length, 1);

  // Second delivery: cache hit short-circuits before the rate gate.
  await queue.send(IN_Q, { ark: "ark:/1" });
  await queue.idle();
  assert.equal(rate.acquired, 1, "rate NOT acquired on the cache hit");
  assert.equal(stage.processed.length, 1, "process still not re-run");
});

test("queueRetryDelayMs is passed through to queue.work() as retryDelayMs (F6 pacing)", async () => {
  const { logger } = createMemoryLogger();
  const blob = new MemoryBlobStore();
  const queue = new SpyQueue();

  const stage = new TestStage({
    deps: { queue, blob, isCancelled: async () => false, log: logger },
    queueRetryDelayMs: 30_000,
  });
  await stage.start();

  assert.equal(queue.workCalls.length, 1, "start() called queue.work() exactly once");
  assert.equal(
    queue.workCalls[0]?.opts.retryDelayMs,
    30_000,
    "the stage's queueRetryDelayMs rode through to the transport's retryDelayMs",
  );
});

test("queueRetryDelayMs unset → queue.work() gets no retryDelayMs override (transport default stands)", async () => {
  const { logger } = createMemoryLogger();
  const blob = new MemoryBlobStore();
  const queue = new SpyQueue();

  const stage = new TestStage({ deps: { queue, blob, isCancelled: async () => false, log: logger } });
  await stage.start();

  assert.equal(queue.workCalls.length, 1);
  assert.equal(
    queue.workCalls[0]?.opts.retryDelayMs,
    undefined,
    "a stage that doesn't set queueRetryDelayMs passes no override at all",
  );
});

test("expireInSeconds always rides through to queue.work() — declared, never inherited (F7/F10)", async () => {
  const { logger } = createMemoryLogger();
  const blob = new MemoryBlobStore();

  // A stage that declares its own ceiling.
  const spy = new SpyQueue();
  const stage = new TestStage({ deps: { queue: spy, blob, isCancelled: async () => false, log: logger }, expireInSeconds: 120 });
  await stage.start();
  assert.equal(spy.workCalls[0]?.opts.expireInSeconds, 120, "the stage's own ceiling rode through");

  // A stage that declares nothing still passes a CHOSEN value, never undefined —
  // undefined is what let pg-boss apply its silent 15-minute default and expire the
  // delivery that wedged prod run efe5d747.
  const spy2 = new SpyQueue();
  const plain = new TestStage({ deps: { queue: spy2, blob, isCancelled: async () => false, log: logger } });
  await plain.start();
  assert.equal(
    spy2.workCalls[0]?.opts.expireInSeconds,
    DEFAULT_EXPIRE_IN_SECONDS,
    "an undeclared ceiling falls back to the framework default, not to the transport's",
  );
});

test("F11: a throw from the artifact-cache read on the final attempt still fires onExhausted", async () => {
  const { logger, lines } = createMemoryLogger();
  const queue = new MemoryQueue();
  // The cache READ fails (an S3 outage). Pre-F11 this sat outside the guarded
  // region: the message failed and the DOC was never marked → orphan.
  const blob = new MemoryBlobStore();
  blob.getJson = async () => {
    throw new Error("s3 down");
  };

  const stage = new TestStage({
    deps: { queue, blob, isCancelled: async () => false, log: logger },
    retryAttempts: 2,
    artifactKey: () => "cache-key",
  });
  await stage.start();

  await queue.send(IN_Q, { ark: "ark:/s3-outage" });
  await queue.idle();

  assert.equal(stage.processed.length, 0, "process() was never reached — the cache read threw");
  assert.equal(stage.exhausted.length, 1, "onExhausted fired once, on the final attempt");
  assert.match(String(stage.exhausted[0]?.reason), /s3 down/, "the S3 error is the reason");
  const counts = await queue.counts(IN_Q);
  assert.equal(counts.failed, 1, "the message still ends failed — semantics unchanged");
  assert.ok(lines.find((l) => l.event === "stage_exhausted"), "stage_exhausted logged");
});

test("F11: a throw from the outcome PERSIST on the final attempt fires onExhausted exactly once", async () => {
  const { logger } = createMemoryLogger();
  const queue = new MemoryQueue();
  const blob = new MemoryBlobStore();
  blob.putJson = async () => {
    throw new Error("s3 write down");
  };

  const stage = new TestStage({
    deps: { queue, blob, isCancelled: async () => false, log: logger },
    retryAttempts: 1, // one delivery == the final attempt
    artifactKey: () => "cache-key",
    outcome: { kind: "done" }, // success → the base tries to persist it
  });
  await stage.start();

  await queue.send(IN_Q, { ark: "ark:/write-fail" });
  await queue.idle();

  assert.equal(stage.processed.length, 1, "process() ran and succeeded");
  assert.equal(stage.exhausted.length, 1, "the persist failure still reached the safety net");
});

// ---------------------------------------------------------------------------
// Pass 3: the delivery ceiling is real; a stopped gate hands the delivery back
// ---------------------------------------------------------------------------

/** A stage whose process() never finishes on its own but watches ctx.signal. */
class HangingStage extends PipelineStage<Item, Item> {
  readonly name = "hanging-stage";
  readonly inputQueue = IN_Q;
  readonly concurrency = 1;
  override readonly expireInSeconds = 1;
  readonly sawAbort: unknown[] = [];
  declare readonly retry: PipelineStage<Item, Item>["retry"];

  constructor(deps: StageDeps) {
    super(deps);
    this.retry = { attempts: 1, baseMs: 1, maxDelayMs: 1 };
  }

  override process(_payload: Item, ctx: StageContext): Promise<StageOutcome<Item>> {
    return new Promise((_resolve, reject) => {
      ctx.signal.addEventListener("abort", () => {
        this.sawAbort.push(ctx.signal.reason);
        reject(ctx.signal.reason);
      });
    });
  }
}

test("a delivery past expireInSeconds is aborted: process() sees the signal and the message fails", async () => {
  const queue = new MemoryQueue();
  const { logger } = createMemoryLogger();
  const stage = new HangingStage({ queue, blob: new MemoryBlobStore(), isCancelled: async () => false, log: logger });
  await stage.start();
  await queue.send(IN_Q, { ark: "a" });
  await queue.idle();
  assert.equal(stage.sawAbort.length, 1);
  assert.ok(stage.sawAbort[0] instanceof DeliveryExpiredError);
  assert.equal((await queue.counts(IN_Q)).failed, 1);
});

/** A MemoryQueue that records (instead of delivering) every send after `armed`. */
class HandBackQueue extends MemoryQueue {
  armed = false;
  readonly handedBack: unknown[] = [];
  override async send<T>(queue: string, payload: T, opts?: { startAfterMs?: number }): Promise<void> {
    if (this.armed) {
      this.handedBack.push(payload);
      return;
    }
    return super.send(queue, payload, opts);
  }
}

test("a stopped rate gate hands the delivery back: re-queued, no attempt counted, no exhaustion", async () => {
  const queue = new HandBackQueue();
  const { logger, lines } = createMemoryLogger();
  const gate = new RateLimiter({ ratePerMin: 60 });
  gate.stop();
  const stage = new TestStage({ deps: { queue, blob: new MemoryBlobStore(), isCancelled: async () => false, log: logger }, rate: gate, retryAttempts: 1 });
  await stage.start();
  await queue.send(IN_Q, { ark: "a" });
  queue.armed = true;
  await queue.idle();
  assert.deepEqual(queue.handedBack, [{ ark: "a" }], "a fresh copy is queued");
  assert.ok(lines.some((l) => l.event === "delivery_handed_back"));
  assert.equal(stage.processed.length, 0, "no work ran ungated");
  assert.equal(stage.exhausted.length, 0, "never exhausted, never a doc failure");
  assert.equal((await queue.counts(IN_Q)).failed, 0, "the delivery is not failed (no attempt spent)");
});

test("a run cancelled while the delivery waits on the rate gate → process never runs, nothing emitted", async () => {
  const d = deps();
  const queue = d.deps.queue as MemoryQueue;
  let cancelled = false;
  const gate: RateGate = {
    ratePerMin: 60,
    async acquire(): Promise<void> {
      cancelled = true; // the cancel lands while the token is awaited
    },
  };
  const collected = collectFrom(queue, OUT_Q);
  const stage = new TestStage({
    deps: { ...d.deps, isCancelled: async () => cancelled },
    outputQueue: OUT_Q,
    rate: gate,
    outcome: (p) => ({ kind: "emit", items: [p] }),
  });
  await stage.start();
  await queue.send(IN_Q, { ark: "ark:/1", docJobId: "doc-1" });
  await queue.idle();

  assert.equal(stage.processed.length, 0, "process() not called for a cancelled run");
  assert.deepEqual(collected, []);
  assert.equal((await queue.counts(IN_Q)).failed, 0, "the message completes, it is not a failure");
});

test("a cancelled run's message is dropped before the cache read and the rate token", async () => {
  const d = deps();
  const queue = d.deps.queue as MemoryQueue;
  const rate = new CountingRate();
  const reads: string[] = [];
  const blob = d.blob;
  const original = blob.getJson.bind(blob);
  blob.getJson = (async (key: string) => {
    reads.push(key);
    return original(key);
  }) as typeof blob.getJson;
  const stage = new TestStage({
    deps: { ...d.deps, isCancelled: async () => true },
    rate,
    artifactKey: (p) => `k/${p.ark}`,
  });
  await stage.start();
  await queue.send(IN_Q, { ark: "ark:/1", docJobId: "doc-1" });
  await queue.idle();

  assert.equal(stage.processed.length, 0);
  assert.equal(rate.acquired, 0, "no rate token spent");
  assert.deepEqual(reads, [], "no S3 read");
});

test("a cancel check that throws → no process() and the delivery is retried", async () => {
  const d = deps();
  const queue = d.deps.queue as MemoryQueue;
  let asked = 0;
  const stage = new TestStage({
    deps: {
      ...d.deps,
      isCancelled: async () => {
        asked += 1;
        if (asked === 1) throw new Error("database unavailable");
        return false;
      },
    },
    retryAttempts: 3,
  });
  await stage.start();
  await queue.send(IN_Q, { ark: "ark:/1", docJobId: "doc-1" });
  await queue.idle();

  assert.ok(asked >= 2, "the check was asked again on the redelivery");
  assert.equal(stage.processed.length, 1, "processed once, on the retry, never while the check was failing");
});
