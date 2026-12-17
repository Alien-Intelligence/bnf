// models/health/readiness.ts
// The readiness verdict: can this process reach its database right now?
//
// One `SELECT 1`, bounded by a wall-clock timeout (CLAUDE_ERROR_PATTERNS §14:
// every external await has a timeout). Prisma cannot cancel a query, so the
// bound is a race: past it the verdict is "not ready" while the ping settles
// on its own under the pool's connection/statement timeouts (lib/db.ts).
// Concurrent probes share ONE in-flight ping, so a hung database costs one
// pooled connection, not one per probe.
import "server-only"

import { prisma } from "@/lib/db"
import { env } from "@/lib/env"
import type { ReadinessStatus } from "./schema"

type Ping = () => Promise<unknown>

const defaultPing: Ping = () => prisma.$queryRaw`SELECT 1`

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
  /**
   * `ready` when the ping succeeds within `timeoutMs`; `unavailable` when it
   * fails or is still pending at the bound. Never throws.
   */
  async check(ping: Ping = defaultPing, timeoutMs: number = env.READINESS_DB_TIMEOUT_MS): Promise<ReadinessStatus> {
    if (inflight === null) {
      inflight = pingSucceeds(ping).finally(() => {
        inflight = null
      })
    }
    const ready = await raceTimeout(inflight, timeoutMs)
    return ready ? { status: "ready" } : { status: "unavailable" }
  },
}
