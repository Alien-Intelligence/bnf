/**
 * Postgres RunStore — the production ingest_run store (twin of MemoryRunStore).
 * Shares the worker's pg Pool; the schema is applied by PgDocState.migrate()
 * (ingest_run lives in the same schema.sql), so this class does no migration of
 * its own.
 *
 * markTerminalEmitted is a single conditional UPDATE (… WHERE NOT terminal_emitted
 * AND NOT canceled RETURNING) so exactly one concurrent completion check wins the
 * terminal callback — no read-modify-write race.
 */
import type { Pool } from "pg";

import { insertDocRows } from "./doc-state-pg.js";
import type { DocSeed } from "./doc-state.js";
import type { CancelOutcome, IngestRun, IngestRunInput, RunStore } from "./run.js";

const SCHEMA = "sandbox_ingest_v2";
const RUNS = `${SCHEMA}.ingest_run`;

/** The ingest_run columns, as they come back from `SELECT *`. */
interface RunRow {
  run_id: string;
  app_job_id: string;
  project_id: string;
  callback_url: string;
  callback_secret: string;
  target_version_id: string;
  total_docs: number;
  terminal_emitted: boolean;
  canceled: boolean;
  terminal_abandoned: boolean;
  terminal_post_failures: number;
  cancelled_at: Date | null;
}

function toRun(r: RunRow): IngestRun {
  return {
    runId: r.run_id,
    appJobId: r.app_job_id,
    projectId: r.project_id,
    callbackUrl: r.callback_url,
    callbackSecret: r.callback_secret,
    targetVersionId: r.target_version_id,
    totalDocs: r.total_docs,
    terminalEmitted: r.terminal_emitted,
    canceled: r.canceled,
    cancelledAt: r.cancelled_at,
    terminalAbandoned: r.terminal_abandoned,
    terminalPostFailures: r.terminal_post_failures,
  };
}

export class PgRunStore implements RunStore {
  constructor(private readonly pool: Pool) {}

  async create(input: IngestRunInput): Promise<void> {
    await this.pool.query(
      `INSERT INTO ${RUNS}
         (run_id, app_job_id, project_id, callback_url, callback_secret,
          target_version_id, total_docs)
       VALUES ($1, $2, $3, $4, $5, $6, $7)
       ON CONFLICT (run_id) DO NOTHING`,
      [
        input.runId,
        input.appJobId,
        input.projectId,
        input.callbackUrl,
        input.callbackSecret,
        input.targetVersionId,
        input.totalDocs,
      ],
    );
  }

  async open(input: IngestRunInput, docs: DocSeed[]): Promise<{ run: IngestRun; created: boolean }> {
    const client = await this.pool.connect();
    try {
      await client.query("BEGIN");
      // Serializes every opener of this app job until commit; a later opener
      // then sees the committed run (the app_job_id index is not unique).
      await client.query("SELECT pg_advisory_xact_lock(hashtextextended($1, 0))", [input.appJobId]);
      const { rows } = await client.query<RunRow>(
        `SELECT * FROM ${RUNS} WHERE app_job_id = $1 ORDER BY created_at ASC LIMIT 1`,
        [input.appJobId],
      );
      const existing = rows[0];
      if (existing) {
        await client.query("COMMIT");
        return { run: toRun(existing), created: false };
      }
      const inserted = await client.query<RunRow>(
        `INSERT INTO ${RUNS}
           (run_id, app_job_id, project_id, callback_url, callback_secret,
            target_version_id, total_docs)
         VALUES ($1, $2, $3, $4, $5, $6, $7)
         RETURNING *`,
        [
          input.runId,
          input.appJobId,
          input.projectId,
          input.callbackUrl,
          input.callbackSecret,
          input.targetVersionId,
          input.totalDocs,
        ],
      );
      await insertDocRows(client, docs);
      await client.query("COMMIT");
      return { run: toRun(inserted.rows[0] as RunRow), created: true };
    } catch (e) {
      await client.query("ROLLBACK").catch(() => undefined);
      throw e;
    } finally {
      client.release();
    }
  }

  async get(runId: string): Promise<IngestRun | null> {
    const { rows } = await this.pool.query<RunRow>(
      `SELECT * FROM ${RUNS} WHERE run_id = $1`,
      [runId],
    );
    const r = rows[0];
    return r ? toRun(r) : null;
  }

  async getByAppJobId(appJobId: string): Promise<IngestRun | null> {
    const { rows } = await this.pool.query<RunRow>(
      `SELECT * FROM ${RUNS} WHERE app_job_id = $1 ORDER BY created_at ASC LIMIT 1`,
      [appJobId],
    );
    const r = rows[0];
    return r ? toRun(r) : null;
  }

  async listActiveRuns(): Promise<IngestRun[]> {
    const { rows } = await this.pool.query<RunRow>(
      `SELECT * FROM ${RUNS}
        WHERE NOT terminal_emitted AND NOT canceled
        ORDER BY created_at ASC`,
    );
    return rows.map(toRun);
  }

  async markTerminalEmitted(runId: string): Promise<boolean> {
    const { rowCount } = await this.pool.query(
      `UPDATE ${RUNS}
         SET terminal_emitted = true, updated_at = now()
       WHERE run_id = $1 AND NOT terminal_emitted AND NOT canceled`,
      [runId],
    );
    return (rowCount ?? 0) > 0;
  }

  async resetTerminalEmitted(runId: string): Promise<void> {
    await this.pool.query(
      `UPDATE ${RUNS} SET terminal_emitted = false, updated_at = now() WHERE run_id = $1`,
      [runId],
    );
  }

  async cancel(runId: string): Promise<CancelOutcome> {
    const { rowCount } = await this.pool.query(
      `UPDATE ${RUNS}
         SET cancelled_at = COALESCE(cancelled_at, now()), canceled = true,
             terminal_post_failures = 0, updated_at = now()
       WHERE run_id = $1
         AND (cancelled_at IS NOT NULL OR (NOT terminal_emitted AND NOT terminal_abandoned))`,
      [runId],
    );
    if ((rowCount ?? 0) > 0) return "cancelled";
    return (await this.get(runId)) === null ? "unknown" : "finished";
  }

  async markTerminalAbandoned(runId: string): Promise<void> {
    await this.pool.query(
      `UPDATE ${RUNS}
         SET canceled = true, terminal_abandoned = true, updated_at = now()
       WHERE run_id = $1`,
      [runId],
    );
  }

  async redeliverAbandoned(runId: string): Promise<boolean> {
    const { rowCount } = await this.pool.query(
      `UPDATE ${RUNS}
         SET terminal_abandoned = false, canceled = false, terminal_emitted = false,
             terminal_post_failures = 0, updated_at = now()
       WHERE run_id = $1 AND terminal_abandoned`,
      [runId],
    );
    return (rowCount ?? 0) > 0;
  }

  async incrementTerminalPostFailures(runId: string): Promise<number> {
    const { rows } = await this.pool.query<{ terminal_post_failures: number }>(
      `UPDATE ${RUNS}
         SET terminal_post_failures = terminal_post_failures + 1, updated_at = now()
       WHERE run_id = $1
       RETURNING terminal_post_failures`,
      [runId],
    );
    return rows[0]?.terminal_post_failures ?? 0;
  }
}
