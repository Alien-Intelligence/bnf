/**
 * The schema is re-applied at EVERY worker boot (PgDocState.migrate), so a new
 * release must apply cleanly on a database that already holds rows written by
 * the previous one, twice in a row, and leave those rows as they were: only the
 * new nullable columns appear, all NULL. The old schema is the committed copy of
 * the release before WP08 (testdata/schema-2844380.sql).
 *
 * Runs in a database of its own (created and dropped here), because the old
 * schema must be applied to an empty one. `npm run test:pg` / RUN.md.
 */
import { after, before, describe, test } from "node:test";
import assert from "node:assert/strict";
import { createHash, randomBytes } from "node:crypto";
import { readFile } from "node:fs/promises";
import { setTimeout as delay } from "node:timers/promises";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { Pool } from "pg";

import { pgPoolConfig } from "../config.js";
import { dropDatabaseWhenIdle } from "../core/test-database.js";
import { PgDocState } from "./doc-state-pg.js";

const PG_URL = process.env.WORKER_TEST_DATABASE_URL;
if (process.env.WORKER_TEST_REQUIRE_PG === "1" && !PG_URL) {
  throw new Error("npm run test:pg needs WORKER_TEST_DATABASE_URL (RUN.md)");
}

/** Columns the new schema adds, per table: they must exist afterwards, NULL on old rows. */
const NEW_COLUMNS: Record<string, string[]> = {
  ingest_run: ["cancelled_at"],
  document_ingest_job_v2: ["paid_ocr_confirmed", "app_subtype", "app_doc_type"],
};
const KEYS: Record<string, string> = { ingest_run: "run_id", document_ingest_job_v2: "doc_job_id" };

const here = dirname(fileURLToPath(import.meta.url));
const admin = PG_URL ? new Pool(pgPoolConfig(PG_URL)) : null;
const dbName = `zz_schema_${randomBytes(4).toString("hex")}`;
let scratch: Pool | null = null;

function urlFor(base: string, db: string): string {
  const u = new URL(base);
  u.pathname = `/${db}`;
  return u.toString();
}

async function until(check: () => Promise<boolean>, what = "the lock queue"): Promise<void> {
  const deadline = Date.now() + 15_000;
  while (!(await check())) {
    if (Date.now() > deadline) throw new Error(`timed out waiting for ${what}`);
    await new Promise((r) => setTimeout(r, 50));
  }
}

async function snapshot(db: Pool, table: string): Promise<Map<string, Record<string, unknown>>> {
  const { rows } = await db.query(`SELECT * FROM sandbox_ingest_v2.${table}`);
  return new Map(rows.map((r) => [String(r[KEYS[table] as string]), r as Record<string, unknown>]));
}

after(async () => {
  await scratch?.end();
  if (admin) {
    await admin.query(`DROP DATABASE IF EXISTS ${dbName}`);
    await admin.end();
  }
});

describe("schema.sql re-applied over rows written by 2844380", { skip: admin ? undefined : "WORKER_TEST_DATABASE_URL is not set — the Postgres schema is not exercised" }, () => {
  test("applied twice: old rows unchanged, new columns NULL", async () => {
    assert.ok(admin && PG_URL);
    await admin.query(`CREATE DATABASE ${dbName}`);
    scratch = new Pool(pgPoolConfig(urlFor(PG_URL, dbName)));
    await scratch.query(await readFile(join(here, "testdata", "schema-2844380.sql"), "utf8"));

    const run = (id: string, extra: string): string =>
      `INSERT INTO sandbox_ingest_v2.ingest_run
         (run_id, app_job_id, project_id, callback_url, callback_secret, target_version_id, total_docs${extra.split("|")[0]})
       VALUES ('${id}', 'job-${id}', 'p1', 'http://x/cb', 's', 'v2', 3${extra.split("|")[1] ?? ""})`;
    await scratch.query(run("r-plain", ""));
    await scratch.query(run("r-user-canceled", ", canceled|, true"));
    await scratch.query(run("r-failures", ", terminal_post_failures|, 4"));
    await scratch.query(run("r-given-up", ", canceled, terminal_abandoned, terminal_post_failures|, true, true, 121"));
    await scratch.query(run("r-emitted", ", terminal_emitted|, true"));
    await scratch.query(
      `INSERT INTO sandbox_ingest_v2.document_ingest_job_v2 (doc_job_id, run_id, project_id, ark, lane, status, pages_expected, meta, error, skip_reason, requeues, pages_dropped, drop_reason)
       VALUES ('d-queued', 'r-plain', 'p1', 'ark:/12148/a', NULL, 'queued', NULL, NULL, NULL, NULL, 0, 0, NULL),
              ('d-done', 'r-user-canceled', 'p1', 'ark:/12148/b', 'vision', 'done', 2, '{"title":"t"}', NULL, NULL, 1, 1, 'pages vides'),
              ('d-skipped', 'r-failures', 'p1', 'ark:/12148/c', 'text', 'skipped', NULL, NULL, NULL, 'no_pages', 0, 0, NULL),
              ('d-failed', 'r-given-up', 'p1', 'ark:/12148/d', 'mistral', 'failed', 3, NULL, 'boom', NULL, 2, 0, NULL),
              ('d-seedcli', NULL, 'p1', 'ark:/12148/e', NULL, 'queued', NULL, NULL, NULL, NULL, 0, 0, NULL)`,
    );
    await scratch.query(
      `INSERT INTO sandbox_ingest_v2.document_folio_v2 (doc_job_id, ordre, ok) VALUES ('d-done', 1, true), ('d-done', 2, false)`,
    );

    const before = {
      ingest_run: await snapshot(scratch, "ingest_run"),
      document_ingest_job_v2: await snapshot(scratch, "document_ingest_job_v2"),
    };
    const folios = (await scratch.query(`SELECT * FROM sandbox_ingest_v2.document_folio_v2 ORDER BY ordre`)).rows;
    assert.equal(before.ingest_run.size, 5);
    assert.equal(before.document_ingest_job_v2.size, 5);

    await new PgDocState(scratch).migrate();
    await new PgDocState(scratch).migrate();

    for (const table of Object.keys(KEYS)) {
      const now = await snapshot(scratch, table);
      assert.equal(now.size, before[table as keyof typeof before].size, `${table}: no row added or lost`);
      for (const [id, oldRow] of before[table as keyof typeof before]) {
        const newRow = now.get(id);
        assert.ok(newRow, `${table} ${id} still exists`);
        for (const [col, value] of Object.entries(oldRow)) {
          if (col === "updated_at") continue;
          assert.deepEqual(newRow[col], value, `${table} ${id}.${col} is unchanged`);
        }
        for (const col of NEW_COLUMNS[table] as string[]) {
          assert.ok(col in newRow, `${table}.${col} was added`);
          assert.equal(newRow[col], null, `${table} ${id}.${col} is NULL on an old row`);
        }
      }
    }
    assert.deepEqual(
      (await scratch.query(`SELECT * FROM sandbox_ingest_v2.document_folio_v2 ORDER BY ordre`)).rows,
      folios,
    );
  });

  test("workers booting at the same time apply the schema without a deadlock", async () => {
    assert.ok(scratch);
    for (let round = 0; round < 5; round++) {
      await Promise.all(Array.from({ length: 8 }, () => new PgDocState(scratch as Pool).migrate()));
    }
  });

  test("a deadlock with a running writer is lost by the schema, which applies again and succeeds", async () => {
    assert.ok(scratch);
    const db = scratch;
    const deadlocks = async (): Promise<number> => {
      await db.query("SELECT pg_stat_force_next_flush()");
      const { rows } = await db.query<{ n: string }>(
        "SELECT deadlocks::text AS n FROM pg_stat_database WHERE datname = current_database()",
      );
      return Number(rows[0]?.n);
    };
    const before = await deadlocks();

    // The writer holds the jobs table, then wants the runs table: the schema's
    // first ALTER takes runs and queues for jobs behind it. The writer's own
    // deadlock check is far away, so the schema's check fires first and it is the victim.
    const writer = await db.connect();
    try {
      await writer.query("BEGIN");
      await writer.query("SET LOCAL deadlock_timeout = '30s'");
      await writer.query("LOCK TABLE sandbox_ingest_v2.document_ingest_job_v2 IN ROW EXCLUSIVE MODE");
      // A changed schema: an unchanged one is skipped and never queues behind the writer.
      const migrating = new PgDocState(db, { schemaSql: await changedSchema() }).migrate();
      await until(async () => {
        const { rows } = await db.query(
          `SELECT 1 FROM pg_locks l JOIN pg_class c ON c.oid = l.relation
            WHERE NOT l.granted AND c.relname = 'document_ingest_job_v2'`,
        );
        return rows.length > 0;
      });
      const writing = writer.query("LOCK TABLE sandbox_ingest_v2.ingest_run IN ROW EXCLUSIVE MODE");
      await until(async () => (await deadlocks()) > before);
      await writing;
      await writer.query("COMMIT");
      await migrating;
    } finally {
      writer.release();
    }
  });
});

test("migrate: a failed ROLLBACK does not hide why the schema was refused, and drops the connection", async () => {
  const released: unknown[] = [];
  const refused = new Error("schema refused");
  const client = {
    async query(sql: string) {
      if (sql === "ROLLBACK") throw new Error("connection lost");
      if (sql !== "BEGIN" && !sql.startsWith("SELECT pg_advisory_xact_lock")) throw refused;
    },
    release: (err?: unknown) => void released.push(err),
  };
  const pool = Object.assign(new Pool(), { connect: async () => client });

  await assert.rejects(new PgDocState(pool).migrate(), (e) => e instanceof Error && e.cause === refused);
  assert.equal(released.length, 1);
  assert.ok(released[0] instanceof Error, "a client in an unknown state never returns to the pool");
});

async function changedSchema(): Promise<string> {
  return (await readFile(join(here, "schema.sql"), "utf8")) + CHANGED_TAIL;
}

const SCHEMA_TABLES = ["ingest_run", "document_ingest_job_v2", "document_folio_v2", "ocr_quality_backfill"];
/** schema.sql plus one more column: a release that changed the schema. */
const CHANGED_TAIL = "\nALTER TABLE sandbox_ingest_v2.ingest_run ADD COLUMN IF NOT EXISTS zz_changed integer;\n";

const sha256 = (text: string): string => createHash("sha256").update(text).digest("hex");

async function appliedHash(db: Pool): Promise<string | undefined> {
  const { rows } = await db.query<{ schema_sha256: string }>("SELECT schema_sha256 FROM sandbox_ingest_v2.schema_applied");
  return rows[0]?.schema_sha256;
}

async function hasColumn(db: Pool, column: string): Promise<boolean> {
  const { rows } = await db.query(
    "SELECT 1 FROM information_schema.columns WHERE table_schema = 'sandbox_ingest_v2' AND column_name = $1",
    [column],
  );
  return rows.length > 0;
}

describe("schema.sql is applied only when it changed", { skip: admin ? undefined : "WORKER_TEST_DATABASE_URL is not set — the Postgres schema is not exercised" }, () => {
  const name = `zz_schema_hash_${randomBytes(4).toString("hex")}`;
  let db: Pool | null = null;
  let schemaText = "";

  before(async () => {
    assert.ok(admin && PG_URL);
    await admin.query(`CREATE DATABASE ${name}`);
    db = new Pool(pgPoolConfig(urlFor(PG_URL, name)));
    schemaText = await readFile(join(here, "schema.sql"), "utf8");
  });
  after(async () => {
    await db?.end();
    if (admin) await dropDatabaseWhenIdle(admin, name);
  });

  test("the first apply records the sha256 of schema.sql, a database from before the table applies once and records it", async () => {
    assert.ok(db);
    await new PgDocState(db).migrate();
    assert.equal(await appliedHash(db), sha256(schemaText));

    // A database written by the release before this table: no row, everything else there.
    await db.query("DROP TABLE sandbox_ingest_v2.schema_applied");
    await db.query("ALTER TABLE sandbox_ingest_v2.ingest_run DROP COLUMN terminal_post_failures");
    await new PgDocState(db).migrate();
    assert.equal(await appliedHash(db), sha256(schemaText));
    assert.equal(await hasColumn(db, "terminal_post_failures"), true, "applied once: the missing column is back");
  });

  test("a second boot with schema.sql unchanged takes no lock on the tables", async () => {
    assert.ok(db);
    const holder = await db.connect();
    try {
      await holder.query("BEGIN");
      for (const t of SCHEMA_TABLES) await holder.query(`LOCK TABLE sandbox_ingest_v2.${t} IN ROW EXCLUSIVE MODE`);
      // A schema apply would queue its ACCESS EXCLUSIVE behind the holder for as long as it lives.
      const migrated = await Promise.race([
        new PgDocState(db).migrate().then(() => "migrated"),
        delay(3_000).then(() => "blocked"),
      ]);
      assert.equal(migrated, "migrated");
    } finally {
      await holder.query("ROLLBACK");
      holder.release();
    }
  });

  test("a changed schema.sql is applied and its hash recorded", async () => {
    assert.ok(db);
    const changed = schemaText + CHANGED_TAIL;
    await new PgDocState(db, { schemaSql: changed }).migrate();
    assert.equal(await hasColumn(db, "zz_changed"), true);
    assert.equal(await appliedHash(db), sha256(changed));
  });
});
