// GET /api/livez answers 200 with the database unreachable: it touches no dependency.
import { test } from "node:test"
import assert from "node:assert/strict"

import { closedPort, setProbeBootEnv } from "@/lib/testing/probe-env"

test("livez returns 200 with DATABASE_URL pointing at a closed port", async () => {
  setProbeBootEnv(await closedPort(), 500)
  const { GET } = await import("./route")

  const started = performance.now()
  const response = GET()
  const elapsedMs = performance.now() - started

  assert.equal(response.status, 200)
  assert.deepEqual(await response.json(), { status: "ok" })
  assert.ok(elapsedMs < 1_000, `livez took ${elapsedMs}ms: it must not wait on anything`)
})
