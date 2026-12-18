// lib/format.ts
// Relative-time formatting shared by every list. It goes through the next-intl
// formatter, which carries the page locale AND the app time zone (i18n/request.ts),
// so the server render and the browser agree on every day boundary. There is no
// locale default: the caller hands in the formatter of the active page. The
// agent's own output is never passed through here — see playbook/i18n.md.

import type { createFormatter, DateTimeFormatOptions } from "use-intl/core"
import { MS_PER_MINUTE } from "@/lib/constants"

export type IntlFormatter = ReturnType<typeof createFormatter>

const MS_PER_HOUR = 60 * MS_PER_MINUTE
const MS_PER_DAY = 24 * MS_PER_HOUR
const ABSOLUTE_AFTER_DAYS = 7

/** The relative-time tiers, largest first; the first one the age reaches wins. */
const TIERS = [
  { unit: "day", ms: MS_PER_DAY },
  { unit: "hour", ms: MS_PER_HOUR },
  { unit: "minute", ms: MS_PER_MINUTE },
] as const

/**
 * Compact relative time in the page locale: "now", "5 min. ago", "3 hr. ago",
 * "3 days ago" (fr: "maintenant", "il y a 5 min", …), then an absolute date
 * ("12 Mar" / "12 mars", with the year once it is not the current one) from a
 * week on. Used by the session list, the artefacts picker, the note header and
 * the ingest job history, so they all read identically.
 */
export function formatRelative(
  format: IntlFormatter,
  date: Date | string,
  now: Date,
): string {
  const d = typeof date === "string" ? new Date(date) : date
  const age = now.getTime() - d.getTime()

  if (age >= ABSOLUTE_AFTER_DAYS * MS_PER_DAY) {
    const sameYear =
      format.dateTime(d, { year: "numeric" }) ===
      format.dateTime(now, { year: "numeric" })
    return format.dateTime(d, {
      day: "numeric",
      month: "short",
      ...(sameYear ? {} : { year: "numeric" }),
    })
  }

  // Whole units, rounded down (59 min stays "59 min", never "1 hr"); a date in
  // the future (clock skew, a stale `now`) reads as "now".
  const tier = TIERS.find(({ ms }) => age >= ms)
  const unit = tier?.unit ?? "second"
  const whole = tier ? Math.floor(age / tier.ms) : 0
  const anchor = new Date(now.getTime() - whole * (tier?.ms ?? 0))
  return format.relativeTime(anchor, { now, unit, style: "short" })
}

/** All-numeric day ("17/11/2026" / "11/17/2026") for dense tables and tooltips. */
export const NUMERIC_DAY: DateTimeFormatOptions = {
  day: "numeric",
  month: "numeric",
  year: "numeric",
}

/**
 * A calendar day in the page locale and the app time zone ("17 Dec 2026"),
 * for the admin tables and the chart tooltips. Day-only on purpose: the app
 * shows no hour or minute anywhere, so no zone label is needed next to it. If a
 * clock time is ever shown, label the zone beside it (messages, "Paris").
 */
export function formatDay(
  format: IntlFormatter,
  date: Date | string,
  options: DateTimeFormatOptions = { dateStyle: "medium" },
): string {
  return format.dateTime(typeof date === "string" ? new Date(date) : date, options)
}

/**
 * A US-dollar amount in the page locale ("$1,234.50" / "1 234,50 $US"). The
 * paid-OCR costs and budgets are billed in USD whatever the page language, so
 * the currency is fixed and only the grouping, separators and symbol follow the
 * locale. `whole` drops the cents for a round ceiling.
 */
export function formatUsd(format: IntlFormatter, amount: number, whole = false): string {
  return format.number(amount, {
    style: "currency",
    currency: "USD",
    ...(whole ? { maximumFractionDigits: 0 } : {}),
  })
}
