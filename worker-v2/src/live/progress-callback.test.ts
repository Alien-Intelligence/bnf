/**
 * Terminal callback tests — the event-shape rules (done / partial / all-failed),
 * the HMAC signature the app verifier accepts, the run-store latch (one emit), and
 * the release-on-failure path. No network: fetch is injected.
 */
import { test } from "node:test";
import assert from "node:assert/strict";
import crypto from "node:crypto";

import { MemoryDocState } from "../domain/doc-state-memory.js";
import { MemoryRunStore } from "../domain/run-store-memory.js";
import { createMemoryLogger } from "../core/logger.js";
import type { IngestRun } from "../domain/run.js";
import {
  buildTerminalEvent,
  signBody,
  TerminalEmitter,
} from "./progress-callback.js";

const zeroCounts = () => ({
  queued: 0, planned: 0, fetching: 0, ready: 0, processing: 0,
  done: 0, failed: 0, skipped: 0, excluded: 0,
});

/** Re-implements the app's verifyCallback to assert v2's signature is acceptable. */
function appVerifies(body: string, signature: string, secret: string): boolean {
  const expected = "sha256=" + crypto.createHmac("sha256", secret).update(body).digest("hex");
  return crypto.timingSafeEqual(Buffer.from(signature), Buffer.from(expected));
}

test("buildTerminalEvent: all done → stage done, failed=0, no errors", () => {
  const event = buildTerminalEvent({
    totalDocs: 3,
    counts: { ...zeroCounts(), done: 3 },
    failedDocs: [],
    chunksWritten: 12,
  });
  assert.equal(event.stage, "done");
  if (event.stage !== "done") return;
  assert.equal(event.chunksWritten, 12);
  assert.equal(event.stats.failed, 0);
  assert.deepEqual(event.stats.errors, []);
});

test("buildTerminalEvent: partial → stage done with errors[] for each failed doc", () => {
  const event = buildTerminalEvent({
    totalDocs: 3,
    counts: { ...zeroCounts(), done: 2, failed: 1 },
    failedDocs: [{ ark: "ark:/12148/bad", lane: "text", error: "page-fail-ratio 3/4" }],
    chunksWritten: 8,
  });
  assert.equal(event.stage, "done"); // partial still advances the pointer
  if (event.stage !== "done") return;
  assert.equal(event.stats.failed, 1);
  assert.deepEqual(event.stats.errors, [
    { ark: "ark:/12148/bad", stage: "text", reason: "page-fail-ratio 3/4" },
  ]);
});

test("buildTerminalEvent: every doc failed → stage failed (pointer left behind)", () => {
  const event = buildTerminalEvent({
    totalDocs: 2,
    counts: { ...zeroCounts(), failed: 2 },
    failedDocs: [
      { ark: "ark:/12148/a", lane: "vision", error: "manifest 500" },
      { ark: "ark:/12148/b", lane: null, error: null },
    ],
    chunksWritten: 0,
  });
  assert.equal(event.stage, "failed");
  if (event.stage !== "failed") return;
  assert.equal(event.partialStats.failed, 2);
  assert.equal(event.partialStats.errors[1]?.stage, "unknown");
  assert.equal(event.partialStats.errors[1]?.reason, "échec");
});

test("buildTerminalEvent: only skipped (no done, no failed) → stage done (no-op success)", () => {
  const event = buildTerminalEvent({
    totalDocs: 2,
    counts: { ...zeroCounts(), skipped: 2 },
    failedDocs: [],
    chunksWritten: 0,
  });
  assert.equal(event.stage, "done");
  if (event.stage !== "done") return;
  assert.equal(event.stats.skipped, 2);
  assert.equal(event.stats.failed, 0);
});

// ── warning channel (F13) ────────────────────────────────────────────────────

test("buildTerminalEvent: a done doc with dropped pages yields a warning entry, not a failure", () => {
  const event = buildTerminalEvent({
    totalDocs: 1,
    counts: { ...zeroCounts(), done: 1 },
    failedDocs: [],
    warningDocs: [
      {
        ark: "ark:/12148/hollow",
        lane: "mistral",
        pagesDropped: 5,
        pagesExpected: 6,
        dropReason: "hallucination détectée",
      },
    ],
    chunksWritten: 1,
  });
  assert.equal(event.stage, "done");
  if (event.stage !== "done") return;
  assert.equal(event.stats.failed, 0, "warning entries never count as failures");
  assert.deepEqual(event.stats.errors, [
    {
      ark: "ark:/12148/hollow",
      stage: "mistral",
      reason: "pages partiellement illisibles: 5/6 pages OCR rejetées (hallucination détectée)",
      warning: true,
    },
  ]);
});

test("buildTerminalEvent: warning entries and failed-doc entries coexist in errors[]", () => {
  const event = buildTerminalEvent({
    totalDocs: 2,
    counts: { ...zeroCounts(), done: 1, failed: 1 },
    failedDocs: [{ ark: "ark:/12148/bad", lane: "text", error: "page-fail-ratio 3/4" }],
    warningDocs: [
      {
        ark: "ark:/12148/hollow",
        lane: "mistral",
        pagesDropped: 1,
        pagesExpected: 6,
        dropReason: "pages vides",
      },
    ],
    chunksWritten: 5,
  });
  assert.equal(event.stage, "done");
  if (event.stage !== "done") return;
  assert.equal(event.stats.failed, 1, "the warning doc is not counted among the failures");
  assert.equal(event.stats.errors.length, 2);
  assert.equal(event.stats.errors[0]?.warning, undefined, "a real failure carries no warning flag");
  assert.equal(event.stats.errors[1]?.warning, true);
});

test("buildTerminalEvent: omitting warningDocs entirely still works (back-compat)", () => {
  const event = buildTerminalEvent({
    totalDocs: 1,
    counts: { ...zeroCounts(), done: 1 },
    failedDocs: [],
    chunksWritten: 1,
  });
  assert.equal(event.stage, "done");
  if (event.stage !== "done") return;
  assert.deepEqual(event.stats.errors, []);
});

function run(overrides: Partial<IngestRun> = {}): IngestRun {
  return {
    runId: "run-1",
    appJobId: "job-1",
    projectId: "p1",
    callbackUrl: "https://app.example/api/internal/ingest/job-1/progress",
    callbackSecret: "s3cr3t",
    targetVersionId: "v2",
    totalDocs: 1,
    terminalEmitted: false,
    canceled: false,
    cancelledAt: null,
    terminalAbandoned: false,
    terminalPostFailures: 0,
    ...overrides,
  };
}

test("emit POSTs a signature the app verifier accepts, then latches", async () => {
  const docState = new MemoryDocState();
  await docState.upsertDoc({ docJobId: "d1", projectId: "p1", ark: "ark:/12148/a", runId: "run-1" });
  await docState.setStatus("d1", "done");
  const runStore = new MemoryRunStore();
  await runStore.create(run());
  const { logger } = createMemoryLogger();

  const captures: Array<{ url: string; body: string; sig: string | null }> = [];
  const fetchFn = (async (url, init) => {
    captures.push({
      url: String(url),
      body: String(init?.body),
      sig: new Headers(init?.headers).get("x-callback-signature"),
    });
    return new Response(JSON.stringify({ accepted: true }), { status: 200 });
  }) as typeof fetch;

  const emitter = new TerminalEmitter(docState, runStore, logger, { fetchFn });
  const r = (await runStore.get("run-1"))!;
  const emitted = await emitter.emit(r);

  assert.equal(emitted, true);
  assert.equal(captures.length, 1);
  const cap = captures[0]!;
  assert.equal(cap.url, r.callbackUrl);
  assert.ok(cap.sig);
  assert.equal(signBody(cap.body, "s3cr3t"), cap.sig);
  assert.equal(appVerifies(cap.body, cap.sig!, "s3cr3t"), true);

  // Latched — a second emit does not POST again.
  const again = await emitter.emit((await runStore.get("run-1"))!);
  assert.equal(again, false);
});

test("emit releases the latch and throws when the callback never succeeds", async () => {
  const docState = new MemoryDocState();
  await docState.upsertDoc({ docJobId: "d1", projectId: "p1", ark: "ark:/12148/a", runId: "run-1" });
  await docState.setStatus("d1", "done");
  const runStore = new MemoryRunStore();
  await runStore.create(run());
  const { logger } = createMemoryLogger();

  let calls = 0;
  const fetchFn = (async () => {
    calls += 1;
    return new Response("nope", { status: 500 });
  }) as typeof fetch;

  const emitter = new TerminalEmitter(docState, runStore, logger, {
    fetchFn,
    maxAttempts: 2,
    backoffMs: 1,
  });

  const r = (await runStore.get("run-1"))!;
  await assert.rejects(() => emitter.emit(r));
  assert.equal(calls, 2); // retried up to maxAttempts
  // Latch released → a later check can retry.
  const after = await runStore.get("run-1");
  assert.equal(after?.terminalEmitted, false);
  // The failure was counted (dead-callback give-up bookkeeping).
  assert.equal(after?.terminalPostFailures, 1);
  assert.equal(after?.canceled, false); // one failure alone doesn't abandon the run
});

test("crossing maxCallbackFailures cancels the run and logs terminal_callback_abandoned", async () => {
  const docState = new MemoryDocState();
  await docState.upsertDoc({ docJobId: "d1", projectId: "p1", ark: "ark:/12148/a", runId: "run-1" });
  await docState.setStatus("d1", "done");
  const runStore = new MemoryRunStore();
  await runStore.create(run());
  const { logger, lines } = createMemoryLogger();

  const fetchFn = (async () => new Response("nope", { status: 500 })) as typeof fetch;
  const emitter = new TerminalEmitter(docState, runStore, logger, {
    fetchFn,
    maxAttempts: 1,
    backoffMs: 1,
    maxCallbackFailures: 2,
  });

  // Every completion check re-claims the latch (released by the previous
  // failure) and fails the POST again — exactly what the reconciler sweep does
  // on repeated ticks against a permanently dead callback URL.
  for (let i = 0; i < 3; i++) {
    const r = (await runStore.get("run-1"))!;
    await assert.rejects(() => emitter.emit(r));
  }

  const finalRun = await runStore.get("run-1");
  assert.equal(finalRun?.terminalPostFailures, 3);
  assert.equal(finalRun?.canceled, true, "abandoned past the cap");
  assert.equal(finalRun?.terminalAbandoned, true, "recorded as the give-up, not a user cancel");

  const abandoned = lines.find((l) => l.event === "terminal_callback_abandoned");
  assert.ok(abandoned, "logs terminal_callback_abandoned");
  assert.equal(abandoned?.level, "error");
  assert.equal(abandoned?.runId, "run-1");
  assert.equal(abandoned?.appJobId, "job-1");
  assert.equal(abandoned?.attempts, 3);

  // A canceled run is never re-claimed again — the give-up actually sticks.
  const after = (await runStore.get("run-1"))!;
  assert.equal(await runStore.markTerminalEmitted(after.runId), false);
});

test("an abandoned run, once redelivered, is re-POSTed by the normal emit path", async () => {
  const docState = new MemoryDocState();
  await docState.upsertDoc({ docJobId: "d1", projectId: "p1", ark: "ark:/12148/a", runId: "run-1" });
  await docState.setStatus("d1", "done");
  const runStore = new MemoryRunStore();
  await runStore.create(run());
  const { logger } = createMemoryLogger();
  let appUp = false;
  const posted: string[] = [];
  const fetchFn = (async (_url: string, init: RequestInit) => {
    if (!appUp) return new Response("nope", { status: 500 });
    posted.push(String(init.body));
    return new Response("{}", { status: 200 });
  }) as typeof fetch;
  const emitter = new TerminalEmitter(docState, runStore, logger, {
    fetchFn, maxAttempts: 1, backoffMs: 1, maxCallbackFailures: 1,
  });

  for (let i = 0; i < 2; i++) {
    const r = (await runStore.get("run-1"))!;
    await assert.rejects(() => emitter.emit(r));
  }
  assert.equal((await runStore.get("run-1"))?.terminalAbandoned, true);
  assert.equal(await emitter.emit((await runStore.get("run-1"))!), false, "abandoned: no POST");

  appUp = true;
  assert.equal(await runStore.redeliverAbandoned("run-1"), true);
  assert.equal(await emitter.emit((await runStore.get("run-1"))!), true);
  assert.equal(posted.length, 1);
  assert.equal(JSON.parse(posted[0]!).stage, "done");
});

test("emit pulls listDoneWithDrops into the POSTed event's warning channel", async () => {
  const docState = new MemoryDocState();
  await docState.upsertDoc({ docJobId: "d1", projectId: "p1", ark: "ark:/12148/a", runId: "run-1" });
  await docState.recordPlan("d1", {
    lane: "mistral",
    pagesExpected: 6,
    meta: {
      title: null, creator: null, date: null, docType: null,
      subtype: null, lang: null, pageCount: null, ocrAvailable: false,
    },
  });
  await docState.setStatus("d1", "done");
  await docState.recordPageDrops("d1", { dropped: 5, expected: 6, reason: "hallucination détectée" });

  const runStore = new MemoryRunStore();
  await runStore.create(run());
  const { logger } = createMemoryLogger();

  let posted: string | undefined;
  const fetchFn = (async (_url, init) => {
    posted = String(init?.body);
    return new Response(JSON.stringify({ accepted: true }), { status: 200 });
  }) as typeof fetch;

  const emitter = new TerminalEmitter(docState, runStore, logger, { fetchFn });
  const r = (await runStore.get("run-1"))!;
  await emitter.emit(r);

  assert.ok(posted);
  const body = JSON.parse(posted!) as { stats: { errors: Array<{ warning?: true }> } };
  assert.equal(body.stats.errors.length, 1);
  assert.equal(body.stats.errors[0]?.warning, true);
});

test("a callback that never answers is abandoned after the attempt timeout, not awaited for ever", async () => {
  const docState = new MemoryDocState();
  const runStore = new MemoryRunStore();
  await runStore.create(RUN_INPUT_FOR_TIMEOUT);
  const { logger } = createMemoryLogger();
  const emitter = new TerminalEmitter(docState, runStore, logger, {
    maxAttempts: 1,
    attemptTimeoutMs: 50,
    // A hung app: answers only if the caller gave up (the abort signal).
    fetchFn: ((_url: unknown, init?: RequestInit) =>
      new Promise((_resolve, reject) => {
        init?.signal?.addEventListener("abort", () => reject(init.signal?.reason));
      })) as typeof fetch,
  });
  let settled = false;
  const emitted = emitter.emit(run({ runId: RUN_INPUT_FOR_TIMEOUT.runId })).then(
    () => (settled = true),
    () => (settled = true),
  );
  await Promise.race([emitted, new Promise((r) => setTimeout(r, 2_000))]);
  assert.equal(settled, true, "emit returned within the timeout");
  assert.equal((await runStore.get(RUN_INPUT_FOR_TIMEOUT.runId))?.terminalEmitted, false, "latch released for the next sweep");
});

const RUN_INPUT_FOR_TIMEOUT = {
  runId: "run-timeout",
  appJobId: "job-timeout",
  projectId: "p1",
  callbackUrl: "http://127.0.0.1:1/cb",
  callbackSecret: "s3cr3t",
  targetVersionId: "v2",
  totalDocs: 0,
};
