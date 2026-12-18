/**
 * Creating a pg-boss queue on a database other sessions are using
 * (`npm run test:pg`, WORKER_TEST_DATABASE_URL — RUN.md).
 *
 * pg-boss's `create_queue` attaches the new partition holding only SHARE UPDATE
 * EXCLUSIVE on `pgboss.job`; a session that builds its partition list of that
 * table meanwhile keeps a stale one (Postgres 17, upstream bug #19690) and can
 * no longer use the new queue. PgBossQueue creates the queue under ACCESS
 * EXCLUSIVE on `pgboss.job` instead, which the cases below pin:
 *  - the create waits for a session that holds the table, and that session can
 *    use the new queue afterwards;
 *  - a holder that outlasts several `lock_timeout`s only delays the create; one
 *    that outlasts the setup ceiling fails it, in bounded time, with a clear error;
 *  - the queue row and the JSON are what pg-boss's own `createQueue` writes.
 *
 * Each case runs in a database of its own: a holder or a waiting ACCESS EXCLUSIVE
 * request would stall every other test file using `pgboss.job`.
 */
import { after, describe, test } from "node:test";
import assert from "node:assert/strict";
import { randomBytes } from "node:crypto";
import PgBoss from "pg-boss";
import { Client, Pool } from "pg";

import { pgPoolConfig } from "../config.js";
import { PgBossQueue, queueCreateArgs, type QueueSetupTimings } from "./queue-pgboss.js";
import { dropDatabaseWhenIdle } from "./test-database.js";

const PG_URL = process.env.WORKER_TEST_DATABASE_URL;
if (process.env.WORKER_TEST_REQUIRE_PG === "1" && !PG_URL) {
  throw new Error("npm run test:pg needs WORKER_TEST_DATABASE_URL (RUN.md)");
}

/** A holder that is released within this long delays the create, it does not fail it. */
const HOLD_SHORT_MS = 1_500;
/** The create must stay blocked at least this long while the holder has the table. */
const STILL_BLOCKED_AFTER_MS = 1_200;
/** Test timings: several `lock_timeout`s fit in HOLD_SHORT_MS, the ceiling is far above it. */
const RETRYING: QueueSetupTimings = { lockWaitMs: 20_000, createLockTimeoutMs: 200 };
/** Test timings: the ceiling is below what the holder keeps. */
const CEILING_MS = 2_000;
const CAPPED: QueueSetupTimings = { lockWaitMs: CEILING_MS, createLockTimeoutMs: 200 };
/** A failed create must return within the ceiling plus one retry pause and slack. */
const CEILING_SLACK_MS = 6_000;

const admin = PG_URL ? new Pool(pgPoolConfig(PG_URL)) : null;
after(async () => {
  await admin?.end();
});

const sleep = (ms: number): Promise<void> => new Promise((r) => setTimeout(r, ms));

/** Run `body` against a new empty database, dropped afterwards. */
async function inNewDatabase(body: (url: string) => Promise<void>): Promise<void> {
  assert.ok(admin && PG_URL);
  const db = `zz_create_${randomBytes(4).toString("hex")}`;
  await admin.query(`CREATE DATABASE ${db}`);
  try {
    const url = new URL(PG_URL);
    url.pathname = `/${db}`;
    await body(url.toString());
  } finally {
    await dropDatabaseWhenIdle(admin, db);
  }
}

function freshName(label: string): string {
  return `zz.${label}.${randomBytes(6).toString("hex")}`;
}

/** A session that holds an ordinary lock on pgboss.job until it commits. */
async function holdJobTable(url: string): Promise<Client> {
  const holder = new Client({ connectionString: url });
  await holder.connect();
  await holder.query("BEGIN");
  await holder.query("SELECT 1 FROM pgboss.job LIMIT 1");
  return holder;
}

function settledAfter(p: Promise<unknown>): { done: () => boolean; result: Promise<PromiseSettledResult<unknown>> } {
  let finished = false;
  const result = p.then(
    (value): PromiseSettledResult<unknown> => ({ status: "fulfilled", value }),
    (reason: unknown): PromiseSettledResult<unknown> => ({ status: "rejected", reason }),
  );
  void result.then(() => {
    finished = true;
  });
  return { done: () => finished, result };
}

describe("creating a queue while another session holds pgboss.job", { skip: !PG_URL }, () => {
  test("the create waits for the holder; the holder's connection then uses the new queue", async () => {
    await inNewDatabase(async (url) => {
      const queue = new PgBossQueue(pgPoolConfig(url));
      await queue.start();
      const holder = await holdJobTable(url);
      try {
        const name = freshName("lock");
        queue.declare(name, {});
        const sent = settledAfter(queue.send(name, {}));
        await sleep(STILL_BLOCKED_AFTER_MS);
        assert.equal(sent.done(), false, "the queue was created while another session held pgboss.job");
        await holder.query("COMMIT");
        assert.equal((await sent.result).status, "fulfilled");
        await holder.query("INSERT INTO pgboss.job (name, data) VALUES ($1, '{}')", [name]);
        const { rows } = await holder.query<{ n: string }>("SELECT count(*) AS n FROM pgboss.job WHERE name = $1", [name]);
        assert.equal(rows[0]?.n, "2");
      } finally {
        await holder.query("ROLLBACK").catch(() => undefined);
        await holder.end();
        await queue.stop();
      }
    });
  });

  test("work on another queue's partition does not hold up the create", async () => {
    await inNewDatabase(async (url) => {
      const queue = new PgBossQueue(pgPoolConfig(url), RETRYING);
      await queue.start();
      const busy = freshName("busy");
      queue.declare(busy, {});
      await queue.send(busy, {});
      // What an index build or a vacuum takes on a partition: the parent stays free.
      const holder = new Client({ connectionString: url });
      await holder.connect();
      try {
        const { rows } = await holder.query<{ partition_name: string }>(
          "SELECT partition_name FROM pgboss.queue WHERE name = $1",
          [busy],
        );
        const partition = rows[0]?.partition_name;
        assert.ok(partition);
        await holder.query("BEGIN");
        await holder.query(`LOCK TABLE pgboss.${holder.escapeIdentifier(partition)} IN SHARE UPDATE EXCLUSIVE MODE`);
        const name = freshName("free");
        queue.declare(name, {});
        const sent = settledAfter(queue.send(name, {}));
        await sleep(HOLD_SHORT_MS);
        assert.equal(sent.done(), true, "the create waited for a lock on another queue's partition");
        assert.equal((await sent.result).status, "fulfilled");
      } finally {
        await holder.query("ROLLBACK").catch(() => undefined);
        await holder.end();
        await queue.stop();
      }
    });
  });

  test("a holder that outlasts several lock_timeouts only delays the create", async () => {
    await inNewDatabase(async (url) => {
      const queue = new PgBossQueue(pgPoolConfig(url), RETRYING);
      await queue.start();
      const holder = await holdJobTable(url);
      try {
        const name = freshName("retry");
        queue.declare(name, {});
        const started = Date.now();
        const sent = settledAfter(queue.send(name, {}));
        await sleep(HOLD_SHORT_MS);
        assert.equal(sent.done(), false);
        await holder.query("COMMIT");
        assert.equal((await sent.result).status, "fulfilled");
        assert.ok(Date.now() - started >= HOLD_SHORT_MS, "the create did not wait for the holder");
        assert.ok(HOLD_SHORT_MS >= 5 * RETRYING.createLockTimeoutMs, "the holder must outlast several lock_timeouts");
      } finally {
        await holder.query("ROLLBACK").catch(() => undefined);
        await holder.end();
        await queue.stop();
      }
    });
  });

  test("a holder that outlasts the setup ceiling fails the create in bounded time", async () => {
    await inNewDatabase(async (url) => {
      const queue = new PgBossQueue(pgPoolConfig(url), CAPPED);
      await queue.start();
      const holder = await holdJobTable(url);
      try {
        const name = freshName("ceiling");
        queue.declare(name, {});
        const started = Date.now();
        await assert.rejects(queue.send(name, {}), /could not lock pgboss\.job to create queue .* within 2000 ms/);
        const took = Date.now() - started;
        assert.ok(took < CEILING_MS + CEILING_SLACK_MS, `the create took ${took} ms`);
        const { rows } = await holder.query("SELECT 1 FROM pgboss.queue WHERE name = $1", [name]);
        assert.equal(rows.length, 0, "a failed create must leave no queue behind");
        // The holder released, the same queue is created at once.
        await holder.query("COMMIT");
        await queue.send(name, {});
      } finally {
        await holder.query("ROLLBACK").catch(() => undefined);
        await holder.end();
        await queue.stop();
      }
    });
  });
});

/** Every queue column except the ones that are per-queue or per-moment. */
const COMPARED_COLUMNS =
  "policy, retry_limit, retry_delay, retry_backoff, expire_seconds, retention_minutes, dead_letter";

const OPTION_SETS: readonly { label: string; options: PgBoss.Queue }[] = [
  { label: "empty", options: { name: "x" } },
  { label: "the worker's four", options: { name: "x", retryLimit: 3, retryDelay: 5, retryBackoff: true, expireInSeconds: 600 } },
  {
    label: "all of them",
    options: {
      name: "x",
      policy: "short",
      retryLimit: 0,
      retryDelay: 0,
      retryBackoff: false,
      expireInSeconds: 90,
      retentionMinutes: 45,
      deadLetter: "zz.dead",
    },
  },
];

describe("a queue created by PgBossQueue is the queue pg-boss's createQueue makes", { skip: !PG_URL }, () => {
  for (const { label, options } of OPTION_SETS) {
    test(`same row, same JSON, same checks: ${label}`, async () => {
      await inNewDatabase(async (url) => {
        const pool = new Pool(pgPoolConfig(url));
        const sent: (unknown[] | undefined)[] = [];
        const boss = new PgBoss({
          db: {
            executeSql: (text: string, values?: unknown[]) => {
              if (text.includes("create_queue")) sent.push(values);
              return pool.query(text, values);
            },
          },
        });
        await boss.start();
        try {
          await boss.createQueue("zz.dead");
          const theirs = freshName("theirs");
          const ours = freshName("ours");
          await boss.createQueue(theirs, options);
          // What pg-boss sent as the JSON (it passes an object; pg stringifies it).
          const call = sent.find((values) => values?.[0] === theirs);
          assert.ok(call, "pg-boss's create_queue call was not seen");
          assert.equal(JSON.stringify(call[1]), queueCreateArgs(options));

          await pool.query("SELECT pgboss.create_queue($1, $2::json)", [ours, queueCreateArgs(options)]);
          const rowOf = async (name: string): Promise<unknown> =>
            (await pool.query(`SELECT ${COMPARED_COLUMNS} FROM pgboss.queue WHERE name = $1`, [name])).rows[0];
          assert.deepEqual(await rowOf(ours), await rowOf(theirs));
        } finally {
          await boss.stop({ graceful: false, wait: true });
          await pool.end();
        }
      });
    });
  }

  test("an option pg-boss refuses is refused here", async () => {
    const bad: readonly PgBoss.Queue[] = [
      { name: "x", retryLimit: -1 },
      { name: "x", retryDelay: 1.5 },
      { name: "x", expireInSeconds: 0 },
      { name: "x", expireInSeconds: 24 * 60 * 60 },
      { name: "x", retentionMinutes: 0 },
      { name: "x", policy: "nope" as PgBoss.QueuePolicy },
    ];
    for (const options of bad) assert.throws(() => queueCreateArgs(options), /PgBossQueue:/, JSON.stringify(options));
  });

  test("a declared policy reaches the queue row of a queue it created", async () => {
    await inNewDatabase(async (url) => {
      const queue = new PgBossQueue(pgPoolConfig(url));
      const pool = new Pool(pgPoolConfig(url));
      await queue.start();
      try {
        const name = freshName("declared");
        queue.declare(name, { retryLimit: 4, retryDelayMs: 7_000, retryBackoff: false, expireInSeconds: 321 });
        await queue.send(name, {});
        const { rows } = await pool.query(`SELECT ${COMPARED_COLUMNS} FROM pgboss.queue WHERE name = $1`, [name]);
        assert.deepEqual(rows[0], {
          policy: "standard",
          retry_limit: 4,
          retry_delay: 7,
          retry_backoff: false,
          expire_seconds: 321,
          retention_minutes: null,
          dead_letter: null,
        });
      } finally {
        await queue.stop();
        await pool.end();
      }
    });
  });
});
