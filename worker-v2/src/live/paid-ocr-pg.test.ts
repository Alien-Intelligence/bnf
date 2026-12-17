/**
 * The paid-OCR confirmation against real Postgres (`npm run test:pg`,
 * WORKER_TEST_DATABASE_URL — RUN.md): the flag is persisted with the doc, it
 * survives the reconciliation sweep that re-seeds a lost doc (D7: the sweep used
 * to rebuild the DocRef from the row and lost what the ingress had put on it),
 * and a row that never carried it (opened before the column existed) is read as
 * not confirmed, never as confirmed.
 *
 * Without the URL the suite is reported SKIPPED, never silently passed.
 */
import { after, describe, test } from "node:test";
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { Pool } from "pg";

import { pgPoolConfig } from "../config.js";
import { MemoryBlobStore } from "../core/blob.js";
import { createMemoryLogger } from "../core/logger.js";
import { MemoryQueue } from "../core/queue-memory.js";
import { PgDocState } from "../domain/doc-state-pg.js";
import { Q } from "../domain/queues.js";
import { PgRunStore } from "../domain/run-store-pg.js";
import type { DocRef } from "../domain/types.js";
import { CompletionMonitor } from "./completion-monitor.js";
import { createRunAndSeed, parseIngestRequest } from "./ingress.js";
import { TerminalEmitter } from "./progress-callback.js";
import { Reconciler } from "./reconciler.js";

const PG_URL = process.env.WORKER_TEST_DATABASE_URL;
if (process.env.WORKER_TEST_REQUIRE_PG === "1" && !PG_URL) {
  throw new Error("npm run test:pg needs WORKER_TEST_DATABASE_URL (RUN.md)");
}
const pool = PG_URL ? new Pool(pgPoolConfig(PG_URL)) : null;

after(async () => {
  await pool?.end();
});

const A = "ark:/12148/bpt6kpaidocr1";
const B = "ark:/12148/bpt6kpaidocr2";

describe("paid OCR confirmation — postgres", { skip: pool ? undefined : "WORKER_TEST_DATABASE_URL is not set" }, () => {
  test("the flag, subtype and docType survive the sweep that re-seeds a lost doc; an unflagged row is re-seeded without one", async () => {
    assert.ok(pool);
    const docState = new PgDocState(pool);
    await docState.migrate();
    const runStore = new PgRunStore(pool);
    const queue = new MemoryQueue();
    const { logger } = createMemoryLogger();
    const projectId = `zz-paid-${randomUUID()}`;

    const parsed = parseIngestRequest({
      projectId,
      targetVersionId: "v2",
      appJobId: `job-${randomUUID()}`,
      added: [
        { ark: A, docType: "texte", subtype: "fascicules" },
        { ark: B, docType: "image", subtype: null },
      ],
      removed: [],
      callbackUrl: "http://127.0.0.1:1/cb",
      callbackSecret: "s3cr3t",
      paidOcrArks: [A],
    });
    assert.equal(parsed.ok, true);
    if (!parsed.ok) return;
    const { runId } = await createRunAndSeed({ runStore, queue }, parsed.value);

    // The row is the source of truth, not the queue payload.
    const { rows } = await pool.query(
      `SELECT ark, paid_ocr_confirmed, app_subtype, app_doc_type
         FROM sandbox_ingest_v2.document_ingest_job_v2 WHERE run_id = $1 ORDER BY ark`,
      [runId],
    );
    assert.deepEqual(rows, [
      { ark: A, paid_ocr_confirmed: true, app_subtype: "fascicules", app_doc_type: "texte" },
      { ark: B, paid_ocr_confirmed: false, app_subtype: null, app_doc_type: "image" },
    ]);

    // The queue lost both messages (the sweep's scenario): re-drive from the row.
    const fresh = new MemoryQueue();
    const completion = new CompletionMonitor(
      docState,
      runStore,
      new TerminalEmitter(docState, runStore, logger),
      logger,
    );
    const reconciler = new Reconciler(
      { runStore, docState, queue: fresh, blob: new MemoryBlobStore(), completion, log: logger },
      { maxRequeues: 3 },
    );
    const run = await runStore.get(runId);
    assert.ok(run);
    await reconciler.sweepRun(run);
    const reseeded = new Map(fresh.pending<DocRef>(Q.metadata).map((r) => [r.ark, r]));
    assert.equal(reseeded.get(A)?.paidOcrConfirmed, true, "the confirmed doc is still confirmed after the sweep");
    assert.equal(reseeded.get(A)?.subtype, "fascicules");
    assert.equal(reseeded.get(A)?.docType, "texte");
    assert.equal(reseeded.get(B)?.paidOcrConfirmed, false, "an unconfirmed doc is never promoted");
    assert.equal(reseeded.get(B)?.docType, "image");
  });

  test("a row written before the column existed reads as null (not confirmed)", async () => {
    assert.ok(pool);
    const docState = new PgDocState(pool);
    await docState.migrate();
    const docJobId = `old-${randomUUID()}`;
    await pool.query(
      `INSERT INTO sandbox_ingest_v2.document_ingest_job_v2 (doc_job_id, project_id, ark, status)
       VALUES ($1, 'zz-paid-old', $2, 'queued')`,
      [docJobId, A],
    );
    const row = await docState.get(docJobId);
    assert.equal(row?.paidOcrConfirmed, null);
    assert.equal(row?.appSubtype, null);
    assert.equal(row?.appDocType, null);
  });
});
