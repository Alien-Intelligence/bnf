/**
 * The confirmation guard of ocr-submit holds whatever is cached for the ARK: a
 * batch bought for ANOTHER project (cached handle) is not a licence to carry an
 * unconfirmed doc on to the poll → embed → register chain.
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
import type { DocMeta, DocReady, OcrBatchRef } from "../domain/types.js";
import { FakeOcrEngine } from "../testing/fakes.js";

import { OcrSubmitStage } from "./ocr-submit.js";

const ARK = "ark:/12148/bpt6kguard1";
const CACHED_BATCH = "batch-bought-by-another-project";
const META: DocMeta = {
  title: "t", creator: null, date: null, docType: "texte", subtype: null, lang: null, pageCount: 1, ocrAvailable: false,
};

async function run(opts: { confirmed: boolean | undefined; cached: boolean }) {
  const q = new MemoryQueue();
  const blob = new MemoryBlobStore();
  const ds = new MemoryDocState();
  const ocr = new FakeOcrEngine();
  const { logger } = createMemoryLogger();
  const deps: StageDeps = { queue: q, blob, isCancelled: async () => false, log: logger };
  await ds.upsertDoc({
    docJobId: "d1",
    projectId: "p2",
    ark: ARK,
    ...(opts.confirmed === undefined ? {} : { paidOcrConfirmed: opts.confirmed }),
  });
  await ds.recordPlan("d1", { lane: "mistral", pagesExpected: 1, meta: META });
  await blob.putBytes(keys.image(ARK, 1), Buffer.from("IMG"));
  if (opts.cached) await blob.putJson(keys.ocrBatch(ARK), { batchId: CACHED_BATCH, folios: [1] });
  const emitted: OcrBatchRef[] = [];
  await q.work<OcrBatchRef>(Q.ocrPoll, async (m) => void emitted.push(m.payload), { concurrency: 1 });
  const stage = new OcrSubmitStage(deps, ocr, ds);
  await stage.start();
  const doc: DocReady = { projectId: "p2", docJobId: "d1", ark: ARK, lane: "mistral", pagesExpected: 1, meta: META, folios: [1] };
  await q.send(Q.ocrSubmit, doc);
  await q.idle();
  return { ocr, row: await ds.get("d1"), emitted };
}

test("ocr-submit: an unconfirmed doc with a batch cached by another project is skipped, nothing emitted or paid", async () => {
  for (const confirmed of [undefined, false]) {
    const cached = await run({ confirmed, cached: true });
    const fresh = await run({ confirmed, cached: false });
    const label = `confirmed=${String(confirmed)}`;
    assert.deepEqual(cached.ocr.submitted, [], label);
    assert.deepEqual(cached.emitted, [], label);
    assert.equal(cached.row?.status, "skipped", label);
    assert.equal(cached.row?.skipReason, "paid_ocr_not_confirmed", label);
    // Same end state as the uncached unconfirmed path.
    assert.equal(cached.row?.status, fresh.row?.status, label);
    assert.equal(cached.row?.skipReason, fresh.row?.skipReason, label);
    assert.deepEqual(cached.emitted, fresh.emitted, label);
  }
});

test("ocr-submit: a confirmed doc with a cached batch reuses it and buys nothing again", async () => {
  const { ocr, emitted, row } = await run({ confirmed: true, cached: true });
  assert.deepEqual(ocr.submitted, []);
  assert.equal(emitted.length, 1);
  assert.equal(emitted[0]?.batchId, CACHED_BATCH);
  assert.notEqual(row?.status, "skipped");
});
