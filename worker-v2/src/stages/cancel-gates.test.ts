/**
 * Cancel gates of the back-half stages: a run cancelled while a delivery is in
 * flight makes no paid or irreversible call. The stage base already drops a
 * delivery whose run is cancelled when it starts (core/stage.test.ts); these
 * cases flip the cancel AFTER that first check, so they prove the check each
 * handler makes immediately before its own call (ctx.isCancelled).
 */
import { test } from "node:test";
import assert from "node:assert/strict";

import { MemoryQueue } from "../core/queue-memory.js";
import { MemoryBlobStore } from "../core/blob.js";
import { createMemoryLogger } from "../core/logger.js";
import type { StageDeps } from "../core/stage.js";
import { MemoryDocState } from "../domain/doc-state-memory.js";
import { keys } from "../domain/keys.js";
import { Q } from "../domain/queues.js";
import type { DocMeta, DocReady, EmbeddedDoc, OcrBatchRef, PreparedDoc } from "../domain/types.js";
import type { Embedder } from "../ports.js";
import { FakeClusterSink, FakeOcrEngine } from "../testing/fakes.js";

import { DescribeStage } from "./describe.js";
import { EmbedStage } from "./embed.js";
import { OcrPollStage } from "./ocr-poll.js";
import { OcrSubmitStage } from "./ocr-submit.js";
import { RegisterStage } from "./register.js";

const ARK = "ark:/12148/cb12345678x";
const PROJECT_ID = "proj-1";
const DOC_JOB_ID = "doc-1";
const META: DocMeta = {
  title: "t",
  creator: null,
  date: null,
  docType: "estampe",
  subtype: null,
  lang: null,
  pageCount: 3,
  ocrAvailable: false,
};

/** Drain `queue` into an array, so the queue settles whatever the stage emits. */
async function collect<T>(q: MemoryQueue, queue: string): Promise<T[]> {
  const out: T[] = [];
  await q.work<T>(queue, async (m) => void out.push(m.payload), { concurrency: 1 });
  return out;
}

/** An isCancelled that answers false `calls` times, then true for ever. */
function cancelAfter(calls: number): { check: () => Promise<boolean>; asked: () => number } {
  let n = 0;
  return {
    check: async () => ++n > calls,
    asked: () => n,
  };
}

function deps(q: MemoryQueue, blob: MemoryBlobStore, isCancelled: () => Promise<boolean>): StageDeps {
  const { logger } = createMemoryLogger();
  return { queue: q, blob, isCancelled, log: logger };
}

async function readyRow(ds: MemoryDocState, lane: "vision" | "mistral" | "text"): Promise<void> {
  await ds.upsertDoc({ docJobId: DOC_JOB_ID, projectId: PROJECT_ID, ark: ARK, paidOcrConfirmed: lane === "mistral" });
  await ds.recordPlan(DOC_JOB_ID, { lane, pagesExpected: 3, meta: META });
  assert.equal(await ds.claimRoute(DOC_JOB_ID, "ready"), true);
}

const docReady = (lane: "vision" | "mistral"): DocReady => ({
  projectId: PROJECT_ID,
  docJobId: DOC_JOB_ID,
  ark: ARK,
  lane,
  pagesExpected: 3,
  meta: META,
  folios: [1, 2, 3],
});

async function withImages(blob: MemoryBlobStore): Promise<void> {
  for (const ordre of [1, 2, 3]) await blob.putBytes(keys.image(ARK, ordre), Buffer.from(`IMG ${ordre}`));
}

test("describe: cancelled after folio 1 of 3 → no further call, no pages artifact, no quality artifact", async () => {
  const q = new MemoryQueue();
  const blob = new MemoryBlobStore();
  const ds = new MemoryDocState();
  await readyRow(ds, "vision");
  await withImages(blob);
  // deliver start (1) and folio 1 (before the read (2), before the call (3))
  // pass; folio 2 is refused.
  const cancel = cancelAfter(3);
  const calls: number[] = [];
  const emitted = await collect<PreparedDoc>(q, Q.embed);
  const stage = new DescribeStage(
    deps(q, blob, cancel.check),
    { async describe(i) { calls.push(i.ordre); return `d${i.ordre}`; } },
    ds,
    undefined,
    { callConcurrency: 1 },
  );
  await stage.start();
  await q.send(Q.describe, docReady("vision"));
  await q.idle();

  assert.deepEqual(calls, [1], "only the folio already paid for");
  assert.equal(await blob.getJson(keys.pages(ARK)), null, "no partial pages for the shared resume key");
  assert.equal(await blob.getJson(keys.ocrQuality(ARK)), null, "no quality artifact");
  assert.deepEqual(emitted, [], "nothing emitted");
});

test("describe: cancelled while the folio image is being read → no paid call, no pages, run ends cancelled", async () => {
  const q = new MemoryQueue();
  const ds = new MemoryDocState();
  await readyRow(ds, "vision");
  let cancelled = false;
  let releaseRead!: () => void;
  const readHeld = new Promise<void>((resolve) => (releaseRead = resolve));
  let readStarted!: () => void;
  const readPending = new Promise<void>((resolve) => (readStarted = resolve));
  // The folio image read is held open: the cancel lands while it is pending.
  class HeldImageRead extends MemoryBlobStore {
    override async getBytes(key: string): Promise<Buffer | null> {
      if (key !== keys.image(ARK, 1)) return super.getBytes(key);
      readStarted();
      await readHeld;
      return super.getBytes(key);
    }
  }
  const blob = new HeldImageRead();
  await blob.putBytes(keys.image(ARK, 1), Buffer.from("IMG 1"));
  const calls: number[] = [];
  const emitted = await collect<PreparedDoc>(q, Q.embed);
  const stage = new DescribeStage(
    deps(q, blob, async () => cancelled),
    { async describe(i) { calls.push(i.ordre); return `d${i.ordre}`; } },
    ds,
    undefined,
    { callConcurrency: 1 },
  );
  await stage.start();
  await q.send(Q.describe, { ...docReady("vision"), folios: [1] });
  await readPending;
  cancelled = true;
  releaseRead();
  await q.idle();

  assert.deepEqual(calls, [], "the paid describer is never called");
  assert.equal(await blob.getJson(keys.pages(ARK)), null, "no pages for the shared resume key");
  assert.equal(await blob.getJson(keys.ocrQuality(ARK)), null, "no quality artifact");
  assert.deepEqual(emitted, [], "nothing emitted");
  assert.equal((await ds.get(DOC_JOB_ID))?.status, "ready", "no failure recorded: the run ends as cancelled, not failed");
});

test("ocr-submit: cancelled after the images are loaded → not submitted, no batch handle", async () => {
  const q = new MemoryQueue();
  const blob = new MemoryBlobStore();
  const ds = new MemoryDocState();
  const ocr = new FakeOcrEngine();
  await readyRow(ds, "mistral");
  await withImages(blob);
  const emitted = await collect<OcrBatchRef>(q, Q.ocrPoll);
  const stage = new OcrSubmitStage(deps(q, blob, cancelAfter(1).check), ocr, ds);
  await stage.start();
  await q.send(Q.ocrSubmit, docReady("mistral"));
  await q.idle();

  assert.deepEqual(ocr.submitted, []);
  assert.equal(await blob.getJson(keys.ocrBatch(ARK)), null);
  assert.deepEqual(emitted, []);
});

test("ocr-submit: cancelled while the confirmation is read → not submitted", async () => {
  const q = new MemoryQueue();
  const blob = new MemoryBlobStore();
  let cancelled = false;
  // The cancel lands during the stage's own read of the doc row.
  class CancelDuringRead extends MemoryDocState {
    override async get(docJobId: string) {
      const row = await super.get(docJobId);
      cancelled = true;
      return row;
    }
  }
  const ds = new CancelDuringRead();
  const ocr = new FakeOcrEngine();
  await readyRow(ds, "mistral");
  await withImages(blob);
  cancelled = false;
  await collect<OcrBatchRef>(q, Q.ocrPoll);
  const stage = new OcrSubmitStage(deps(q, blob, async () => cancelled), ocr, ds);
  await stage.start();
  await q.send(Q.ocrSubmit, docReady("mistral"));
  await q.idle();

  assert.equal(cancelled, true, "the row was read");
  assert.deepEqual(ocr.submitted, []);
});

test("ocr-poll: a cancelled run's poll is dropped: no poll, no re-enqueue", async () => {
  const q = new MemoryQueue();
  const blob = new MemoryBlobStore();
  const ds = new MemoryDocState();
  await readyRow(ds, "mistral");
  let polls = 0;
  const ocr = new FakeOcrEngine({ pendingPolls: 5 });
  const counting = { submitBatch: ocr.submitBatch.bind(ocr), pollBatch: async (id: string) => { polls++; return ocr.pollBatch(id); } };
  const stage = new OcrPollStage(deps(q, blob, async () => true), counting, ds, { pollDelayMs: 1 });
  await stage.start();
  const ref: OcrBatchRef = {
    projectId: PROJECT_ID, docJobId: DOC_JOB_ID, ark: ARK, lane: "mistral", meta: META,
    batchId: "b1", folios: [1, 2, 3], pollAttempt: 0,
  };
  await q.send(Q.ocrPoll, ref);
  await q.idle();

  assert.equal(polls, 0);
  assert.equal((await q.counts(Q.ocrPoll)).queued, 0, "no re-enqueue");
});

test("embed: cancelled before the GPU call → no embed call, no vectors", async () => {
  const q = new MemoryQueue();
  const blob = new MemoryBlobStore();
  const ds = new MemoryDocState();
  await readyRow(ds, "text");
  let embeds = 0;
  const embedder: Embedder = { dim: 4, async embed(t) { embeds++; return t.map(() => [0, 0, 0, 0]); } };
  const emitted = await collect<EmbeddedDoc>(q, Q.register);
  const stage = new EmbedStage(deps(q, blob, cancelAfter(1).check), embedder, ds, undefined);
  await stage.start();
  const doc: PreparedDoc = {
    projectId: PROJECT_ID, docJobId: DOC_JOB_ID, ark: ARK, lane: "text", meta: META,
    pages: [{ ordre: 1, text: "one" }],
  };
  await q.send(Q.embed, doc);
  await q.idle();

  assert.equal(embeds, 0);
  assert.equal(await blob.getJson(keys.embeddings(ARK)), null);
  assert.deepEqual(emitted, []);
});

test("register: cancelled before the upsert → no cluster write, no receipt", async () => {
  const q = new MemoryQueue();
  const blob = new MemoryBlobStore();
  const ds = new MemoryDocState();
  const cluster = new FakeClusterSink();
  await readyRow(ds, "text");
  await blob.putJson(keys.pages(ARK), [{ ordre: 1, text: "one" }]);
  await blob.putJson(keys.embeddings(ARK), { dim: 4, vectors: [[0, 0, 0, 0]] });
  const stage = new RegisterStage(deps(q, blob, cancelAfter(1).check), cluster, ds);
  await stage.start();
  const doc: EmbeddedDoc = {
    projectId: PROJECT_ID, docJobId: DOC_JOB_ID, ark: ARK, meta: META,
    embeddingsKey: keys.embeddings(ARK), pageCount: 1,
  };
  await q.send(Q.register, doc);
  await q.idle();

  assert.deepEqual(cluster.upserts, []);
  assert.equal(await blob.getJson(keys.registered(PROJECT_ID, ARK)), null);
});
