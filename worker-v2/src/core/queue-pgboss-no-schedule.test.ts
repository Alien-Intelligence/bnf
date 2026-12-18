/**
 * A fresh boot through PgBossQueue.start() creates the declared queues and nothing else
 * (`npm run test:pg`, WORKER_TEST_DATABASE_URL — RUN.md).
 *
 * pg-boss's timekeeper (on unless `schedule: false`) creates `__pgboss__send-it`
 * through pg-boss's own createQueue: no setup lock, no ACCESS EXCLUSIVE on
 * `pgboss.job`, so an unlocked ATTACH PARTITION, the stale partition list race
 * (Postgres bug #19690) that createQueueLocked exists to close. Nothing in this
 * worker schedules a job, so the timekeeper is off.
 */
import { after, describe, test } from "node:test";
import assert from "node:assert/strict";
import { randomBytes } from "node:crypto";
import { Pool } from "pg";

import { pgPoolConfig } from "../config.js";
import { Q } from "../domain/queues.js";
import { PgBossQueue } from "./queue-pgboss.js";
import { dropDatabaseWhenIdle } from "./test-database.js";

const PG_URL = process.env.WORKER_TEST_DATABASE_URL;
if (process.env.WORKER_TEST_REQUIRE_PG === "1" && !PG_URL) {
  throw new Error("npm run test:pg needs WORKER_TEST_DATABASE_URL (RUN.md)");
}

const admin = PG_URL ? new Pool(pgPoolConfig(PG_URL)) : null;
after(async () => {
  await admin?.end();
});

describe("PgBossQueue.start() on a new database", { skip: !PG_URL }, () => {
  test("leaves no queue but the declared ones: no pg-boss timekeeper queue", async () => {
    assert.ok(admin && PG_URL);
    const name = `zz_nosched_${randomBytes(4).toString("hex")}`;
    await admin.query(`CREATE DATABASE ${name}`);
    try {
      const url = new URL(PG_URL);
      url.pathname = `/${name}`;
      const queue = new PgBossQueue(pgPoolConfig(url.toString()));
      const db = new Pool(pgPoolConfig(url.toString()));
      try {
        await queue.start();
        for (const q of Object.values(Q)) queue.declare(q, {});
        for (const q of Object.values(Q)) await queue.work(q, async () => {}, { concurrency: 1 });
        const { rows } = await db.query<{ name: string }>("SELECT name FROM pgboss.queue ");
        assert.deepEqual(
          rows.map((r) => r.name).sort(),
          [...Object.values(Q)].sort(),
        );
        assert.equal(rows.some((r) => r.name === "__pgboss__send-it"), false);
      } finally {
        await queue.stop();
        await db.end();
      }
    } finally {
      await dropDatabaseWhenIdle(admin, name);
    }
  });
});
