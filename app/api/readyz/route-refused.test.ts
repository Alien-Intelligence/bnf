// GET /api/readyz with DATABASE_URL on a closed port: refused connection → 503, fast.
import { after, before, test } from "node:test"
import assert from "node:assert/strict"

import { closedPort, setProbeBootEnv } from "@/lib/testing/probe-env"

const TIMEOUT_MS = 2_000

let disconnect: () => Promise<void>
let GET: () => Promise<Response>

before(async () => {
  setProbeBootEnv(await closedPort(), TIMEOUT_MS)
  const { prisma } = await import("@/lib/db")
  disconnect = () => prisma.$disconnect()
  ;({ GET } = await import("./route"))
})

after(async () => {
  await disconnect()
})

test("readyz returns 503 within its timeout when the database port is closed", async () => {
  const started = performance.now()
  const response = await GET()
  const elapsedMs = performance.now() - started

  assert.equal(response.status, 503)
  assert.deepEqual(await response.json(), { status: "unavailable" })
  assert.ok(elapsedMs < TIMEOUT_MS, `answered after ${elapsedMs}ms, past the ${TIMEOUT_MS}ms bound`)
})
