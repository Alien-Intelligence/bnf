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
import { after, before, describe, mock, test } from "node:test";
import assert from "node:assert/strict";
import { createHash, randomBytes, randomUUID } from "node:crypto";
import { readFile } from "node:fs/promises";
import { setTimeout as delay } from "node:timers/promises";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { Pool } from "pg";

import { pgPoolConfig } from "../config.js";
import { dropDatabaseWhenIdle } from "../core/test-database.js";
import { PgDocState, type SchemaApplyTimings } from "./doc-state-pg.js";
import { PgRunStore } from "./run-store-pg.js";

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

/** schema.sql plus one more column: a release that changed the schema. */
async function changedSchema(column: string): Promise<string> {
  return (
    (await readFile(join(here, "schema.sql"), "utf8")) +
    `\nALTER TABLE sandbox_ingest_v2.ingest_run ADD COLUMN IF NOT EXISTS ${column} integer;\n`
  );
}

/** lock_timeout below the server's 1 s deadlock_timeout; the ceiling far above every holder here. */
const YIELDING: SchemaApplyTimings = { lockTimeoutMs: 700, retryBaseMs: 100, retryMaxMs: 400, ceilingMs: 30_000 };

async function deadlockCount(db: Pool): Promise<number> {
  await db.query("SELECT pg_stat_force_next_flush()");
  const { rows } = await db.query<{ n: string }>(
    "SELECT deadlocks::text AS n FROM pg_stat_database WHERE datname = current_database()",
  );
  return Number(rows[0]?.n);
}

/** Whether a session waits for ACCESS EXCLUSIVE on `table`. */
async function schemaWaitsFor(db: Pool, table: string): Promise<boolean> {
  const { rows } = await db.query(
    `SELECT 1 FROM pg_locks l JOIN pg_class c ON c.oid = l.relation
      WHERE NOT l.granted AND l.mode = 'AccessExclusiveLock' AND c.relname = $1`,
    [table],
  );
  return rows.length > 0;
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

  test("a writer that needs a table the schema holds is let through: the schema yields, then applies", async () => {
    // Was "a deadlock with a running writer is lost by the schema, which applies
    // again and succeeds": the schema waited for the writer until Postgres chose a
    // deadlock victim, and that was the schema. Now the same crossing (the writer
    // holds the jobs table and wants a table the schema already holds) ends
    // before any deadlock check: the schema's lock_timeout fires, it rolls back,
    // the writer gets its table, and the schema applies after the writer commits.
    // The writer's own deadlock check is 30 s away, so a deadlock could only ever
    // be resolved against the schema; none happens at all.
    assert.ok(scratch);
    const db = scratch;
    const before = await deadlockCount(db);
    const warn = mock.method(console, "warn", () => undefined);

    const writer = await db.connect();
    try {
      await writer.query("BEGIN");
      await writer.query("SET LOCAL deadlock_timeout = '30s'");
      await writer.query("LOCK TABLE sandbox_ingest_v2.document_ingest_job_v2 IN ROW EXCLUSIVE MODE");
      // A changed schema: an unchanged one is skipped and never queues behind the writer.
      const migrating = new PgDocState(db, { schemaSql: await changedSchema("zz_yield"), schemaTimings: YIELDING }).migrate();
      await until(() => schemaWaitsFor(db, "document_ingest_job_v2"));
      // The schema holds document_folio_v2 (it locks in name order) and queues for the jobs table.
      await writer.query("LOCK TABLE sandbox_ingest_v2.document_folio_v2 IN ROW EXCLUSIVE MODE");
      await writer.query("COMMIT");
      await migrating;
    } finally {
      writer.release();
      warn.mock.restore();
    }
    assert.equal(warn.mock.callCount(), 1, "the schema gave way exactly once");
    assert.equal(await hasColumn(db, "zz_yield"), true, "and then applied");
    assert.equal(await deadlockCount(db), before, "no deadlock was detected");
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

const SCHEMA_TABLES = ["ingest_run", "document_ingest_job_v2", "document_folio_v2", "ocr_quality_backfill"];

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
    const changed = await changedSchema("zz_changed");
    await new PgDocState(db, { schemaSql: changed }).migrate();
    assert.equal(await hasColumn(db, "zz_changed"), true);
    assert.equal(await appliedHash(db), sha256(changed));
  });
});

/**
 * A pool whose clients pause `afterRunRead` once, right after the SELECT that
 * PgRunStore.open() makes to find an existing run of the app job: the point where
 * it holds ACCESS SHARE on ingest_run and has not yet inserted.
 */
function pausingAfterRunRead(pool: Pool, afterRunRead: () => Promise<void>): Pool {
  let paused = false;
  return {
    async connect() {
      const client = await pool.connect();
      const original = client.query;
      const release = client.release.bind(client);
      const query = original.bind(client) as (text: unknown, values?: unknown) => Promise<unknown>;
      // The client goes back to the pool: undo the wrapping so the pool's own queries are untouched.
      client.release = ((err?: Error | boolean) => {
        client.query = original;
        release(err);
      }) as typeof client.release;
      client.query = (async (text: unknown, values?: unknown) => {
        const result = await query(text, values);
        if (!paused && typeof text === "string" && text.includes("WHERE app_job_id = $1 ORDER BY created_at ASC LIMIT 1")) {
          paused = true;
          await afterRunRead();
        }
        return result;
      }) as typeof client.query;
      return client;
    },
  } as unknown as Pool;
}

describe("a schema that has to apply never costs a live writer its statement", { skip: admin ? undefined : "WORKER_TEST_DATABASE_URL is not set — the Postgres schema is not exercised" }, () => {
  const names: string[] = [];
  const pools: Pool[] = [];

  /** A database whose tables exist and whose recorded schema is the committed one. */
  async function migratedDatabase(setting?: string): Promise<Pool> {
    assert.ok(admin && PG_URL);
    const name = `zz_schema_yield_${randomBytes(4).toString("hex")}`;
    await admin.query(`CREATE DATABASE ${name}`);
    names.push(name);
    if (setting) await admin.query(`ALTER DATABASE ${name} SET ${setting}`);
    const db = new Pool(pgPoolConfig(urlFor(PG_URL, name)));
    pools.push(db);
    await new PgDocState(db).migrate();
    return db;
  }

  after(async () => {
    await Promise.all(pools.map((p) => p.end()));
    if (admin) for (const n of names) await dropDatabaseWhenIdle(admin, n);
  });

  test("open() read the run, the schema took its locks, open() inserts: open succeeds, the schema yields then applies", async () => {
    // probe-openloses2: open's SELECT, then the schema asks for ACCESS EXCLUSIVE on
    // ingest_run, then open's INSERT. Before the yield the schema and the INSERT
    // deadlocked and open() could be the victim (a 500 on POST /ingest).
    const db = await migratedDatabase();
    const before = await deadlockCount(db);
    const warn = mock.method(console, "warn", () => undefined);
    const runId = randomUUID();
    let migrating: Promise<void> | undefined;
    const store = new PgRunStore(
      pausingAfterRunRead(db, async () => {
        migrating = new PgDocState(db, { schemaSql: await changedSchema("zz_open"), schemaTimings: YIELDING }).migrate();
        await until(() => schemaWaitsFor(db, "ingest_run"));
      }),
    );
    try {
      const opened = await store.open(
        { runId, appJobId: `job-${runId}`, projectId: "p", callbackUrl: "http://x/cb", callbackSecret: "s", targetVersionId: "v", totalDocs: 1 },
        [{ docJobId: randomUUID(), projectId: "p", ark: "ark:/12148/zzforced", runId }],
      );
      assert.equal(opened.created, true);
      assert.ok(migrating);
      await migrating;
    } finally {
      warn.mock.restore();
    }
    assert.ok(warn.mock.callCount() >= 1, "the schema gave way");
    const { rows } = await db.query("SELECT 1 FROM sandbox_ingest_v2.document_ingest_job_v2 WHERE run_id = $1", [runId]);
    assert.equal(rows.length, 1, "open's documents were written");
    assert.equal(await hasColumn(db, "zz_open"), true, "the schema applied after the writer committed");
    assert.equal(await deadlockCount(db), before, "no deadlock was detected");
  });

  test("a holder that outlasts the ceiling fails the apply with a clear error, in bounded time, and nothing is applied", async () => {
    const db = await migratedDatabase();
    const ceilingMs = 2_000;
    const timings: SchemaApplyTimings = { lockTimeoutMs: 200, retryBaseMs: 50, retryMaxMs: 200, ceilingMs };
    const hashBefore = await appliedHash(db);
    const holder = await db.connect();
    try {
      await holder.query("BEGIN");
      await holder.query("LOCK TABLE sandbox_ingest_v2.ingest_run IN ROW EXCLUSIVE MODE");
      const started = Date.now();
      await assert.rejects(
        new PgDocState(db, { schemaSql: await changedSchema("zz_ceiling"), schemaTimings: timings }).migrate(),
        (e) => e instanceof Error && new RegExp(`could not lock .* within ${ceilingMs} ms \\(\\d+ attempts`).test(e.message),
      );
      assert.ok(Date.now() - started < ceilingMs + 3_000, "returned within the ceiling plus slack");
    } finally {
      await holder.query("ROLLBACK");
      holder.release();
    }
    assert.equal(await hasColumn(db, "zz_ceiling"), false);
    assert.equal(await appliedHash(db), hashBefore);
  });

  test("with a server deadlock_timeout below lock_timeout, a schema chosen as deadlock victim is applied again", async () => {
    // The 40P01 retry is what remains for a server configured so: the schema's own
    // deadlock check (100 ms) fires before its lock_timeout (700 ms).
    const db = await migratedDatabase("deadlock_timeout = '100ms'");
    const before = await deadlockCount(db);
    const warn = mock.method(console, "warn", () => undefined);
    const writer = await db.connect();
    try {
      await writer.query("BEGIN");
      await writer.query("SET LOCAL deadlock_timeout = '30s'");
      await writer.query("LOCK TABLE sandbox_ingest_v2.document_ingest_job_v2 IN ROW EXCLUSIVE MODE");
      const migrating = new PgDocState(db, { schemaSql: await changedSchema("zz_victim"), schemaTimings: YIELDING }).migrate();
      await until(() => schemaWaitsFor(db, "document_ingest_job_v2"));
      const writing = writer.query("LOCK TABLE sandbox_ingest_v2.document_folio_v2 IN ROW EXCLUSIVE MODE");
      await until(async () => (await deadlockCount(db)) > before);
      await writing;
      await writer.query("COMMIT");
      await migrating;
    } finally {
      writer.release();
      warn.mock.restore();
    }
    assert.equal(await hasColumn(db, "zz_victim"), true);
    assert.equal((await deadlockCount(db)) - before, 1, "exactly the schema's deadlock, retried");
  });
});
