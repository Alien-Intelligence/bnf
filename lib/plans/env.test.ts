import { test } from "node:test"
import assert from "node:assert/strict"

import {
  BNF_PLANS_ENV,
  PLAN_NAMES,
  QUOTA_KEYS,
  QUOTA_KEY_FOR_UNIT,
  UnknownPlanError,
  UnknownQuotaKeyError,
  assertBootBnfPlans,
  parseBnfPlans,
  planQuota,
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
    agent_turns: q(25, "month"),
    pages_indexed: q(100_000, "total"),
    ocr_pages: q(1_000, "total"),
    vision_pages: q(1_500, "total"),
    projects: q(3, "total"),
    notes: q(5, "total"),
    docs_per_corpus: q(1_500, "total"),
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
    agent_turns: q(null, "month"),
    pages_indexed: q(1_000_000, "total", 3_000_000),
    ocr_pages: q(100_000, "year", 300_000),
    vision_pages: q(null, "month"),
    projects: q(null, "total"),
    notes: q(null, "total"),
    docs_per_corpus: q(null, "total"),
  },
  durationDays: null,
  readOnlyDays: 30,
  agentModels: ["standard-model", "premium-model"],
}
const PILOT: BnfPlans["pilot"] = { ...PAID }

const PLANS: BnfPlans = { trial: TRIAL, pilot: PILOT, paid: PAID }

/** A mutable deep copy the tests damage on purpose. */
type Loose = { [key: string]: unknown }
type Draft = { [plan: string]: Loose & { quotas: { [key: string]: Loose } } }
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

  test(`${plan}: a missing key, limit or period is refused, naming the path`, () => {
    for (const key of QUOTA_KEYS) {
      let c = clone()
      delete c[plan].quotas[key]
      assert.throws(() => parseBnfPlans(env(c)), new RegExp(`${plan}\\.quotas\\.${key}:`), key)
      for (const field of ["limit", "ceiling", "period"]) {
        c = clone()
        delete c[plan].quotas[key][field]
        assert.throws(
          () => parseBnfPlans(env(c)),
          new RegExp(`${plan}\\.quotas\\.${key}\\.${field}:`),
          `${key}.${field}`,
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
    for (const bad of [-1, 1.5, "10"]) {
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
    for (const key of QUOTA_KEYS) {
      c[plan].quotas[key].limit = null
      c[plan].quotas[key].ceiling = null
    }
    c[plan].durationDays = null
    const parsed = parseBnfPlans(env(c))
    assert.equal(parsed[plan].durationDays, null)
    assert.equal(parsed[plan].quotas.tokens.limit, null)
  })
}

for (const plan of PLAN_NAMES) {
  test(`${plan}: ceiling rules — >= limit, null exactly when limit is null, equal allowed`, () => {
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
    assert.throws(
      () => parseBnfPlans(env(c)),
      new RegExp(`BNF_PLANS.*${plan}\\.quotas\\.notes\\.ceiling: must not be null when limit is 10`),
    )
    c = clone()
    c[plan].quotas.notes = { limit: 0, ceiling: null, period: "total" }
    assert.throws(() => parseBnfPlans(env(c)), new RegExp(`${plan}\\.quotas\\.notes\\.ceiling: must not be null`))
    c = clone()
    c[plan].quotas.notes = { limit: null, ceiling: null, period: "total" }
    assert.doesNotThrow(() => parseBnfPlans(env(c)))
    c = clone()
    c[plan].quotas.notes = { limit: 10, ceiling: 0, period: "total" }
    assert.throws(() => parseBnfPlans(env(c)), new RegExp(`${plan}\\.quotas\\.notes\\.ceiling: must be >= limit`))
    c = clone()
    c[plan].quotas.notes = { limit: 10, ceiling: -1, period: "total" }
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

for (const plan of PLAN_NAMES) {
  test(`${plan}: 0 is a valid limit and ceiling (none allowed), distinct from null`, () => {
    const c = clone()
    c[plan].quotas.vision_pages = { limit: 0, ceiling: 0, period: "month" }
    const parsed = parseBnfPlans(env(c))
    assert.equal(parsed[plan].quotas.vision_pages.limit, 0)
    assert.equal(parsed[plan].quotas.vision_pages.ceiling, 0)
    assert.equal(planQuota(plan, "vision_pages", parsed).limit, 0)
  })

  test(`${plan}: pages_indexed refuses every period but total, naming the key`, () => {
    for (const period of ["month", "year"]) {
      const c = clone()
      c[plan].quotas.pages_indexed.period = period
      assert.throws(
        () => parseBnfPlans(env(c)),
        new RegExp(`BNF_PLANS.*${plan}\\.quotas\\.pages_indexed\\.period: must be "total"`),
        period,
      )
      assert.throws(() => assertBootBnfPlans(env(c)), /pages_indexed\.period/)
    }
  })

  test(`${plan}: the pre-WP10.2 camelCase quota keys are refused`, () => {
    const c = clone()
    c[plan].quotas.paidOcrPages = c[plan].quotas.ocr_pages
    delete c[plan].quotas.ocr_pages
    assert.throws(() => parseBnfPlans(env(c)), new RegExp(`${plan}\\.quotas: .*\\[paidOcrPages\\]`))
    assert.throws(() => parseBnfPlans(env(c)), new RegExp(`${plan}\\.quotas\\.ocr_pages:`))
  })
}

test("planQuota returns { limit, ceiling, period } for every plan and every key", () => {
  for (const plan of PLAN_NAMES) {
    for (const key of QUOTA_KEYS) {
      const { limit, ceiling, period } = PLANS[plan].quotas[key]
      assert.deepEqual(planQuota(plan, key, PLANS), { limit, ceiling, period }, `${plan}.${key}`)
    }
  }
  assert.deepEqual(planQuota("paid", "tokens", PLANS), { limit: 250_000_000, ceiling: 750_000_000, period: "month" })
  assert.deepEqual(planQuota("paid", "notes", PLANS), { limit: null, ceiling: null, period: "total" })
  assert.deepEqual(Object.keys(planQuota("trial", "tokens", PLANS)).sort(), ["ceiling", "limit", "period"])
})

test("planQuota reads the process BNF_PLANS when no plans are passed", () => {
  const before = process.env[BNF_PLANS_ENV]
  process.env[BNF_PLANS_ENV] = JSON.stringify(PLANS)
  try {
    assert.deepEqual(planQuota("trial", "agent_turns"), { limit: 25, ceiling: 25, period: "month" })
  } finally {
    if (before === undefined) delete process.env[BNF_PLANS_ENV]
    else process.env[BNF_PLANS_ENV] = before
  }
})

test("QUOTA_KEY_FOR_UNIT maps every meter unit to its quota key", () => {
  assert.deepEqual(QUOTA_KEY_FOR_UNIT, {
    input_tokens: "tokens",
    output_tokens: "tokens",
    agent_turns: "agent_turns",
    pages_indexed: "pages_indexed",
    ocr_pages: "ocr_pages",
    vision_pages: "vision_pages",
  })
  for (const key of Object.values(QUOTA_KEY_FOR_UNIT)) assert.ok(QUOTA_KEYS.includes(key), key)
})

test("the quota keys are exactly the eight snake_case keys of the spec", () => {
  assert.deepEqual(
    [...QUOTA_KEYS],
    ["tokens", "agent_turns", "pages_indexed", "ocr_pages", "vision_pages", "projects", "notes", "docs_per_corpus"],
  )
})

const issues = (value: unknown): string => {
  try {
    parseBnfPlans(env(value))
  } catch (err) {
    return err instanceof Error ? err.message : String(err)
  }
  assert.fail("expected the plans to be refused")
}

for (const plan of PLAN_NAMES) {
  test(`${plan}: durationDays and readOnlyDays are positive integers`, () => {
    for (const bad of [0, -1, 1.5, "30"]) {
      let c = clone()
      c[plan].durationDays = bad
      assert.match(issues(c), new RegExp(`${plan}\\.durationDays:`), `durationDays ${String(bad)}`)
      c = clone()
      c[plan].readOnlyDays = bad
      assert.match(issues(c), new RegExp(`${plan}\\.readOnlyDays:`), `readOnlyDays ${String(bad)}`)
    }
  })

  test(`${plan}: agentModels refuses empty, blank and duplicate ids`, () => {
    for (const bad of [[""], ["  "], ["a", ""], ["a", "a"], [1]]) {
      const c = clone()
      c[plan].agentModels = bad
      assert.match(issues(c), new RegExp(`${plan}\\.agentModels`), JSON.stringify(bad))
    }
  })

  test(`${plan}: the ceiling is checked by its own range rules, not only by the pairing`, () => {
    const quota = (limit: unknown, ceiling: unknown): string => {
      const c = clone()
      c[plan].quotas.notes = { limit, ceiling, period: "total" }
      return issues(c)
    }
    const at = new RegExp(`${plan}\\.quotas\\.notes\\.ceiling: `)
    // The range rules must speak on their own: the pairing / >= rules would
    // otherwise hide a removed range rule (a negative ceiling with a null
    // limit is also "must be null"; 1.5 passes ">= 1").
    assert.match(quota(null, -1), new RegExp(`${at.source}Too small`))
    assert.match(quota(null, 1.5), new RegExp(`${at.source}Invalid input: expected int`))
    assert.match(quota(1, 1.5), new RegExp(`${at.source}Invalid input: expected int`))
    assert.doesNotMatch(quota(1, 1.5), /must be >= limit/)
    assert.match(quota(-1, -1), new RegExp(`${plan}\\.quotas\\.notes\\.limit: `))
    assert.match(quota(-1, -1), at)
    assert.match(quota(10, "10"), new RegExp(`${at.source}Invalid input: expected number`))
    assert.match(quota("10", 10), new RegExp(`${plan}\\.quotas\\.notes\\.limit: `))
    assert.match(quota(2 ** 53, 2 ** 53), at)
    assert.match(quota(2 ** 53, 2 ** 53), new RegExp(`${plan}\\.quotas\\.notes\\.limit: `))
    assert.match(quota(Number.MAX_SAFE_INTEGER, 2 ** 53 + 2), at)
  })
}

test("a top level that is not an object is refused naming BNF_PLANS", () => {
  for (const bad of [[], null, "x", 5, true]) {
    assert.match(issues(bad), /BNF_PLANS is invalid/, JSON.stringify(bad))
  }
})

test("planQuota throws a typed error naming the plan and key for an unknown plan or key", () => {
  assert.throws(
    () => planQuota("gold" as never, "tokens", PLANS),
    (err: unknown) => err instanceof UnknownPlanError && /"gold"/.test(err.message),
  )
  assert.throws(
    () => planQuota("trial", "projectz" as never, PLANS),
    (err: unknown) => err instanceof UnknownQuotaKeyError && /"projectz"/.test(err.message) && /"trial"/.test(err.message),
  )
  for (const inherited of ["constructor", "toString", "__proto__"]) {
    assert.throws(() => planQuota(inherited as never, "tokens", PLANS), UnknownPlanError, inherited)
    assert.throws(() => planQuota("trial", inherited as never, PLANS), UnknownQuotaKeyError, inherited)
  }
})
