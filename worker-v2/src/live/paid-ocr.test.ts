/**
 * Paid OCR needs the app's confirmation, per document (WP08.3). The app sends
 * `paidOcrArks`: the ARKs the librarian confirmed the spend for. The worker
 * pays Mistral for a doc only when its row says so; every other path (absent
 * list, an old row, a re-seed) pays for nothing.
 *
 * Memory-backed here; the Postgres half (the flag surviving the sweep, the
 * schema re-apply) is paid-ocr-pg.test.ts.
 */
import { test } from "node:test";
import assert from "node:assert/strict";

import { MemoryBlobStore } from "../core/blob.js";
import { createMemoryLogger } from "../core/logger.js";
import { MemoryQueue } from "../core/queue-memory.js";
import type { StageDeps } from "../core/stage.js";
import { MemoryDocState } from "../domain/doc-state-memory.js";
import { keys } from "../domain/keys.js";
import { Q } from "../domain/queues.js";
import { MemoryRunStore } from "../domain/run-store-memory.js";
import type { DocMeta, DocReady, DocRef, OcrBatchRef } from "../domain/types.js";
import { FakeOcrEngine } from "../testing/fakes.js";
import { OcrSubmitStage } from "../stages/ocr-submit.js";
import { createRunAndSeed, parseIngestRequest } from "./ingress.js";
import { buildTerminalEvent } from "./progress-callback.js";

const A = "ark:/12148/bpt6k1";
const B = "ark:/12148/bpt6k2";

function request(extra: Record<string, unknown> = {}): Record<string, unknown> {
  return {
    projectId: "p1",
    targetVersionId: "v2",
    appJobId: "job-1",
    added: [
      { ark: A, docType: "texte", subtype: "fascicules" },
      { ark: B, docType: "image", subtype: null },
    ],
    removed: [],
    callbackUrl: "https://app.example/cb",
    callbackSecret: "s3cr3t",
    ...extra,
  };
}

test("parseIngestRequest: no paidOcrArks → an empty list, flagged absent", () => {
  const r = parseIngestRequest(request());
  assert.equal(r.ok, true);
  if (!r.ok) return;
  assert.deepEqual(r.value.paidOcrArks, []);
  assert.equal(r.value.paidOcrListAbsent, true);
});

test("parseIngestRequest: paidOcrArks is kept, and an empty list is a real answer, not absence", () => {
  const some = parseIngestRequest(request({ paidOcrArks: [B] }));
  assert.equal(some.ok, true);
  if (some.ok) {
    assert.deepEqual(some.value.paidOcrArks, [B]);
    assert.equal(some.value.paidOcrListAbsent, false);
  }
  const none = parseIngestRequest(request({ paidOcrArks: [] }));
  assert.equal(none.ok, true);
  if (none.ok) {
    assert.deepEqual(none.value.paidOcrArks, []);
    assert.equal(none.value.paidOcrListAbsent, false);
  }
});

test("parseIngestRequest: a malformed paidOcrArks, or an ARK that is not in added, is a 400", () => {
  assert.deepEqual(parseIngestRequest(request({ paidOcrArks: "x" })), {
    ok: false,
    error: "paidOcrArks must be an array of ARKs",
  });
  assert.deepEqual(parseIngestRequest(request({ paidOcrArks: [A, 3] })), {
    ok: false,
    error: "paidOcrArks[1] must be a non-blank string",
  });
  assert.deepEqual(parseIngestRequest(request({ paidOcrArks: ["ark:/12148/other"] })), {
    ok: false,
    error: "paidOcrArks[0] is not in added",
  });
});

test("createRunAndSeed: the confirmation, subtype and docType land on the doc rows and the queued refs", async () => {
  const queue = new MemoryQueue();
  const seen: DocRef[] = [];
  await queue.work<DocRef>(Q.metadata, async (m) => void seen.push(m.payload), { concurrency: 1 });
  const docState = new MemoryDocState();
  const parsed = parseIngestRequest(request({ paidOcrArks: [B] }));
  assert.equal(parsed.ok, true);
  if (!parsed.ok) return;
  await createRunAndSeed({ runStore: new MemoryRunStore(docState), queue }, parsed.value);
  await queue.idle();

  const byArk = new Map(seen.map((r) => [r.ark, r]));
  assert.equal(byArk.get(A)?.paidOcrConfirmed, false);
  assert.equal(byArk.get(B)?.paidOcrConfirmed, true);
  const rowA = await docState.get(byArk.get(A)!.docJobId);
  const rowB = await docState.get(byArk.get(B)!.docJobId);
  assert.equal(rowA?.paidOcrConfirmed, false);
  assert.equal(rowB?.paidOcrConfirmed, true);
  assert.equal(rowA?.appSubtype, "fascicules");
  assert.equal(rowA?.appDocType, "texte");
  assert.equal(rowB?.appSubtype, null);
});

const META: DocMeta = {
  title: "t", creator: null, date: null, docType: "texte", subtype: null, lang: null, pageCount: 1, ocrAvailable: false,
};

async function submitStage(confirmed: boolean | undefined): Promise<{ ocr: FakeOcrEngine; ds: MemoryDocState; emitted: OcrBatchRef[] }> {
  const q = new MemoryQueue();
  const blob = new MemoryBlobStore();
  const ds = new MemoryDocState();
  const ocr = new FakeOcrEngine();
  const { logger } = createMemoryLogger();
  const stageDeps: StageDeps = { queue: q, blob, isCancelled: async () => false, log: logger };
  await ds.upsertDoc({ docJobId: "d1", projectId: "p1", ark: A, ...(confirmed === undefined ? {} : { paidOcrConfirmed: confirmed }) });
  await ds.recordPlan("d1", { lane: "mistral", pagesExpected: 1, meta: META });
  await blob.putBytes(keys.image(A, 1), Buffer.from("IMG"));
  const emitted: OcrBatchRef[] = [];
  await q.work<OcrBatchRef>(Q.ocrPoll, async (m) => void emitted.push(m.payload), { concurrency: 1 });
  const stage = new OcrSubmitStage(stageDeps, ocr, ds);
  await stage.start();
  const doc: DocReady = { projectId: "p1", docJobId: "d1", ark: A, lane: "mistral", pagesExpected: 1, meta: META, folios: [1] };
  await q.send(Q.ocrSubmit, doc);
  await q.idle();
  return { ocr, ds, emitted };
}

test("ocr-submit: a row opened before the confirmation existed (null) or not confirmed is refused, nothing is paid", async () => {
  for (const confirmed of [undefined, false]) {
    const { ocr, ds, emitted } = await submitStage(confirmed);
    assert.deepEqual(ocr.submitted, [], `confirmed=${String(confirmed)}`);
    assert.deepEqual(emitted, []);
    const row = await ds.get("d1");
    assert.equal(row?.status, "skipped");
    assert.equal(row?.skipReason, "paid_ocr_not_confirmed");
  }
});

test("ocr-submit: a confirmed row is submitted", async () => {
  const { ocr, emitted } = await submitStage(true);
  assert.deepEqual(ocr.submitted, [`batch-${A}`]);
  assert.equal(emitted.length, 1);
});

test("the terminal event for a 20 000-doc run stays well under the app's 4 MiB body limit", () => {
  const registered = Array.from({ length: 10_000 }, (_, i) => ({ ark: `ark:/12148/bpt6k${String(i).padStart(10, "0")}`, pages: 250 }));
  const notIndexed = Array.from({ length: 10_000 }, (_, i) => ({
    ark: `ark:/12148/btv1b${String(i).padStart(10, "0")}`,
    reason: "no_ocr_and_not_single_image",
  }));
  const event = buildTerminalEvent({
    totalDocs: 20_000,
    counts: { queued: 0, planned: 0, fetching: 0, ready: 0, processing: 0, done: 10_000, failed: 0, skipped: 10_000, excluded: 0 },
    failedDocs: [],
    documents: { registered, notIndexed },
    chunksWritten: 2_500_000,
  });
  assert.equal(event.stage, "done");
  const bytes = Buffer.byteLength(JSON.stringify(event));
  assert.ok(bytes < 4 * 1024 * 1024, `event is ${bytes} bytes`);
  if (event.stage === "done") assert.equal(event.stats.documents.registered.length, 10_000);
});
