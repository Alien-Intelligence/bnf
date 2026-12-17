import { z } from "zod"

// ---------------------------------------------------------------------------
// BNF_PLANS — the per-plan quotas, durations and model lists, as ONE strict
// JSON env var (house rule: a config family is one JSON object, every key
// required, boot fails naming the offending key path, no defaults).
//
// Pure module: no `server-only`, no read of process.env at import time, so it
// is testable without the boot env. The boot hook is `assertBootBnfPlans`.
// ---------------------------------------------------------------------------

/** The variable that carries the plans, as one JSON object. */
export const BNF_PLANS_ENV = "BNF_PLANS"

/** The plans an organisation can be on (models/organizations `plan`). */
export const PLAN_NAMES = ["trial", "pilot", "paid"] as const
export type PlanName = (typeof PLAN_NAMES)[number]

/**
 * The metered units. ONE list: the schema below, the usage meter (WP12) and
 * the quota enforcement (WP13) all read it. `tokens` is input plus output,
 * cache and sub-agent tokens included (decision #9).
 */
export const QUOTA_UNITS = [
  "tokens",
  "agentTurns",
  "pagesIndexed",
  "paidOcrPages",
  "visionPages",
  "projects",
  "notes",
  "docsPerCorpus",
] as const
export type QuotaUnit = (typeof QUOTA_UNITS)[number]

/** How a limit is counted: per calendar month, per year, or as a stock. */
export const QUOTA_PERIODS = ["month", "year", "total"] as const
export type QuotaPeriod = (typeof QUOTA_PERIODS)[number]

const quotaSchema = z
  .strictObject({
    // null = metered, no cap. Nullable deliberately, together with `ceiling`.
    limit: z.number().int().positive().nullable(),
    // The hard stop: usage past `limit` is overage (paid plans) up to here.
    // A plan that stops at its limit (trial) sets ceiling equal to limit.
    // Alert thresholds (80% of limit, the ceiling) are code, not config (WP13).
    ceiling: z.number().int().positive().nullable(),
    period: z.enum(QUOTA_PERIODS),
  })
  .superRefine((quota, ctx) => {
    if (quota.limit === null && quota.ceiling !== null) {
      ctx.addIssue({
        code: "custom",
        path: ["ceiling"],
        message: "must be null when limit is null (no cap, so no hard stop)",
      })
    }
    if (quota.limit !== null && quota.ceiling !== null && quota.ceiling < quota.limit) {
      ctx.addIssue({
        code: "custom",
        path: ["ceiling"],
        message: `must be >= limit (${quota.limit}), got ${quota.ceiling}`,
      })
    }
  })

const quotasShape = Object.fromEntries(QUOTA_UNITS.map((unit) => [unit, quotaSchema])) as Record<
  QuotaUnit,
  typeof quotaSchema
>

const planSchema = z.strictObject({
  quotas: z.strictObject(quotasShape),
  // null = the plan has no end in days (paid; pilot ends on a cutoff date).
  durationDays: z.number().int().positive().nullable(),
  readOnlyDays: z.number().int().positive(),
  agentModels: z.array(z.string().min(1)).min(1),
})

const plansShape = Object.fromEntries(PLAN_NAMES.map((name) => [name, planSchema])) as Record<
  PlanName,
  typeof planSchema
>

/** The JSON in BNF_PLANS: every key required, nothing else accepted. */
export const bnfPlansSchema = z.strictObject(plansShape)

export type BnfPlans = z.infer<typeof bnfPlansSchema>
export type PlanConfig = BnfPlans[PlanName]
export type QuotaConfig = PlanConfig["quotas"][QuotaUnit]

function plansError(detail: string): Error {
  return new Error(
    `Plans env not configured: ${BNF_PLANS_ENV} ${detail}. ` +
      `Set it to one JSON object with every plan and every quota (see .env.example) — ` +
      `in the chart it comes from config.plans.`,
  )
}

/**
 * Parse BNF_PLANS out of `source`. Pure: throws, naming every offending key
 * path, when the variable is absent, is not JSON, or a key is missing, unknown
 * or out of range.
 */
export function parseBnfPlans(source: Record<string, string | undefined>): BnfPlans {
  const raw = source[BNF_PLANS_ENV]
  if (raw === undefined || raw.trim() === "") throw plansError("is not set")
  let json: unknown
  try {
    json = JSON.parse(raw)
  } catch (err) {
    throw plansError(`is not valid JSON (${err instanceof Error ? err.message : String(err)})`)
  }
  const parsed = bnfPlansSchema.safeParse(json)
  if (!parsed.success) {
    const problems = parsed.error.issues
      .map((issue) => {
        const where = issue.path.length > 0 ? issue.path.join(".") : "(root)"
        const unknownKeys = issue.code === "unrecognized_keys" ? ` [${issue.keys.join(", ")}]` : ""
        return `${where}: ${issue.message}${unknownKeys}`
      })
      .join("; ")
    throw plansError(`is invalid — ${problems}`)
  }
  return parsed.data
}

let _bnfPlans: BnfPlans | null = null

/**
 * The validated plans, parsed once from process.env. Throws on first call if
 * BNF_PLANS is absent or invalid, naming the offending key path(s).
 */
export function requireBnfPlans(): BnfPlans {
  if (_bnfPlans === null) _bnfPlans = parseBnfPlans(process.env)
  return _bnfPlans
}

/**
 * The boot hook: a process that serves requests must hold valid plans.
 * Called from instrumentation.ts once the chart ships BNF_PLANS.
 */
export function assertBootBnfPlans(source: Record<string, string | undefined>): void {
  parseBnfPlans(source)
}
