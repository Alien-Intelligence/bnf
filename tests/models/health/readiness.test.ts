// tests/models/health/readiness.test.ts
// ReadinessService: ready on a successful ping, unavailable on a failed or
// overdue one, one shared ping for concurrent probes, and a fresh ping after a hung one.
import { after, before, test } from "node:test"
import assert from "node:assert/strict"

import { closedPort, setProbeBootEnv } from "@/lib/testing/probe-env"

type Service = typeof import("@/models/health/readiness").ReadinessService
let ReadinessService: Service
let disconnect: () => Promise<void>

before(async () => {
  setProbeBootEnv(await closedPort(), 500)
  const { prisma } = await import("@/lib/db")
  disconnect = () => prisma.$disconnect()
  ;({ ReadinessService } = await import("@/models/health/readiness"))
})

after(async () => {
  await disconnect()
})

test("a ping that succeeds is ready", async () => {
  assert.deepEqual(await ReadinessService.check(async () => 1, 200), { status: "ready" })
})

test("a ping that rejects is unavailable", async () => {
  const failing = async () => {
    throw new Error("connection refused")
  }
  assert.deepEqual(await ReadinessService.check(failing, 200), { status: "unavailable" })
})

test("a ping still pending at the bound is unavailable, at the bound", async () => {
  let release: () => void = () => undefined
  const hung = () => new Promise<void>((resolve) => (release = resolve))
  const started = performance.now()
  const result = await ReadinessService.check(hung, 100)
  const elapsedMs = performance.now() - started
  release()
  assert.deepEqual(result, { status: "unavailable" })
  assert.ok(elapsedMs >= 90 && elapsedMs < 600, `answered after ${elapsedMs}ms for a 100ms bound`)
})

test("concurrent probes share one in-flight ping", async () => {
  let calls = 0
  let release: () => void = () => undefined
  const ping = () => {
    calls += 1
    return new Promise<void>((resolve) => (release = resolve))
  }
  const probes = Promise.all([ReadinessService.check(ping, 1_000), ReadinessService.check(ping, 1_000)])
  release()
  assert.deepEqual(await probes, [{ status: "ready" }, { status: "ready" }])
  assert.equal(calls, 1)
})

test("a ping that hung past the deadline does not pin the next probe: it gets a fresh ping", async () => {
  let calls = 0
  const never = () => {
    calls += 1
    return new Promise<never>(() => undefined)
  }
  const fresh = async () => {
    calls += 1
    return 1
  }
  assert.deepEqual(await ReadinessService.check(never, 50), { status: "unavailable" })
  assert.deepEqual(await ReadinessService.check(fresh, 500), { status: "ready" })
  assert.equal(calls, 2, "the second probe must start its own ping, not wait on the stuck one")
})
