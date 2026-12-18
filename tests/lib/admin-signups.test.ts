// tests/lib/admin-signups.test.ts
// The sign-up trend buckets by the app-zone (Europe/Paris) day, the day the
// accounts table shows, whatever zone the server runs in.
import { test } from "node:test"
import assert from "node:assert/strict"

import { appDayKey, bucketSignups } from "@/lib/admin/signups"

const NOW = new Date(Date.UTC(2026, 11, 17, 12, 0, 0))

test("a 23:30Z sign-up sits under the next Paris day, not the UTC day", () => {
  const lateEvening = new Date(Date.UTC(2026, 11, 11, 23, 30, 0)) // 12 Dec 00:30 in Paris
  assert.equal(appDayKey(lateEvening), "2026-12-12")
  const days = bucketSignups([lateEvening], NOW, 30)
  assert.equal(days.find((d) => d.date === "2026-12-12")?.count, 1)
  assert.equal(days.find((d) => d.date === "2026-12-11")?.count, 0)
})

test("the window is `days` consecutive days ending today, oldest first, gaps filled", () => {
  const days = bucketSignups([], NOW, 30)
  assert.equal(days.length, 30)
  assert.equal(days[29].date, "2026-12-17")
  assert.equal(days[0].date, "2026-11-18")
  assert.ok(days.every((d) => d.count === 0))
})

test("today's sign-ups are counted, older-than-window ones are not", () => {
  const today = new Date(Date.UTC(2026, 11, 17, 8, 0, 0))
  const old = new Date(Date.UTC(2026, 10, 1, 8, 0, 0))
  const days = bucketSignups([today, today, old], NOW, 30)
  assert.equal(days[29].count, 2)
  assert.equal(days.reduce((n, d) => n + d.count, 0), 2)
})

test("the window crosses a DST change without a missing or doubled day", () => {
  const now = new Date(Date.UTC(2026, 10, 2, 12, 0, 0)) // after the 25 Oct fall-back
  const keys = bucketSignups([], now, 30).map((d) => d.date)
  assert.equal(new Set(keys).size, 30)
  assert.ok(keys.includes("2026-10-25") && keys.includes("2026-10-26"))
})
