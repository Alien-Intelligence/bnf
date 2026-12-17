/**
 * Queue-depth heartbeat tests — an injected clock (node:test mock timers) drives
 * the 60 s cadence; the queue is a stub whose counts the test controls.
 */
import { test, mock, afterEach } from "node:test";
import assert from "node:assert/strict";

import { createMemoryLogger } from "../core/logger.js";
import { MemoryQueue } from "../core/queue-memory.js";
import type { QueueClient, QueueCounts } from "../core/types.js";
import { Q } from "../domain/queues.js";
import { QUEUE_DEPTH_EVENT, QUEUE_DEPTH_FAILED_EVENT, QueueDepthReporter } from "./queue-depth.js";

const INTERVAL_MS = 60_000;
const T0 = Date.parse("2026-12-17T10:00:00.000Z");

/** Let the (async) tick that a timer fired settle: setImmediate is not mocked. */
const settle = (): Promise<void> => new Promise((r) => setImmediate(r));

afterEach(() => mock.timers.reset());

function clocked(): void {
  mock.timers.enable({ apis: ["setInterval", "setTimeout", "Date"], now: T0 });
}

function stubQueue(counts: (queue: string) => Promise<QueueCounts>): QueueClient {
  return { counts } as unknown as QueueClient;
}

type Line = Record<string, unknown>;
const events = (lines: Line[], name: string): Line[] => lines.filter((l) => l.event === name);

/** The nth event of `name`; fails the test (not a TypeError) when it is missing. */
function nth(lines: Line[], name: string, n: number): Line {
  const found = events(lines, name)[n];
  assert.ok(found, `expected ${name} #${n}`);
  return found;
}

test("emits one queue_depth per 60 s tick carrying the per-queue counts and totals", async () => {
  clocked();
  const { logger, lines } = createMemoryLogger();
  const queue = stubQueue(async (q) =>
    q === Q.embed
      ? { queued: 5, running: 2, completed: 900, failed: 1 }
      : q === Q.describe
        ? { queued: 3, running: 4, completed: 7, failed: 0 }
        : { queued: 0, running: 0, completed: 0, failed: 0 },
  );
  const reporter = new QueueDepthReporter(queue, logger, INTERVAL_MS);
  reporter.start();
  await settle();
  assert.equal(events(lines, QUEUE_DEPTH_EVENT).length, 1, "first event at start");

  mock.timers.tick(INTERVAL_MS - 1);
  await settle();
  assert.equal(events(lines, QUEUE_DEPTH_EVENT).length, 1, "nothing before the interval elapses");

  mock.timers.tick(1);
  await settle();
  mock.timers.tick(INTERVAL_MS);
  await settle();
  reporter.stop();

  const depth = events(lines, QUEUE_DEPTH_EVENT);
  assert.equal(depth.length, 3, "start + one per elapsed 60 s");
  const last = nth(lines, QUEUE_DEPTH_EVENT, 2);
  assert.equal(last.level, "info");
  assert.equal(last.ts, new Date(T0 + 2 * INTERVAL_MS).toISOString());
  assert.equal(last.intervalMs, INTERVAL_MS);
  const queues = last.queues as Record<string, { queued: number; running: number; failed: number }>;
  assert.deepEqual(Object.keys(queues).sort(), Object.values(Q).sort());
  assert.deepEqual(queues[Q.embed], { queued: 5, running: 2, failed: 1 });
  assert.deepEqual(queues[Q.describe], { queued: 3, running: 4, failed: 0 });
  assert.deepEqual(last.totals, { queued: 8, running: 6, failed: 1 });
  assert.equal(events(lines, QUEUE_DEPTH_FAILED_EVENT).length, 0);
});

test("emits even when every count is zero (the heartbeat of an idle worker)", async () => {
  clocked();
  const { logger, lines } = createMemoryLogger();
  const reporter = new QueueDepthReporter(new MemoryQueue(), logger, INTERVAL_MS);
  reporter.start();
  await settle();
  reporter.stop();

  const depth = nth(lines, QUEUE_DEPTH_EVENT, 0);
  assert.deepEqual(depth.totals, { queued: 0, running: 0, failed: 0 });
  for (const d of Object.values(depth.queues as Record<string, unknown>)) {
    assert.deepEqual(d, { queued: 0, running: 0, failed: 0 });
  }
});

test("a failing count logs an error event and the next tick still emits", async () => {
  clocked();
  const { logger, lines } = createMemoryLogger();
  let broken = true;
  const queue = stubQueue(async () => {
    if (broken) throw new Error("connection terminated");
    return { queued: 1, running: 0, completed: 0, failed: 0 };
  });
  const reporter = new QueueDepthReporter(queue, logger, INTERVAL_MS);
  reporter.start();
  await settle();

  assert.equal(events(lines, QUEUE_DEPTH_FAILED_EVENT).length, 1);
  const failed = nth(lines, QUEUE_DEPTH_FAILED_EVENT, 0);
  assert.equal(failed.level, "error");
  assert.equal(failed.error, "connection terminated");
  assert.equal(events(lines, QUEUE_DEPTH_EVENT).length, 0, "no depth reported from a failed read");

  broken = false;
  mock.timers.tick(INTERVAL_MS);
  await settle();
  reporter.stop();

  assert.equal(events(lines, QUEUE_DEPTH_EVENT).length, 1, "the next tick emits");
  assert.equal(events(lines, QUEUE_DEPTH_FAILED_EVENT).length, 1);
});

test("a count that never returns is cut at the tick deadline: error event, next tick runs", async () => {
  clocked();
  const { logger, lines } = createMemoryLogger();
  let hang = true;
  const queue = stubQueue((): Promise<QueueCounts> =>
    hang ? new Promise<QueueCounts>(() => undefined) : Promise.resolve({ queued: 0, running: 0, completed: 0, failed: 0 }),
  );
  const reporter = new QueueDepthReporter(queue, logger, 120_000);
  reporter.start();
  await settle();
  mock.timers.tick(45_000);
  await settle();
  assert.equal(events(lines, QUEUE_DEPTH_FAILED_EVENT).length, 1);
  assert.match(String(nth(lines, QUEUE_DEPTH_FAILED_EVENT, 0).error), /exceeded 45000 ms/);

  hang = false;
  mock.timers.tick(75_000);
  await settle();
  reporter.stop();
  assert.equal(events(lines, QUEUE_DEPTH_EVENT).length, 1);
});

test("stop() clears the timer: no event after shutdown, and start twice throws", async () => {
  clocked();
  const { logger, lines } = createMemoryLogger();
  const reporter = new QueueDepthReporter(new MemoryQueue(), logger, INTERVAL_MS);
  reporter.start();
  assert.throws(() => reporter.start(), /already started/);
  await settle();
  reporter.stop();
  const before = lines.length;
  mock.timers.tick(5 * INTERVAL_MS);
  await settle();
  assert.equal(lines.length, before);
});
