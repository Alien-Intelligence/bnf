/**
 * Postgres DocStateStore — the production fan-in/lifecycle store (twin of
 * MemoryDocState, same contract, so stages and tests are impl-agnostic). Reads its
 * connection from a shared pg Pool; `migrate()` applies schema.sql idempotently.
 *
 * Idempotency + concurrency safety, the two properties the Monitor relies on:
 *  - recordFolio is an INSERT … ON CONFLICT DO NOTHING (first write wins) so a
 *    redelivered FolioResult never double-counts; the tally is re-derived each call.
 *  - claimRoute is a single conditional UPDATE (… WHERE status IN pre-routed …
 *    RETURNING) so exactly one caller wins the route even under concurrent
 *    folio-result deliveries — no read-modify-write race.
 */
import { createHash } from "node:crypto";
import { readFile } from "node:fs/promises";
import { setTimeout as delay } from "node:timers/promises";
import { fileURLToPath } from "node:url";
import { dirname, join } from "node:path";
import type { Pool } from "pg";

import type { DocMeta } from "./types.js";
import type { Lane } from "./queues.js";
import { inTransaction } from "./pg-tx.js";
import type {
  DocRow,
  DocScope,
  DocSeed,
  DocStateStore,
  DocStatus,
  DroppedPagesDoc,
  RunDocuments,
  FailedDoc,
  FolioRecord,
  FolioTally,
} from "./doc-state.js";
import { NON_TERMINAL_STATUSES, UNSPECIFIED_REASON } from "./doc-state.js";

const SCHEMA = "sandbox_ingest_v2";
const JOBS = `${SCHEMA}.document_ingest_job_v2`;
const FOLIOS = `${SCHEMA}.document_folio_v2`;
const RUNS = `${SCHEMA}.ingest_run`;
/** The skip reason of a doc stopped by a user cancel (DocStateStore.cancelDocs). */
const CANCELLED_REASON = "cancelled";
const PRE_ROUTED = ["queued", "planned", "fetching"];

/** The columns of a doc row, plus the derived folio tallies (the DocRow shape). */
interface JobRow {
  doc_job_id: string;
  run_id: string | null;
  project_id: string;
  ark: string;
  lane: Lane | null;
  status: DocStatus;
  pages_expected: number | null;
  meta: DocMeta | null;
  error: string | null;
  skip_reason: string | null;
  requeues: number;
  pages_dropped: number;
  drop_reason: string | null;
  paid_ocr_confirmed: boolean | null;
  app_subtype: string | null;
  app_doc_type: string | null;
  pages_done: string;
  pages_failed: string;
}

function toDocRow(r: JobRow): DocRow {
  return {
    docJobId: r.doc_job_id,
    runId: r.run_id,
    projectId: r.project_id,
    ark: r.ark,
    lane: r.lane,
    status: r.status,
    pagesExpected: r.pages_expected,
    pagesDone: Number(r.pages_done),
    pagesFailed: Number(r.pages_failed),
    meta: r.meta,
    error: r.error,
    skipReason: r.skip_reason,
    requeues: Number(r.requeues),
    pagesDropped: Number(r.pages_dropped),
    dropReason: r.drop_reason,
    paidOcrConfirmed: r.paid_ocr_confirmed,
    appSubtype: r.app_subtype,
    appDocType: r.app_doc_type,
  };
}

/** The advisory-lock key serializing schema.sql across workers (see migrate). */
const SCHEMA_LOCK_KEY = "sandbox_ingest_v2.schema";

/**
 * One row: the sha256 of the schema.sql text last applied completely. A boot whose
 * schema.sql hashes the same applies nothing and so takes no table lock (see migrate).
 */
const SCHEMA_APPLIED = "sandbox_ingest_v2.schema_applied";

/**
 * Backfill for runs given up before `terminal_abandoned` existed: only the
 * callback give-up raises terminal_post_failures before setting canceled, a user
 * cancel does not touch the counter. Run on every boot, not with schema.sql: a
 * worker of an older release can still give a run up after the schema is applied
 * (a rolling deploy), and schema.sql now applies only when it changed. Row locks
 * only; a row redelivered (canceled cleared) or newly given up (flag set) never
 * matches again.
 */
const BACKFILL_ABANDONED = `UPDATE sandbox_ingest_v2.ingest_run
   SET terminal_abandoned = true
 WHERE canceled AND NOT terminal_emitted AND terminal_post_failures > 0 AND NOT terminal_abandoned
   AND cancelled_at IS NULL`;

/** Postgres SQLSTATE of a transaction chosen as a deadlock victim. */
const PG_DEADLOCK_DETECTED = "40P01";
/** Postgres SQLSTATE of a lock wait cut off by `lock_timeout`. */
const PG_LOCK_NOT_AVAILABLE = "55P03";

const hasCode = (e: unknown, code: string): boolean => (e as { code?: unknown } | null)?.code === code;

/**
 * How applying a changed schema.sql gives way to the writers of a serving pod. Each
 * attempt waits for its locks at most `lockTimeoutMs`, which must stay below the
 * server's `deadlock_timeout` (1 s by default): the schema then gives up before
 * any writer's deadlock check runs, so it is never the cause of a writer's 40P01.
 * An attempt that gave up is retried after `retryBaseMs`, doubling up to
 * `retryMaxMs`, until `ceilingMs` have passed since migrate() began.
 */
export interface SchemaApplyTimings {
  lockTimeoutMs: number;
  retryBaseMs: number;
  retryMaxMs: number;
  ceilingMs: number;
}

export const DEFAULT_SCHEMA_APPLY_TIMINGS: SchemaApplyTimings = {
  lockTimeoutMs: 500,
  retryBaseMs: 100,
  retryMaxMs: 2_000,
  ceilingMs: 120_000,
};

/** Anything that runs a query: the pool, or one client of a transaction. */
export interface Queryable {
  query(text: string, params?: unknown[]): Promise<unknown>;
}

/**
 * Insert doc rows in chunks of 1000: one multi-row INSERT per chunk (F19:
 * seeding hundreds of docs one at a time can straddle the app's client timeout
 * on `POST /ingest`). ON CONFLICT DO NOTHING: a re-seed is a no-op. Shared by
 * `upsertDocs` and the ingress transaction (PgRunStore.open).
 */
export async function insertDocRows(db: Queryable, refs: DocSeed[]): Promise<void> {
  const CHUNK = 1000;
  for (let i = 0; i < refs.length; i += CHUNK) {
    const batch = refs.slice(i, i + CHUNK);
    const values: string[] = [];
    const params: unknown[] = [];
    batch.forEach((ref, idx) => {
      const base = idx * 7;
      values.push(
        `($${base + 1}, $${base + 2}, $${base + 3}, $${base + 4}, 'queued', $${base + 5}, $${base + 6}, $${base + 7})`,
      );
      params.push(
        ref.docJobId,
        ref.runId ?? null,
        ref.projectId,
        ref.ark,
        ref.paidOcrConfirmed ?? null,
        ref.subtype ?? null,
        ref.docType ?? null,
      );
    });
    await db.query(
      `INSERT INTO ${JOBS} (doc_job_id, run_id, project_id, ark, status, paid_ocr_confirmed, app_subtype, app_doc_type)
       VALUES ${values.join(", ")}
       ON CONFLICT (doc_job_id) DO NOTHING`,
      params,
    );
  }
}

export interface PgDocStateOptions {
  schemaSql?: string;
  schemaTimings?: SchemaApplyTimings;
}

export class PgDocState implements DocStateStore {
  private readonly schemaSql: string | undefined;
  private readonly schemaTimings: SchemaApplyTimings;

  /** `options.schemaSql`: the text to apply instead of schema.sql's; `schemaTimings` (tests). */
  constructor(
    private readonly pool: Pool,
    options: PgDocStateOptions = {},
  ) {
    this.schemaSql = options.schemaSql;
    this.schemaTimings = options.schemaTimings ?? DEFAULT_SCHEMA_APPLY_TIMINGS;
  }

  /**
   * Apply schema.sql (idempotent). Call once at startup. Serialized across
   * workers: two pods booting together (a rolling deploy) each ran the whole
   * script, whose ALTERs take table locks in an order the other session's
   * statements cross, and Postgres killed one with a deadlock. The transaction
   * lock (pgbouncer-safe: it is released at COMMIT, not held by a session)
   * makes the second boot wait for the first, then look at its result.
   *
   * A boot whose schema.sql is the one already applied (same sha256, recorded in
   * `schema_applied` in the transaction that applied it) applies nothing: the
   * script's `CREATE INDEX IF NOT EXISTS` takes SHARE and its ALTERs then
   * ACCESS EXCLUSIVE on tables a serving pod is writing, even when they change
   * nothing. The hash is read and written only under the advisory lock. A
   * database from before this table has no row: it applies once and records it.
   *
   * A schema that does apply gives way to the writers instead of racing them. One
   * transaction first takes `lock_timeout` below the server's `deadlock_timeout`,
   * then ACCESS EXCLUSIVE on every table the schema already has, and only then runs
   * schema.sql. Its statements would otherwise take SHARE (`CREATE INDEX IF NOT
   * EXISTS`) and then ask for ACCESS EXCLUSIVE (`ALTER … ADD COLUMN IF NOT
   * EXISTS`) on the same table: that upgrade, queued behind a writer that has read
   * the table and is about to write it, is a deadlock, and Postgres chose the
   * writer (POST /ingest answered 500) as often as the schema. Waiting for the
   * locks one table at a time under `lock_timeout`, the schema either has them all
   * or rolls back (55P03) and is retried with backoff, bounded by `ceilingMs`; a
   * writer queued behind it is let through meanwhile.
   *
   * A 40P01 is still retried the same way: it cannot come from this ordering on a
   * stock server, but `deadlock_timeout` is a server setting, and one below
   * `lockTimeoutMs` lets the schema's own check fire first. The script is
   * idempotent, so applying it again is correct. Any other error throws.
   */
  async migrate(): Promise<void> {
    const sql = this.schemaSql ?? (await readFile(join(dirname(fileURLToPath(import.meta.url)), "schema.sql"), "utf8"));
    const sha256 = createHash("sha256").update(sql).digest("hex");
    const { lockTimeoutMs, retryBaseMs, retryMaxMs, ceilingMs } = this.schemaTimings;
    const deadline = Date.now() + ceilingMs;
    for (let attempt = 0; ; attempt++) {
      try {
        await this.applySchemaOnce(sql, sha256, lockTimeoutMs);
        await this.pool.query(BACKFILL_ABANDONED);
        return;
      } catch (e) {
        if (!hasCode(e, PG_LOCK_NOT_AVAILABLE) && !hasCode(e, PG_DEADLOCK_DETECTED)) throw e;
        const pause = Math.min(retryMaxMs, retryBaseMs * 2 ** attempt);
        if (Date.now() + pause >= deadline) {
          throw new Error(
            `PgDocState.migrate: could not lock the sandbox_ingest_v2 schema to apply schema.sql within ${ceilingMs} ms ` +
              `(${attempt + 1} attempts: another session kept its locks)`,
            { cause: e },
          );
        }
        console.warn(`[schema] attempt ${attempt + 1} gave way to another session (${String((e as { code?: unknown }).code)}); retrying in ${pause} ms`);
        await delay(pause);
      }
    }
  }

  private async applySchemaOnce(sql: string, sha256: string, lockTimeoutMs: number): Promise<void> {
    await inTransaction(this.pool, async (client) => {
      // Bounds every lock wait of the transaction, the advisory lock's included.
      await client.query("SELECT set_config('lock_timeout', $1, true)", [`${lockTimeoutMs}ms`]);
      await client.query("SELECT pg_advisory_xact_lock(hashtextextended($1, 0))", [SCHEMA_LOCK_KEY]);
      // Neither statement locks an existing table: both only look up a name.
      await client.query("CREATE SCHEMA IF NOT EXISTS sandbox_ingest_v2");
      await client.query(
        `CREATE TABLE IF NOT EXISTS ${SCHEMA_APPLIED} (
           only_row      boolean PRIMARY KEY DEFAULT true CHECK (only_row),
           schema_sha256 text NOT NULL,
           applied_at    timestamptz NOT NULL DEFAULT now()
         )`,
      );
      const { rows } = await client.query<{ schema_sha256: string }>(`SELECT schema_sha256 FROM ${SCHEMA_APPLIED}`);
      if (rows[0]?.schema_sha256 === sha256) return;
      // A new database has no table yet: nothing to lock, and no writer to wait for.
      const existing = await client.query<{ name: string }>(
        `SELECT format('%I.%I', n.nspname, c.relname) AS name
           FROM pg_class c JOIN pg_namespace n ON n.oid = c.relnamespace
          WHERE n.nspname = 'sandbox_ingest_v2' AND c.relkind IN ('r', 'p') AND c.relname <> 'schema_applied'
          ORDER BY c.relname`,
      );
      if (existing.rows.length > 0) {
        await client.query(`LOCK TABLE ${existing.rows.map((r) => r.name).join(", ")} IN ACCESS EXCLUSIVE MODE`);
      }
      await client.query(sql);
      await client.query(
        `INSERT INTO ${SCHEMA_APPLIED} (only_row, schema_sha256) VALUES (true, $1)
         ON CONFLICT (only_row) DO UPDATE SET schema_sha256 = EXCLUDED.schema_sha256, applied_at = now()`,
        [sha256],
      );
    });
  }

  async upsertDoc(d: DocSeed): Promise<void> {
    await insertDocRows(this.pool, [d]);
  }

  /**
   * Batch-seed doc rows (insertDocRows): one multi-row insert per 1000 instead of
   * N sequential awaits (F19). Same ON CONFLICT DO NOTHING idempotency as upsertDoc.
   */
  async upsertDocs(refs: DocSeed[]): Promise<void> {
    await insertDocRows(this.pool, refs);
  }

  async recordPlan(
    docJobId: string,
    plan: { lane: Lane; pagesExpected: number; meta: DocMeta },
  ): Promise<void> {
    await this.pool.query(
      `UPDATE ${JOBS}
         SET lane = $2, pages_expected = $3, meta = $4, status = 'planned', updated_at = now()
       WHERE doc_job_id = $1 AND skip_reason IS DISTINCT FROM '${CANCELLED_REASON}'`,
      [docJobId, plan.lane, plan.pagesExpected, JSON.stringify(plan.meta)],
    );
  }

  async recordFolio(docJobId: string, ordre: number, ok: boolean): Promise<FolioTally> {
    await this.pool.query(
      `INSERT INTO ${FOLIOS} (doc_job_id, ordre, ok)
       VALUES ($1, $2, $3)
       ON CONFLICT (doc_job_id, ordre) DO NOTHING`,
      [docJobId, ordre, ok],
    );
    const { rows } = await this.pool.query<{
      done: string;
      failed: string;
      expected: number | null;
    }>(
      `SELECT
         count(*) FILTER (WHERE f.ok)       AS done,
         count(*) FILTER (WHERE NOT f.ok)   AS failed,
         j.pages_expected                    AS expected
       FROM ${JOBS} j
       LEFT JOIN ${FOLIOS} f ON f.doc_job_id = j.doc_job_id
       WHERE j.doc_job_id = $1
       GROUP BY j.pages_expected`,
      [docJobId],
    );
    const r = rows[0];
    const done = r ? Number(r.done) : 0;
    const failed = r ? Number(r.failed) : 0;
    const expected = r?.expected ?? 0;
    return { expected, done, failed, complete: expected > 0 && done + failed >= expected };
  }

  async setStatus(
    docJobId: string,
    status: DocStatus,
    extra?: { error?: string; skipReason?: string },
  ): Promise<void> {
    await this.pool.query(
      `UPDATE ${JOBS}
         SET status = $2,
             error = COALESCE($3, error),
             skip_reason = CASE WHEN $2 = 'done' THEN NULL ELSE COALESCE($4, skip_reason) END,
             updated_at = now()
       WHERE doc_job_id = $1
         AND (skip_reason IS DISTINCT FROM '${CANCELLED_REASON}' OR $2 = 'done')`,
      [docJobId, status, extra?.error ?? null, extra?.skipReason ?? null],
    );
  }

  async cancelDocs(runId: string): Promise<void> {
    await this.pool.query(
      `UPDATE ${JOBS}
         SET status = 'skipped', skip_reason = '${CANCELLED_REASON}', updated_at = now()
       WHERE run_id = $1 AND status = ANY($2)`,
      [runId, NON_TERMINAL_STATUSES as DocStatus[]],
    );
  }

  async isCancelled(docJobId: string): Promise<boolean> {
    const { rows } = await this.pool.query(
      `SELECT 1
         FROM ${JOBS} j JOIN ${RUNS} r ON r.run_id = j.run_id
        WHERE j.doc_job_id = $1 AND r.cancelled_at IS NOT NULL`,
      [docJobId],
    );
    return rows.length > 0;
  }

  async claimRoute(
    docJobId: string,
    status: "ready" | "failed",
    extra?: { error?: string; skipReason?: string },
  ): Promise<boolean> {
    const { rowCount } = await this.pool.query(
      `UPDATE ${JOBS}
         SET status = $2,
             error = COALESCE($3, error),
             skip_reason = COALESCE($4, skip_reason),
             updated_at = now()
       WHERE doc_job_id = $1 AND status = ANY($5)`,
      [docJobId, status, extra?.error ?? null, extra?.skipReason ?? null, PRE_ROUTED],
    );
    return (rowCount ?? 0) > 0;
  }

  async get(docJobId: string): Promise<DocRow | null> {
    const { rows } = await this.pool.query<JobRow>(
      `SELECT j.*,
              count(f.*) FILTER (WHERE f.ok)     AS pages_done,
              count(f.*) FILTER (WHERE NOT f.ok) AS pages_failed
       FROM ${JOBS} j
       LEFT JOIN ${FOLIOS} f ON f.doc_job_id = j.doc_job_id
       WHERE j.doc_job_id = $1
       GROUP BY j.doc_job_id`,
      [docJobId],
    );
    const r = rows[0];
    return r ? toDocRow(r) : null;
  }

  async listNonTerminalDocs(runId: string): Promise<DocRow[]> {
    // (run_id, status) is indexed (document_ingest_job_v2_run_status_idx), so this
    // stays cheap even when the run's terminal docs vastly outnumber the live ones.
    const { rows } = await this.pool.query<JobRow>(
      `SELECT j.*,
              count(f.*) FILTER (WHERE f.ok)     AS pages_done,
              count(f.*) FILTER (WHERE NOT f.ok) AS pages_failed
       FROM ${JOBS} j
       LEFT JOIN ${FOLIOS} f ON f.doc_job_id = j.doc_job_id
       WHERE j.run_id = $1 AND j.status = ANY($2)
       GROUP BY j.doc_job_id
       ORDER BY j.ark ASC`,
      [runId, NON_TERMINAL_STATUSES as DocStatus[]],
    );
    return rows.map(toDocRow);
  }

  async incrementRequeues(docJobId: string): Promise<number> {
    const { rows } = await this.pool.query<{ requeues: number }>(
      `UPDATE ${JOBS}
         SET requeues = requeues + 1, updated_at = now()
       WHERE doc_job_id = $1
       RETURNING requeues`,
      [docJobId],
    );
    const r = rows[0];
    if (!r) throw new Error(`doc-state: unknown docJobId ${docJobId}`);
    return Number(r.requeues);
  }

  async listOkFolios(docJobId: string): Promise<number[]> {
    const { rows } = await this.pool.query<{ ordre: number }>(
      `SELECT ordre FROM ${FOLIOS} WHERE doc_job_id = $1 AND ok ORDER BY ordre ASC`,
      [docJobId],
    );
    return rows.map((r) => r.ordre);
  }

  async listFolios(docJobId: string): Promise<FolioRecord[]> {
    const { rows } = await this.pool.query<{ ordre: number; ok: boolean }>(
      `SELECT ordre, ok FROM ${FOLIOS} WHERE doc_job_id = $1 ORDER BY ordre ASC`,
      [docJobId],
    );
    return rows.map((r) => ({ ordre: r.ordre, ok: r.ok }));
  }

  async statusCounts(scope?: DocScope): Promise<Record<DocStatus, number>> {
    const out: Record<DocStatus, number> = {
      queued: 0,
      planned: 0,
      fetching: 0,
      ready: 0,
      processing: 0,
      done: 0,
      failed: 0,
      skipped: 0,
      excluded: 0,
    };
    // At most one scope dimension applies (run is the narrower; the ingress sets it).
    let where = "";
    const params: string[] = [];
    if (scope?.runId !== undefined) {
      params.push(scope.runId);
      where = `WHERE run_id = $1`;
    } else if (scope?.projectId !== undefined) {
      params.push(scope.projectId);
      where = `WHERE project_id = $1`;
    }
    const { rows } = await this.pool.query<{ status: DocStatus; n: string }>(
      `SELECT status, count(*) AS n FROM ${JOBS} ${where} GROUP BY status`,
      params,
    );
    for (const r of rows) {
      if (r.status in out) out[r.status] = Number(r.n);
    }
    return out;
  }

  async listFailedDocs(runId: string): Promise<FailedDoc[]> {
    const { rows } = await this.pool.query<{
      ark: string;
      lane: Lane | null;
      error: string | null;
    }>(
      `SELECT ark, lane, error FROM ${JOBS}
       WHERE run_id = $1 AND status = 'failed'
       ORDER BY ark ASC`,
      [runId],
    );
    return rows.map((r) => ({ ark: r.ark, lane: r.lane, error: r.error }));
  }

  async recordPageDrops(
    docJobId: string,
    drop: { dropped: number; expected: number; reason: string },
  ): Promise<void> {
    const dropped = Math.min(drop.dropped, drop.expected);
    await this.pool.query(
      `UPDATE ${JOBS}
         SET pages_dropped = $2, drop_reason = $3, updated_at = now()
       WHERE doc_job_id = $1`,
      [docJobId, dropped, drop.reason],
    );
  }

  async listDoneWithDrops(runId: string): Promise<DroppedPagesDoc[]> {
    const { rows } = await this.pool.query<{
      ark: string;
      lane: Lane | null;
      pages_dropped: number;
      pages_expected: number | null;
      drop_reason: string | null;
    }>(
      `SELECT ark, lane, pages_dropped, pages_expected, drop_reason FROM ${JOBS}
       WHERE run_id = $1 AND status = 'done' AND pages_dropped > 0
       ORDER BY ark ASC`,
      [runId],
    );
    return rows.map((r) => ({
      ark: r.ark,
      lane: r.lane,
      pagesDropped: Number(r.pages_dropped),
      pagesExpected: r.pages_expected,
      dropReason: r.drop_reason,
    }));
  }

  async listRunDocuments(runId: string): Promise<RunDocuments> {
    const { rows } = await this.pool.query<{
      ark: string;
      status: DocStatus;
      skip_reason: string | null;
      pages: string;
    }>(
      `SELECT j.ark, j.status, j.skip_reason,
              count(f.*) FILTER (WHERE f.ok) AS pages
       FROM ${JOBS} j
       LEFT JOIN ${FOLIOS} f ON f.doc_job_id = j.doc_job_id
       WHERE j.run_id = $1 AND j.status IN ('done', 'skipped', 'excluded')
       GROUP BY j.doc_job_id
       ORDER BY j.ark ASC`,
      [runId],
    );
    return {
      registered: rows
        .filter((r) => r.status === "done")
        .map((r) => ({ ark: r.ark, pages: Number(r.pages) })),
      notIndexed: rows
        .filter((r) => r.status !== "done")
        .map((r) => ({ ark: r.ark, reason: r.skip_reason ?? UNSPECIFIED_REASON })),
    };
  }

  async donePageCount(runId: string): Promise<number> {
    const { rows } = await this.pool.query<{ pages: string | null }>(
      `SELECT count(f.*) FILTER (WHERE f.ok) AS pages
       FROM ${JOBS} j
       LEFT JOIN ${FOLIOS} f ON f.doc_job_id = j.doc_job_id
       WHERE j.run_id = $1 AND j.status = 'done'`,
      [runId],
    );
    return rows[0]?.pages ? Number(rows[0].pages) : 0;
  }

  async folioCounts(
    runId: string,
  ): Promise<{ expected: number; done: number; failed: number }> {
    const expectedRes = await this.pool.query<{ expected: string | null }>(
      `SELECT COALESCE(sum(pages_expected), 0) AS expected
       FROM ${JOBS} WHERE run_id = $1`,
      [runId],
    );
    const landedRes = await this.pool.query<{ done: string; failed: string }>(
      `SELECT count(*) FILTER (WHERE f.ok)     AS done,
              count(*) FILTER (WHERE NOT f.ok) AS failed
       FROM ${FOLIOS} f
       JOIN ${JOBS} j ON j.doc_job_id = f.doc_job_id
       WHERE j.run_id = $1`,
      [runId],
    );
    return {
      expected: Number(expectedRes.rows[0]?.expected ?? 0),
      done: Number(landedRes.rows[0]?.done ?? 0),
      failed: Number(landedRes.rows[0]?.failed ?? 0),
    };
  }

  async docJobIdsForRun(runId: string): Promise<string[]> {
    const { rows } = await this.pool.query<{ doc_job_id: string }>(
      `SELECT doc_job_id FROM ${JOBS} WHERE run_id = $1`,
      [runId],
    );
    return rows.map((r) => r.doc_job_id);
  }
}
