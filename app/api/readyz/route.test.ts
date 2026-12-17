// GET /api/readyz with a database that accepts connections and never answers:
// the route must give up at READINESS_DB_TIMEOUT_MS, not at the pool's 10 s.
import { after, before, test } from "node:test"
import assert from "node:assert/strict"

import { setProbeBootEnv, silentServer } from "@/lib/testing/probe-env"

const TIMEOUT_MS = 500
/** Slack over the bound for the event loop and the response, far under the pool's 10 s. */
const SLACK_MS = 1_000

let hungDb: Awaited<ReturnType<typeof silentServer>>
let disconnect: () => Promise<void>
let GET: () => Promise<Response>

before(async () => {
  hungDb = await silentServer()
  setProbeBootEnv(hungDb.port, TIMEOUT_MS)
  const { prisma } = await import("@/lib/db")
  disconnect = () => prisma.$disconnect()
  ;({ GET } = await import("./route"))
})

after(async () => {
  await hungDb.close()
  await disconnect()
})

test("readyz returns 503 within its timeout when the database never answers", async () => {
  const started = performance.now()
  const response = await GET()
  const elapsedMs = performance.now() - started

  assert.equal(response.status, 503)
  assert.deepEqual(await response.json(), { status: "unavailable" })
  assert.ok(elapsedMs >= TIMEOUT_MS - 50, `answered after ${elapsedMs}ms, before the ${TIMEOUT_MS}ms bound`)
  assert.ok(elapsedMs < TIMEOUT_MS + SLACK_MS, `answered after ${elapsedMs}ms, past the ${TIMEOUT_MS}ms bound`)
})
