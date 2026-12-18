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
 * The quota keys, snake_case, ONE list: the schema below, the usage meter
 * (WP12) and the quota enforcement (WP13) all read it. They are the meter's
 * unit names, so one vocabulary runs from config to counter to push.
 * `tokens` is input plus output, cache and sub-agent tokens included
 * (decision #9). `projects`, `notes` and `docs_per_corpus` are counts checked
 * at creation, not metered units.
 */
export const QUOTA_KEYS = [
  "tokens",
  "agent_turns",
  "pages_indexed",
  "ocr_pages",
  "vision_pages",
  "projects",
  "notes",
  "docs_per_corpus",
] as const
export type QuotaKey = (typeof QUOTA_KEYS)[number]

/** The meter's units that count against a quota, and the key each one counts against. */
export const QUOTA_KEY_FOR_UNIT = {
  input_tokens: "tokens",
  output_tokens: "tokens",
  agent_turns: "agent_turns",
  pages_indexed: "pages_indexed",
  ocr_pages: "ocr_pages",
  vision_pages: "vision_pages",
} as const satisfies Record<string, QuotaKey>
export type MeterUnit = keyof typeof QUOTA_KEY_FOR_UNIT

/** How a limit is counted: per calendar month, per year, or as a stock. */
export const QUOTA_PERIODS = ["month", "year", "total"] as const
export type QuotaPeriod = (typeof QUOTA_PERIODS)[number]

const quotaSchema = z
  .strictObject({
    // 0 = none allowed; null = metered, no cap. Nullable deliberately, together with `ceiling`.
    limit: z.number().int().nonnegative().nullable(),
    // The hard stop: usage past `limit` is overage (paid plans) up to here.
    // A plan that stops at its limit (trial) sets ceiling equal to limit.
    // Alert thresholds (80% of limit, the ceiling) are code, not config (WP13).
    ceiling: z.number().int().nonnegative().nullable(),
    period: z.enum(QUOTA_PERIODS),
  })
  .superRefine((quota, ctx) => {
    // ceiling is null exactly when limit is null: a forgotten ceiling must
    // never mean unlimited overage.
    if (quota.limit === null && quota.ceiling !== null) {
      ctx.addIssue({
        code: "custom",
        path: ["ceiling"],
        message: "must be null when limit is null (no cap, so no hard stop)",
      })
    }
    if (quota.limit !== null && quota.ceiling === null) {
      ctx.addIssue({
        code: "custom",
        path: ["ceiling"],
        message: `must not be null when limit is ${quota.limit} (a null ceiling would be unlimited overage)`,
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

const quotasShape = Object.fromEntries(QUOTA_KEYS.map((key) => [key, quotaSchema])) as Record<
  QuotaKey,
  typeof quotaSchema
>

const planSchema = z.strictObject({
  quotas: z.strictObject(quotasShape),
  // null = the plan has no end in days (paid; pilot ends on a cutoff date).
  durationDays: z.number().int().positive().nullable(),
  readOnlyDays: z.number().int().positive(),
  // The cross-check against BNF_AGENT_MODELS belongs to WP04.2.
  // Non-blank ids, no duplicates.
  agentModels: z
    .array(z.string().refine((id) => id.trim() !== "", "must not be blank"))
    .min(1)
    .refine((ids) => new Set(ids).size === ids.length, "must not contain duplicate ids"),
})

// pages_indexed is a stock (decision #8): any period but total stops boot.
const planWithStockRule = planSchema.superRefine((plan, ctx) => {
  if (plan.quotas.pages_indexed.period !== "total") {
    ctx.addIssue({
      code: "custom",
      path: ["quotas", "pages_indexed", "period"],
      message: `must be "total" (pages_indexed is a stock), got "${plan.quotas.pages_indexed.period}"`,
    })
  }
})

const plansShape = Object.fromEntries(PLAN_NAMES.map((name) => [name, planWithStockRule])) as Record<
  PlanName,
  typeof planWithStockRule
>

/** The JSON in BNF_PLANS: every key required, nothing else accepted. */
export const bnfPlansSchema = z.strictObject(plansShape)

export type BnfPlans = z.infer<typeof bnfPlansSchema>
export type PlanConfig = BnfPlans[PlanName]
export type QuotaConfig = PlanConfig["quotas"][QuotaKey]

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

/** planQuota was asked for a plan that does not exist. */
export class UnknownPlanError extends Error {
  constructor(plan: string) {
    super(`Unknown plan "${plan}": expected one of ${PLAN_NAMES.join(", ")}`)
    this.name = "UnknownPlanError"
  }
}

/** planQuota was asked for a quota key that does not exist. */
export class UnknownQuotaKeyError extends Error {
  constructor(plan: string, key: string) {
    super(`Unknown quota key "${key}" for plan "${plan}": expected one of ${QUOTA_KEYS.join(", ")}`)
    this.name = "UnknownQuotaKeyError"
  }
}

/**
 * One quota of one plan, from the validated plans (the process's BNF_PLANS
 * unless `plans` is given). `limit` is what the plan includes; `ceiling` is the
 * hard stop that enforcement compares usage with; usage between the two is
 * billed overage. `limit` and `ceiling` are both null (metered, no cap) or both
 * numbers; 0 = none allowed. Throws UnknownPlanError or UnknownQuotaKeyError for a
 * plan or key that does not exist. `tokens` covers input and output together, so
 * their SUM is what is compared with it.
 */
export function planQuota(
  plan: PlanName,
  key: QuotaKey,
  plans: BnfPlans = requireBnfPlans(),
): { limit: number | null; ceiling: number | null; period: QuotaPeriod } {
  // Callers hold a string from the database or the meter, so the typed
  // arguments are not trusted at runtime.
  if (!Object.hasOwn(plans, plan)) throw new UnknownPlanError(String(plan))
  const quotas: Record<string, QuotaConfig> = plans[plan].quotas
  if (!Object.hasOwn(quotas, key)) throw new UnknownQuotaKeyError(plan, String(key))
  const { limit, ceiling, period } = quotas[key]
  return { limit, ceiling, period }
}
