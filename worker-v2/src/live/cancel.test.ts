/**
 * Worker cancel, against real Postgres + a real pg-boss (`npm run test:pg`,
 * WORKER_TEST_DATABASE_URL — RUN.md). What a memory queue cannot prove: a
 * cancelled run's already-queued messages are drained by the stage gate and
 * never reach a paid call, and the cancel survives the schema re-apply that
 * runs at every worker boot.
 *
 * Without the URL the suite is reported SKIPPED, never silently passed.
 */
import { after, before, describe, test } from "node:test";
import assert from "node:assert/strict";
import type { AddressInfo } from "node:net";
import { randomUUID } from "node:crypto";
import type { Server } from "node:http";
import { Pool } from "pg";

import { buildPipeline } from "../build.js";
import { pgPoolConfig } from "../config.js";
import { MemoryBlobStore } from "../core/blob.js";
import { createMemoryLogger } from "../core/logger.js";
import { PgBossQueue } from "../core/queue-pgboss.js";
import { PgDocState } from "../domain/doc-state-pg.js";
import { keys } from "../domain/keys.js";
import { MemoryOcrBackfillStore } from "../domain/ocr-backfill-memory.js";
import { Q } from "../domain/queues.js";
import { PgRunStore } from "../domain/run-store-pg.js";
import { TERMINAL_DELIVERY, terminalDeliveryOf, type IngestRunInput } from "../domain/run.js";
import type { DocMeta, DocReady } from "../domain/types.js";
import { startServer } from "../server.js";
import { createRunAndSeed, parseIngestRequest } from "./ingress.js";
import {
  FakeBnfClient,
  FakeClusterSink,
  FakeEmbedder,
  FakeOcrEngine,
} from "../testing/fakes.js";
import type { Describer } from "../ports.js";
import { CompletionMonitor } from "./completion-monitor.js";
import { TerminalEmitter } from "./progress-callback.js";

const PG_URL = process.env.WORKER_TEST_DATABASE_URL;
if (process.env.WORKER_TEST_REQUIRE_PG === "1" && !PG_URL) {
  throw new Error("npm run test:pg needs WORKER_TEST_DATABASE_URL (RUN.md)");
}
const pool = PG_URL ? new Pool(pgPoolConfig(PG_URL)) : null;

const META: DocMeta = {
  title: "t",
  creator: null,
  date: null,
  docType: "estampe",
  subtype: null,
  lang: null,
  pageCount: 2,
  ocrAvailable: false,
};

/** A describer that records every call: each one is a paid vision call. */
class RecordingDescriber implements Describer {
  readonly calls: Array<{ ark: string; ordre: number }> = [];
  async describe(input: { ark: string; ordre: number }): Promise<string> {
    this.calls.push({ ark: input.ark, ordre: input.ordre });
    return `description ${input.ordre}`;
  }
}

const runInput = (): IngestRunInput => ({
  runId: `run-${randomUUID()}`,
  appJobId: `job-${randomUUID()}`,
  projectId: `zz-cancel-${randomUUID()}`,
  callbackUrl: "http://127.0.0.1:1/cb",
  callbackSecret: "s3cr3t",
  targetVersionId: "v2",
  totalDocs: 1,
});

async function until(what: string, check: () => Promise<boolean>, ms = 30_000): Promise<void> {
  const deadline = Date.now() + ms;
  while (!(await check())) {
    if (Date.now() > deadline) throw new Error(`timed out waiting for ${what}`);
    await new Promise((r) => setTimeout(r, 50));
  }
}

interface Worker {
  queue: PgBossQueue;
  docState: PgDocState;
  runStore: PgRunStore;
  blob: MemoryBlobStore;
  describer: RecordingDescriber;
  base: string;
  start: () => Promise<void>;
  stop: () => Promise<void>;
}

const ALL_QUEUES = Object.values(Q);

async function bootWorker(db: Pool, url: string): Promise<Worker> {
  const queue = new PgBossQueue(pgPoolConfig(url));
  await queue.start();
  const docState = new PgDocState(db);
  try {
    await docState.migrate();
  } catch (e) {
    // A failed boot must not leave pg-boss's pool and timers holding the process open.
    await queue.stop();
    throw e;
  }
  const runStore = new PgRunStore(db);
  const blob = new MemoryBlobStore();
  const describer = new RecordingDescriber();
  const { logger } = createMemoryLogger();
  const emitter = new TerminalEmitter(docState, runStore, logger, {
    fetchFn: (async () => new Response("{}", { status: 200 })) as typeof fetch,
  });
  const completion = new CompletionMonitor(docState, runStore, emitter, logger);
  const ocrBackfill = {
    store: new MemoryOcrBackfillStore(),
    enabled: false,
    concurrency: 1,
    policy: {
      retryFailedAfterMs: 60_000,
      maxAttempts: 5,
      startedStaleAfterMs: 90 * 60 * 1_000,
      unstartedStaleAfterMs: 14 * 24 * 60 * 60 * 1_000,
      unsentStaleAfterMs: 10 * 60 * 1_000,
    },
  };
  const pipeline = buildPipeline({
    queue,
    blob,
    log: logger,
    bnf: new FakeBnfClient(),
    docState,
    describer,
    ocr: new FakeOcrEngine(),
    embedder: new FakeEmbedder(),
    cluster: new FakeClusterSink(),
    ocrBackfill,
    onOutcome: (e) => completion.noteOutcome({ kind: e.kind, payload: e.payload }),
    config: { altoFetchConcurrency: 1, imageFetchConcurrency: 1, mistralEnabled: false, maxPages: 200 },
  });
  const server: Server = await startServer(
    {
      runStore,
      docState,
      queue,
      completion,
      log: logger,
      fetchRatePerMin: 300,
      manifestRatePerMin: 42,
      blob,
      ocrBackfill,
      ocrSyncDeadlineMs: 10_000,
      ocrSyncBodyReadMs: 10_000,
    },
    0,
  );
  const { port } = server.address() as AddressInfo;
  let started = false;
  return {
    queue,
    docState,
    runStore,
    blob,
    describer,
    base: `http://127.0.0.1:${port}`,
    start: async () => {
      if (started) return;
      started = true;
      await pipeline.start();
    },
    stop: async () => {
      await new Promise<void>((r) => server.close(() => r()));
      if (started) await pipeline.stop();
      else await queue.stop();
    },
  };
}

/** A run with one doc routed to the vision lane (`ready`) and its two folio images in the blob store. */
async function openReadyDoc(w: Worker): Promise<{ run: IngestRunInput; docJobId: string; ready: DocReady }> {
  const run = runInput();
  const docJobId = randomUUID();
  const ark = `ark:/12148/zz${randomUUID().slice(0, 8)}`;
  await w.runStore.create(run);
  await w.docState.upsertDoc({ docJobId, projectId: run.projectId, ark, runId: run.runId });
  await w.docState.recordPlan(docJobId, { lane: "vision", pagesExpected: 2, meta: META });
  assert.equal(await w.docState.claimRoute(docJobId, "ready"), true);
  for (const ordre of [1, 2]) await w.blob.putBytes(keys.image(ark, ordre), Buffer.from([ordre]));
  const ready: DocReady = {
    projectId: run.projectId,
    docJobId,
    ark,
    runId: run.runId,
    lane: "vision",
    pagesExpected: 2,
    meta: META,
    folios: [1, 2],
  };
  return { run, docJobId, ready };
}

const post = (base: string, path: string): Promise<Response> => fetch(`${base}${path}`, { method: "POST" });

async function jobSettled(db: Pool, queueName: string, docJobId: string): Promise<boolean> {
  const { rows } = await db.query<{ state: string }>(
    `SELECT state FROM pgboss.job WHERE name = $1 AND data->>'docJobId' = $2`,
    [queueName, docJobId],
  );
  return rows.length > 0 && rows.every((r) => r.state === "completed" || r.state === "failed");
}

describe("worker cancel — postgres", { skip: pool ? undefined : "WORKER_TEST_DATABASE_URL is not set — the Postgres worker is not exercised" }, () => {
  const db = pool as Pool;
  let w: Worker;

  before(async () => {
    w = await bootWorker(db, PG_URL as string);
    // Only this suite's jobs may be in the shared queues.
    await db.query("DELETE FROM pgboss.job WHERE name = ANY($1)", [ALL_QUEUES]);
  });

  after(async () => {
    await db.query("DELETE FROM pgboss.job WHERE name = ANY($1)", [ALL_QUEUES]);
    await w.stop();
  });

  test("a cancelled run's queued doc never reaches a vision call, and stays skipped", async () => {
    const { run, docJobId, ready } = await openReadyDoc(w);

    const res = await post(w.base, `/ingest/${run.runId}/cancel`);
    assert.equal(res.status, 200);

    await w.start();
    await w.queue.send(Q.describe, ready);
    await until("the describe job to settle", () => jobSettled(db, Q.describe, docJobId));

    assert.deepEqual(w.describer.calls, [], "no describe call was paid for a cancelled run");
    const doc = await w.docState.get(docJobId);
    assert.equal(doc?.status, "skipped");
    assert.equal(doc?.skipReason, "cancelled");
  });

  test("a failed status write cannot bring a cancelled doc back; done still wins", async () => {
    const { run, docJobId } = await openReadyDoc(w);
    assert.equal((await post(w.base, `/ingest/${run.runId}/cancel`)).status, 200);

    await w.docState.setStatus(docJobId, "failed", { error: "late handler" });
    assert.equal((await w.docState.get(docJobId))?.status, "skipped");

    await w.docState.setStatus(docJobId, "done");
    assert.equal((await w.docState.get(docJobId))?.status, "done", "the entry exists: done wins");
  });

  test("cancel answers the state: cancelled, again cancelled (idempotent), finished once the result went out", async () => {
    const first = await openReadyDoc(w);
    const a = await post(w.base, `/ingest/${first.run.runId}/cancel`);
    assert.equal(a.status, 200);
    assert.deepEqual(await a.json(), { runId: first.run.runId, state: "cancelled" });
    const again = await post(w.base, `/ingest/${first.run.runId}/cancel`);
    assert.deepEqual(await again.json(), { runId: first.run.runId, state: "cancelled" });

    // The app job id addresses the run too.
    const viaApp = await post(w.base, `/ingest/${first.run.appJobId}/cancel`);
    assert.deepEqual(await viaApp.json(), { runId: first.run.runId, state: "cancelled" });

    const second = await openReadyDoc(w);
    assert.equal(await w.runStore.markTerminalEmitted(second.run.runId), true);
    const fin = await post(w.base, `/ingest/${second.run.runId}/cancel`);
    assert.equal(fin.status, 200);
    assert.deepEqual(await fin.json(), {
      runId: second.run.runId,
      state: "finished",
      terminalDelivery: TERMINAL_DELIVERY.EMITTED,
    });
    const run = await w.runStore.get(second.run.runId);
    assert.equal(run?.canceled, false, "a finished run is left untouched");
    assert.equal((await w.docState.get(second.docJobId))?.status, "ready");

    const missing = await post(w.base, "/ingest/nope/cancel");
    assert.equal(missing.status, 404);
    assert.deepEqual(await missing.json(), { state: "unknown", error: "run not found" });
  });

  test("failed callback POSTs after a user cancel do not make a re-applied schema call the run abandoned", async () => {
    const { run } = await openReadyDoc(w);
    assert.equal((await post(w.base, `/ingest/${run.runId}/cancel`)).status, 200);
    for (let n = 0; n < 3; n++) await w.runStore.incrementTerminalPostFailures(run.runId);

    await w.docState.migrate();
    await w.docState.migrate();

    const after = await w.runStore.get(run.runId);
    assert.equal(after?.terminalAbandoned, false);
    assert.equal(terminalDeliveryOf(after as NonNullable<typeof after>), TERMINAL_DELIVERY.PENDING);
  });

  const ingestBody = (appJobId: string, arks: string[]) => ({
    projectId: `zz-ingest-${randomUUID()}`,
    targetVersionId: "v2",
    appJobId,
    added: arks.map((ark) => ({ ark, docType: "texte", subtype: null })),
    removed: [],
    callbackUrl: "http://127.0.0.1:1/cb",
    callbackSecret: "s3cr3t",
  });
  const postIngest = (body: unknown): Promise<Response> =>
    fetch(`${w.base}/ingest`, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(body) });

  test("concurrent ingests of one app job open ONE run, with its docs", async () => {
    await w.start();
    const appJobId = `job-${randomUUID()}`;
    const parsed = parseIngestRequest(ingestBody(appJobId, ["ark:/12148/zz1", "ark:/12148/zz2"]));
    assert.ok(parsed.ok);
    // All at once: every caller looks for the job's run before any has created it.
    const opened = await Promise.all(
      Array.from({ length: 24 }, () =>
        createRunAndSeed({ runStore: w.runStore, queue: w.queue }, parsed.value),
      ),
    );
    assert.equal(new Set(opened.map((o) => o.runId)).size, 1, "every caller gets the same run");
    const runs = await db.query(`SELECT run_id FROM sandbox_ingest_v2.ingest_run WHERE app_job_id = $1`, [appJobId]);
    assert.equal(runs.rowCount, 1, "one run row");
    const docs = await db.query(`SELECT 1 FROM sandbox_ingest_v2.document_ingest_job_v2 WHERE run_id = $1`, [runs.rows[0].run_id]);
    assert.equal(docs.rowCount, 2, "its two doc rows, none duplicated");
  });

  test("a failed doc insert leaves no run row behind: the retry opens a complete run", async () => {
    await w.start();
    const appJobId = `job-${randomUUID()}`;
    const poison = `ark:/12148/poison${randomUUID().slice(0, 8)}`;
    const fn = `zz_poison_${randomUUID().slice(0, 8)}`;
    await db.query(
      `CREATE FUNCTION ${fn}() RETURNS trigger LANGUAGE plpgsql AS $$ BEGIN
         IF NEW.ark = '${poison}' THEN RAISE EXCEPTION 'poisoned'; END IF; RETURN NEW; END $$`,
    );
    await db.query(
      `CREATE TRIGGER ${fn} BEFORE INSERT ON sandbox_ingest_v2.document_ingest_job_v2 FOR EACH ROW EXECUTE FUNCTION ${fn}()`,
    );
    try {
      const body = ingestBody(appJobId, ["ark:/12148/zz3", poison]);
      assert.equal((await postIngest(body)).status, 500);
      const left = await db.query(`SELECT 1 FROM sandbox_ingest_v2.ingest_run WHERE app_job_id = $1`, [appJobId]);
      assert.equal(left.rowCount, 0, "no run row without its docs");
    } finally {
      await db.query(`DROP TRIGGER ${fn} ON sandbox_ingest_v2.document_ingest_job_v2`);
      await db.query(`DROP FUNCTION ${fn}()`);
    }
    const retry = await postIngest(ingestBody(appJobId, ["ark:/12148/zz3", poison]));
    assert.equal(retry.status, 200);
    const { clusterJobId } = (await retry.json()) as { clusterJobId: string };
    const docs = await db.query(`SELECT 1 FROM sandbox_ingest_v2.document_ingest_job_v2 WHERE run_id = $1`, [clusterJobId]);
    assert.equal(docs.rowCount, 2);
  });
});

after(async () => {
  await pool?.end();
});
