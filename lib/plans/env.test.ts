import { test } from "node:test"
import assert from "node:assert/strict"

import {
  BNF_PLANS_ENV,
  PLAN_NAMES,
  QUOTA_UNITS,
  assertBootBnfPlans,
  parseBnfPlans,
  type BnfPlans,
} from "@/lib/plans/env"

type Quota = BnfPlans["trial"]["quotas"]["tokens"]
const q = (limit: number | null, period: Quota["period"], ceiling: number | null = limit): Quota => ({
  limit,
  ceiling,
  period,
})

// TRIAL: sourced — ai-memories research/demo-quota-sizing.md §7 (recommended
// demo quotas) and plan/decisions.md #9 (tokens = input + output: 25M + 200k)
// and #11 (read-only 30 days); trial length 1 month = 30 days.
const TRIAL: BnfPlans["trial"] = {
  quotas: {
    tokens: q(25_200_000, "month"),
    agentTurns: q(25, "month"),
    pagesIndexed: q(100_000, "total"),
    paidOcrPages: q(1_000, "total"),
    visionPages: q(1_500, "total"),
    projects: q(3, "total"),
    notes: q(5, "total"),
    docsPerCorpus: q(1_500, "total"),
  },
  durationDays: 30,
  readOnlyDays: 30,
  agentModels: ["standard-model"],
}

// Trial ceiling equals limit: the trial stops at its limit.

// PAID and PILOT: pending Q-001 (implement/QUESTIONS.md) — the recommended
// defaults, NOT confirmed values. Test fixtures only; no config carries them.
// Ceilings: the approved 3x included for pages, paid OCR and tokens.
const PAID: BnfPlans["paid"] = {
  quotas: {
    tokens: q(250_000_000, "month", 750_000_000),
    agentTurns: q(null, "month"),
    pagesIndexed: q(1_000_000, "total", 3_000_000),
    paidOcrPages: q(100_000, "year", 300_000),
    visionPages: q(null, "month"),
    projects: q(null, "total"),
    notes: q(null, "total"),
    docsPerCorpus: q(null, "total"),
  },
  durationDays: null,
  readOnlyDays: 30,
  agentModels: ["standard-model", "premium-model"],
}
const PILOT: BnfPlans["pilot"] = { ...PAID }

const PLANS: BnfPlans = { trial: TRIAL, pilot: PILOT, paid: PAID }

/** A mutable deep copy the tests damage on purpose. */
type Loose = { [key: string]: unknown }
type Draft = { [plan: string]: Loose & { quotas: { [unit: string]: Loose } } }
const clone = (): Draft => JSON.parse(JSON.stringify(PLANS)) as Draft
const env = (value: unknown): Record<string, string> => ({ [BNF_PLANS_ENV]: JSON.stringify(value) })

test("the full fixture parses and round-trips", () => {
  assert.deepEqual(parseBnfPlans(env(PLANS)), PLANS)
})

test("the variable absent, blank or not JSON is refused naming it", () => {
  assert.throws(() => parseBnfPlans({}), /BNF_PLANS is not set/)
  assert.throws(() => parseBnfPlans({ BNF_PLANS: "  " }), /BNF_PLANS is not set/)
  assert.throws(() => parseBnfPlans({ BNF_PLANS: "{nope" }), /BNF_PLANS is not valid JSON/)
})

for (const plan of PLAN_NAMES) {
  test(`${plan}: a missing plan-level key is refused, naming the path`, () => {
    for (const key of ["quotas", "durationDays", "readOnlyDays", "agentModels"]) {
      const c = clone()
      delete c[plan][key]
      assert.throws(() => parseBnfPlans(env(c)), new RegExp(`${plan}\\.${key}:`), `${plan}.${key}`)
    }
  })

  test(`${plan}: a missing unit, limit or period is refused, naming the path`, () => {
    for (const unit of QUOTA_UNITS) {
      let c = clone()
      delete c[plan].quotas[unit]
      assert.throws(() => parseBnfPlans(env(c)), new RegExp(`${plan}\\.quotas\\.${unit}:`), unit)
      for (const field of ["limit", "ceiling", "period"]) {
        c = clone()
        delete c[plan].quotas[unit][field]
        assert.throws(
          () => parseBnfPlans(env(c)),
          new RegExp(`${plan}\\.quotas\\.${unit}\\.${field}:`),
          `${unit}.${field}`,
        )
      }
    }
  })

  test(`${plan}: unknown keys are refused, naming them`, () => {
    let c = clone()
    c[plan].surprise = 1
    assert.throws(() => parseBnfPlans(env(c)), new RegExp(`${plan}: .*\\[surprise\\]`))
    c = clone()
    c[plan].quotas.surprise = q(1, "month")
    assert.throws(() => parseBnfPlans(env(c)), new RegExp(`${plan}\\.quotas: .*\\[surprise\\]`))
    c = clone()
    c[plan].quotas.notes.surprise = 1
    assert.throws(() => parseBnfPlans(env(c)), new RegExp(`${plan}\\.quotas\\.notes: .*\\[surprise\\]`))
  })

  test(`${plan}: a wrong period, a bad limit or an empty model list is refused`, () => {
    let c = clone()
    c[plan].quotas.notes.period = "week"
    assert.throws(() => parseBnfPlans(env(c)), new RegExp(`${plan}\\.quotas\\.notes\\.period`))
    for (const bad of [0, -1, 1.5, "10"]) {
      c = clone()
      c[plan].quotas.notes.limit = bad
      assert.throws(() => parseBnfPlans(env(c)), new RegExp(`${plan}\\.quotas\\.notes\\.limit`), String(bad))
    }
    c = clone()
    c[plan].agentModels = []
    assert.throws(() => parseBnfPlans(env(c)), new RegExp(`${plan}\\.agentModels`))
    c = clone()
    c[plan].readOnlyDays = null
    assert.throws(() => parseBnfPlans(env(c)), new RegExp(`${plan}\\.readOnlyDays`))
  })

  test(`${plan}: null limit and null durationDays are accepted`, () => {
    const c = clone()
    for (const unit of QUOTA_UNITS) {
      c[plan].quotas[unit].limit = null
      c[plan].quotas[unit].ceiling = null
    }
    c[plan].durationDays = null
    const parsed = parseBnfPlans(env(c))
    assert.equal(parsed[plan].durationDays, null)
    assert.equal(parsed[plan].quotas.tokens.limit, null)
  })
}

for (const plan of PLAN_NAMES) {
  test(`${plan}: ceiling rules — >= limit, null when limit is null, equal allowed`, () => {
    let c = clone()
    c[plan].quotas.notes = { limit: 10, ceiling: 9, period: "total" }
    assert.throws(() => parseBnfPlans(env(c)), new RegExp(`${plan}\\.quotas\\.notes\\.ceiling: must be >= limit`))
    c = clone()
    c[plan].quotas.notes = { limit: null, ceiling: 10, period: "total" }
    assert.throws(() => parseBnfPlans(env(c)), new RegExp(`${plan}\\.quotas\\.notes\\.ceiling: must be null`))
    c = clone()
    c[plan].quotas.notes = { limit: 10, ceiling: 10, period: "total" }
    assert.doesNotThrow(() => parseBnfPlans(env(c)))
    c = clone()
    c[plan].quotas.notes = { limit: 10, ceiling: null, period: "total" }
    assert.doesNotThrow(() => parseBnfPlans(env(c)))
    c = clone()
    c[plan].quotas.notes = { limit: 10, ceiling: 0, period: "total" }
    assert.throws(() => parseBnfPlans(env(c)), new RegExp(`${plan}\\.quotas\\.notes\\.ceiling`))
  })
}

test("a missing plan is refused, naming it; an unknown plan too", () => {
  for (const plan of PLAN_NAMES) {
    const c = clone()
    delete c[plan]
    assert.throws(() => parseBnfPlans(env(c)), new RegExp(`${plan}:`))
  }
  const c = clone()
  c.gold = c.paid
  assert.throws(() => parseBnfPlans(env(c)), /\[gold\]/)
})

test("every problem is named in one error, not just the first", () => {
  const c = clone()
  delete c.trial.quotas.notes
  delete c.paid.readOnlyDays
  assert.throws(() => parseBnfPlans(env(c)), /trial\.quotas\.notes:.*paid\.readOnlyDays:/)
})

test("assertBootBnfPlans refuses a missing or invalid variable and accepts a valid one", () => {
  assert.throws(() => assertBootBnfPlans({}), /BNF_PLANS is not set/)
  const c = clone()
  delete c.pilot.quotas.projects
  assert.throws(() => assertBootBnfPlans(env(c)), /pilot\.quotas\.projects/)
  assert.doesNotThrow(() => assertBootBnfPlans(env(PLANS)))
})
