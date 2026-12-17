// lib/env.ts boot schema — the BnF Presentation base is required exactly when
// the broker is configured: the broker path resolves Gallica documents from
// their manifest, which lives on the Presentation API, so a broker without it
// must refuse to boot instead of failing every resolution at runtime.
import { test } from "node:test"
import assert from "node:assert/strict"

import { bootEnvSchema, READINESS_DB_TIMEOUT_MS_CEILING } from "@/lib/env"

/** The required vars only — no broker, no MCP, no SSO. */
const validBase = {
  DATABASE_URL: "postgresql://user:pass@localhost:5432/db",
  BETTER_AUTH_SECRET: "x".repeat(32),
  BETTER_AUTH_URL: "http://localhost:3000",
  ANTHROPIC_API_KEY: "test-key",
  APP_URL: "http://localhost:3000",
  BNF_API_BASE_URL: "https://openapiproext.bnf.fr",
  BNF_BILLING: JSON.stringify({
    pushEnabled: false,
    platformApiUrl: "https://api.example.test",
    pushStartHourUtc: 3,
    requestTimeoutMs: 30000,
  }),
  READINESS_DB_TIMEOUT_MS: "2000",
}
const PRESENTATION = "https://openapiproext.bnf.fr/presentation/iiif/gallica/1.0.0"

test("a broker without the Presentation base refuses to boot, naming the variable", () => {
  const parsed = bootEnvSchema.safeParse({ ...validBase, BNF_BROKER_URL: "http://b:8792" })
  assert.equal(parsed.success, false)
  const issue = parsed.error?.issues.find((i) => i.path.join(".") === "BNF_IIIF_PRESENTATION_BASE_URL")
  assert.ok(issue, `an issue on BNF_IIIF_PRESENTATION_BASE_URL, got ${JSON.stringify(parsed.error?.issues)}`)
  assert.match(issue.message, /required when BNF_BROKER_URL is set/)
})

test("a broker with the Presentation base boots", () => {
  const parsed = bootEnvSchema.safeParse({
    ...validBase,
    BNF_BROKER_URL: "http://b:8792",
    BNF_IIIF_PRESENTATION_BASE_URL: PRESENTATION,
  })
  assert.equal(parsed.success, true, JSON.stringify(parsed.error?.issues))
})

test("no broker, no Presentation base: boots (the dev path resolves via the ungated hosts)", () => {
  assert.equal(bootEnvSchema.safeParse(validBase).success, true)
})

test("a malformed Presentation base is refused even without a broker", () => {
  assert.equal(bootEnvSchema.safeParse({ ...validBase, BNF_IIIF_PRESENTATION_BASE_URL: "not a url" }).success, false)
})

// ---------------------------------------------------------------------------
// BNF_BILLING + PLATFORM_USAGE_REPORT_TOKEN (WP16.6)
// ---------------------------------------------------------------------------

const billing = {
  pushEnabled: false,
  platformApiUrl: "https://api.example.test",
  pushStartHourUtc: 3,
  requestTimeoutMs: 30000,
}

/** Issues' messages and paths of a failed parse, for naming assertions. */
function issueText(source: Record<string, unknown>): string {
  const parsed = bootEnvSchema.safeParse(source)
  assert.equal(parsed.success, false, "expected the boot to be refused")
  return parsed.error.issues.map((i) => `${i.path.join(".")} ${i.message}`).join(" | ")
}

test("without BNF_BILLING the boot is refused, naming it", () => {
  const { BNF_BILLING: _omitted, ...without } = validBase
  assert.match(issueText(without), /BNF_BILLING/)
})

test("BNF_BILLING that is not JSON is refused, naming it", () => {
  assert.match(issueText({ ...validBase, BNF_BILLING: "{nope" }), /BNF_BILLING is not valid JSON/)
})

for (const key of Object.keys(billing) as (keyof typeof billing)[]) {
  test(`BNF_BILLING without ${key} is refused, naming the key`, () => {
    const { [key]: _omitted, ...rest } = billing
    assert.match(issueText({ ...validBase, BNF_BILLING: JSON.stringify(rest) }), new RegExp(`BNF_BILLING\\.${key}`))
  })
}

test("BNF_BILLING with an unknown key is refused", () => {
  assert.match(
    issueText({ ...validBase, BNF_BILLING: JSON.stringify({ ...billing, surprise: 1 }) }),
    /BNF_BILLING\.\(root\)/,
  )
})

test("BNF_BILLING values out of range are refused", () => {
  const bad = [
    { platformApiUrl: "http://api.example.test" },
    { platformApiUrl: "not a url" },
    { pushStartHourUtc: 24 },
    { pushStartHourUtc: -1 },
    { pushStartHourUtc: 2.5 },
    { requestTimeoutMs: 0 },
    { requestTimeoutMs: 120001 },
    { pushEnabled: "true" },
  ]
  for (const override of bad) {
    const [key] = Object.keys(override)
    assert.match(
      issueText({ ...validBase, BNF_BILLING: JSON.stringify({ ...billing, ...override }) }),
      new RegExp(`BNF_BILLING\\.${key}`),
      JSON.stringify(override),
    )
  }
})

test("push disabled and no token: boots, with the parsed billing config", () => {
  const parsed = bootEnvSchema.safeParse(validBase)
  assert.equal(parsed.success, true, JSON.stringify(parsed.error?.issues))
  assert.deepEqual(parsed.data?.BNF_BILLING, billing)
})

const pushOn = { ...validBase, BNF_BILLING: JSON.stringify({ ...billing, pushEnabled: true }) }

test("push enabled and no token: refused, naming PLATFORM_USAGE_REPORT_TOKEN", () => {
  assert.match(issueText(pushOn), /PLATFORM_USAGE_REPORT_TOKEN is required/)
})

test("push enabled and an empty token: refused, naming PLATFORM_USAGE_REPORT_TOKEN", () => {
  assert.match(issueText({ ...pushOn, PLATFORM_USAGE_REPORT_TOKEN: "  " }), /PLATFORM_USAGE_REPORT_TOKEN/)
})

test("push enabled and a token: boots", () => {
  const parsed = bootEnvSchema.safeParse({ ...pushOn, PLATFORM_USAGE_REPORT_TOKEN: "tok-secret-value" })
  assert.equal(parsed.success, true, JSON.stringify(parsed.error?.issues))
})

test("a refusal never echoes the token", () => {
  const text = issueText({ ...pushOn, BNF_BILLING: "{nope", PLATFORM_USAGE_REPORT_TOKEN: "tok-secret-value" })
  assert.doesNotMatch(text, /tok-secret-value/)
})

test("READINESS_DB_TIMEOUT_MS is required: no default bound on the DB ping", () => {
  const { READINESS_DB_TIMEOUT_MS: _omitted, ...withoutTimeout } = validBase
  const parsed = bootEnvSchema.safeParse(withoutTimeout)
  assert.equal(parsed.success, false)
  assert.ok(parsed.error?.issues.some((i) => i.path.join(".") === "READINESS_DB_TIMEOUT_MS"))
})

test("READINESS_DB_TIMEOUT_MS parses to a number and rejects empty, zero, non-numeric and over-ceiling", () => {
  const parsed = bootEnvSchema.safeParse(validBase)
  assert.equal(parsed.data?.READINESS_DB_TIMEOUT_MS, 2000)
  for (const bad of ["", "0", "abc", "2s", "-5", "1.5", String(READINESS_DB_TIMEOUT_MS_CEILING + 1)]) {
    const result = bootEnvSchema.safeParse({ ...validBase, READINESS_DB_TIMEOUT_MS: bad })
    assert.equal(result.success, false, `"${bad}" must be refused`)
  }
})
