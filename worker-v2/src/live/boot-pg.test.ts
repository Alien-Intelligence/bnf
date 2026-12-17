/**
 * Two workers starting at once on a NEW database: the first deploy of an
 * environment, or a rolling deploy that adds a queue. Every DDL step of main.ts
 * (pg-boss's schema, schema.sql, the queues and their fetch-order indexes) must
 * let both boots finish.
 *
 * Each round runs in a database of its own (created and dropped here): on a
 * database that was already set up there is nothing to race for.
 * `npm run test:pg` / RUN.md.
 */
import { after, describe, test } from "node:test";
import assert from "node:assert/strict";
import { randomBytes } from "node:crypto";
import { Pool } from "pg";

import { pgPoolConfig } from "../config.js";
import { PgBossQueue } from "../core/queue-pgboss.js";
import { dropDatabaseWhenIdle } from "../core/test-database.js";
import { PgDocState } from "../domain/doc-state-pg.js";
import { Q } from "../domain/queues.js";

const PG_URL = process.env.WORKER_TEST_DATABASE_URL;
if (process.env.WORKER_TEST_REQUIRE_PG === "1" && !PG_URL) {
  throw new Error("npm run test:pg needs WORKER_TEST_DATABASE_URL (RUN.md)");
}

const ROUNDS = 3;

/** The steps of main.ts that write DDL, in its order. Returns what to close. */
async function boot(url: string): Promise<() => Promise<void>> {
  const queue = new PgBossQueue(pgPoolConfig(url));
  const pool = new Pool(pgPoolConfig(url));
  const close = async (): Promise<void> => {
    await queue.stop();
    await pool.end();
  };
  try {
    await queue.start();
    await new PgDocState(pool).migrate();
    for (const name of Object.values(Q)) queue.declare(name, {});
    for (const name of Object.values(Q)) await queue.work(name, async () => {}, { concurrency: 1 });
    return close;
  } catch (e) {
    await close();
    throw e;
  }
}

describe("two workers booting at once on a new database", { skip: !PG_URL }, () => {
  const admin = PG_URL ? new Pool(pgPoolConfig(PG_URL)) : null;
  after(async () => {
    await admin?.end();
  });

  test("workers creating different queues at once do not deadlock", async () => {
    assert.ok(PG_URL);
    const workers = Array.from({ length: 4 }, () => new PgBossQueue(pgPoolConfig(PG_URL)));
    try {
      await Promise.all(workers.map((w) => w.start()));
      const made = await Promise.allSettled(
        workers.map(async (w) => {
          for (let i = 0; i < 10; i++) {
            const name = `zz.boot.${randomBytes(6).toString("hex")}`;
            w.declare(name, {});
            await w.send(name, {});
          }
        }),
      );
      assert.deepEqual(made.map((m) => (m.status === "rejected" ? String(m.reason) : "ok")), ["ok", "ok", "ok", "ok"]);
    } finally {
      await Promise.all(workers.map((w) => w.stop()));
    }
  });

  for (let round = 1; round <= ROUNDS; round++) {
    test(`both finish, every fetch-order index is built once and valid (${round})`, async () => {
      assert.ok(admin && PG_URL);
      const name = `zz_boot_${randomBytes(4).toString("hex")}`;
      await admin.query(`CREATE DATABASE ${name}`);
      try {
        const url = new URL(PG_URL);
        url.pathname = `/${name}`;
        const boots = await Promise.allSettled([boot(url.toString()), boot(url.toString())]);
        for (const b of boots) if (b.status === "fulfilled") await b.value();
        assert.deepEqual(
          boots.map((b) => (b.status === "rejected" ? String(b.reason) : "ok")),
          ["ok", "ok"],
        );

        const db = new Pool(pgPoolConfig(url.toString()));
        try {
          const { rows } = await db.query<{ valid: boolean; n: string }>(
            `SELECT i.indisvalid AS valid, count(*) AS n
               FROM pg_index i JOIN pg_class c ON c.oid = i.indexrelid
              WHERE c.relname LIKE '%\\_fetch' GROUP BY 1`,
          );
          assert.deepEqual(rows, [{ valid: true, n: String(Object.values(Q).length) }]);
        } finally {
          await db.end();
        }
      } finally {
        await dropDatabaseWhenIdle(admin, name);
      }
    });
  }
});
