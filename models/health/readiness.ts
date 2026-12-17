// models/health/readiness.ts
// The readiness verdict: can this process reach its database right now?
//
// One `SELECT 1`, bounded by a wall-clock timeout (CLAUDE_ERROR_PATTERNS §14:
// every external await has a timeout). Three guards keep a dead connection from
// pinning the verdict at "not ready":
//   - the default ping runs on its OWN single-connection pg pool, never the app
//     pool, with a client-side `query_timeout` and `connectionTimeoutMillis`
//     equal to the bound. pg's pool destroys a client whose query errored, so a
//     timed-out connection is never handed back; the next probe dials afresh.
//     The app pool keeps its own, longer, settings untouched (long queries such
//     as the large-corpus commit rely on that);
//   - a ping still pending at the bound is dropped from the shared slot, so the
//     next probe starts a new one instead of waiting on the stuck promise;
//   - concurrent probes share ONE in-flight ping, so a hung database costs one
//     connection, not one per probe.
import "server-only"

import { Pool } from "pg"
import { env } from "@/lib/env"
import type { ReadinessStatus } from "./schema"

type Ping = () => Promise<unknown>

/** How long an idle readiness connection is kept before the pool closes it. */
const READINESS_IDLE_MS = 30_000

let pool: Pool | null = null

/** The readiness pool, created on first use. One connection, bounded on the client side. */
function readinessPool(): Pool {
  if (pool === null) {
    pool = new Pool({
      connectionString: env.DATABASE_URL,
      max: 1,
      connectionTimeoutMillis: env.READINESS_DB_TIMEOUT_MS,
      query_timeout: env.READINESS_DB_TIMEOUT_MS,
      idleTimeoutMillis: READINESS_IDLE_MS,
    })
    // An idle connection that the server drops emits 'error' on the pool; with
    // no listener that is an uncaught exception.
    pool.on("error", (err) => {
      console.error("[readyz] idle readiness connection errored:", err.message)
    })
  }
  return pool
}

const defaultPing: Ping = () => readinessPool().query("SELECT 1")

let inflight: Promise<boolean> | null = null

/** Runs `ping`, resolving false (and logging why) when it rejects. Never rejects. */
async function pingSucceeds(ping: Ping): Promise<boolean> {
  try {
    await ping()
    return true
  } catch (err) {
    console.error("[readyz] database ping failed:", err instanceof Error ? err.message : err)
    return false
  }
}

/** Resolves false once `timeoutMs` elapses; the timer is always cleared. */
function raceTimeout(settled: Promise<boolean>, timeoutMs: number): Promise<boolean> {
  let timer: NodeJS.Timeout
  const timedOut = new Promise<boolean>((resolve) => {
    timer = setTimeout(() => {
      console.error(`[readyz] database ping exceeded ${timeoutMs}ms`)
      resolve(false)
    }, timeoutMs)
  })
  return Promise.race([settled, timedOut]).finally(() => clearTimeout(timer))
}

export const ReadinessService = {
  /** Connections the readiness pool currently holds (total, idle, waiting). */
  poolState(): { total: number; idle: number; waiting: number } {
    return pool === null
      ? { total: 0, idle: 0, waiting: 0 }
      : { total: pool.totalCount, idle: pool.idleCount, waiting: pool.waitingCount }
  },

  /**
   * `ready` when the ping succeeds within `timeoutMs`; `unavailable` when it
   * fails or is still pending at the bound. Never throws.
   */
  async check(ping: Ping = defaultPing, timeoutMs: number = env.READINESS_DB_TIMEOUT_MS): Promise<ReadinessStatus> {
    if (inflight === null) {
      const started: Promise<boolean> = pingSucceeds(ping).finally(() => {
        if (inflight === started) inflight = null
      })
      inflight = started
    }
    const shared = inflight
    const ready = await raceTimeout(shared, timeoutMs)
    // Past its deadline the ping no longer speaks for the database: free the
    // slot so the next probe dials a fresh one.
    if (!ready && inflight === shared) inflight = null
    return ready ? { status: "ready" } : { status: "unavailable" }
  },
}
