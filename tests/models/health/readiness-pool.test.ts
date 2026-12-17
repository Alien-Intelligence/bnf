// tests/models/health/readiness-pool.test.ts
// The DEFAULT ping (the real single-connection pg pool, no stub) against a
// database that accepts connections and never answers: a client that timed out
// must leave the pool, so the next probe dials a NEW connection instead of
// reusing, or queueing behind, the stuck one.
import { after, before, test } from "node:test"
import assert from "node:assert/strict"

import { setProbeBootEnv, silentServer } from "@/lib/testing/probe-env"

const TIMEOUT_MS = 300

let hungDb: Awaited<ReturnType<typeof silentServer>>
type Service = typeof import("@/models/health/readiness").ReadinessService
let ReadinessService: Service
let disconnect: () => Promise<void>

/** Polls until the pool holds no connection, or fails after `withinMs`. */
async function poolDrains(withinMs: number): Promise<boolean> {
  const deadline = performance.now() + withinMs
  while (performance.now() < deadline) {
    if (ReadinessService.poolState().total === 0) return true
    await new Promise((resolve) => setTimeout(resolve, 20))
  }
  return ReadinessService.poolState().total === 0
}

before(async () => {
  hungDb = await silentServer()
  setProbeBootEnv(hungDb.port, TIMEOUT_MS)
  const { prisma } = await import("@/lib/db")
  disconnect = () => prisma.$disconnect()
  ;({ ReadinessService } = await import("@/models/health/readiness"))
})

after(async () => {
  await hungDb.close()
  await disconnect()
})

test("a timed-out readiness client leaves the pool: the next check dials a new connection", async () => {
  assert.deepEqual(await ReadinessService.check(), { status: "unavailable" })
  assert.equal(hungDb.accepted(), 1, "the first check opened one connection")
  assert.ok(await poolDrains(2_000), `the timed-out client is still pooled: ${JSON.stringify(ReadinessService.poolState())}`)

  assert.deepEqual(await ReadinessService.check(), { status: "unavailable" })
  assert.equal(hungDb.accepted(), 2, "the second check must open its own connection, not reuse the stuck one")
  assert.ok(await poolDrains(2_000), `the second timed-out client is still pooled: ${JSON.stringify(ReadinessService.poolState())}`)
})
