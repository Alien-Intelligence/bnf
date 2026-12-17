/**
 * Helpers of the Postgres-backed tests (`npm run test:pg`): each case that needs
 * an empty database creates its own and drops it here.
 */
import { setTimeout as delay } from "node:timers/promises";

import type { Pool } from "pg";

/** How long a closed session may take to leave pg_stat_activity: `pool.end()` returns before the sockets close. */
const SESSIONS_GONE_MS = 10_000;
const SESSIONS_POLL_MS = 50;

/**
 * Drop `db` once no session is connected to it. Not `WITH (FORCE)`: terminating a
 * session a test still holds reaches it as an error after the test ended, so a
 * leaked connection must fail the test here instead.
 */
export async function dropDatabaseWhenIdle(admin: Pool, db: string): Promise<void> {
  const deadline = Date.now() + SESSIONS_GONE_MS;
  for (;;) {
    const { rows } = await admin.query<{ n: string }>("SELECT count(*) AS n FROM pg_stat_activity WHERE datname = $1", [db]);
    const open = rows[0]?.n;
    if (open === "0") break;
    if (Date.now() > deadline) throw new Error(`${open} session(s) still connected to ${db} after ${SESSIONS_GONE_MS} ms`);
    await delay(SESSIONS_POLL_MS);
  }
  await admin.query(`DROP DATABASE ${db}`);
}
