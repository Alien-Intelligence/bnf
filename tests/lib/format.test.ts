// tests/lib/format.test.ts
// Relative and absolute times follow the page locale AND the pinned app time
// zone: the same instant renders in French on /fr pages and in English on /en
// pages, on any machine zone. Asserted per locale, so each is proven alone.
import { test } from "node:test"
import assert from "node:assert/strict"
import { createFormatter, createTranslator, type DateTimeFormatOptions } from "use-intl/core"

import { APP_TIME_ZONE } from "@/lib/constants"
import en from "@/messages/en.json"
import fr from "@/messages/fr.json"
import { formatDay, formatRelative, formatUsd } from "@/lib/format"

const NOW = new Date(Date.UTC(2026, 11, 17, 12, 0, 0))
const MIN = 60_000
const HOUR = 60 * MIN
const DAY = 24 * HOUR
// Intl joins number and unit with a no-break space (\u00a0) in French.
const NBSP = "\u00a0"

const ago = (ms: number) => new Date(NOW.getTime() - ms)
const rel = (locale: "fr" | "en", date: Date | string, now: Date = NOW) =>
  formatRelative(createFormatter({ locale, timeZone: APP_TIME_ZONE, now }), date, now)

test("en: just now, minutes, hours, days", () => {
  assert.equal(rel("en", ago(5_000)), "now")
  assert.equal(rel("en", ago(5 * MIN)), "5 min. ago")
  assert.equal(rel("en", ago(59 * MIN + 59_000)), "59 min. ago")
  assert.equal(rel("en", ago(3 * HOUR)), "3 hr. ago")
  assert.equal(rel("en", ago(3 * DAY)), "3 days ago")
})

test("fr: just now, minutes, hours, days", () => {
  assert.equal(rel("fr", ago(5_000)), "maintenant")
  assert.equal(rel("fr", ago(5 * MIN)), `il y a 5${NBSP}min`)
  assert.equal(rel("fr", ago(59 * MIN + 59_000)), `il y a 59${NBSP}min`)
  assert.equal(rel("fr", ago(3 * HOUR)), `il y a 3${NBSP}h`)
  assert.equal(rel("fr", ago(3 * DAY)), `il y a 3${NBSP}j`)
})

test("a date after `now` reads as now, never as a future offset", () => {
  assert.equal(rel("en", new Date(NOW.getTime() + 5 * MIN)), "now")
  assert.equal(rel("fr", new Date(NOW.getTime() + 5 * MIN)), "maintenant")
})

test("en: from a week on, an absolute date; the year once it is not this year", () => {
  assert.equal(rel("en", ago(30 * DAY)), "Nov 17")
  assert.equal(rel("en", ago(400 * DAY)), "Nov 12, 2025")
})

test("fr: from a week on, an absolute date; the year once it is not this year", () => {
  assert.equal(rel("fr", ago(30 * DAY)), "17 nov.")
  assert.equal(rel("fr", ago(400 * DAY)), "12 nov. 2025")
})

test("the day boundary is the app time zone's, not the machine's", () => {
  // 23:30 UTC on 16 Nov is 00:30 on 17 Nov in Paris (CET, UTC+1).
  const late = new Date(Date.UTC(2026, 10, 16, 23, 30, 0))
  assert.equal(rel("en", late), "Nov 17")
  assert.equal(rel("fr", late), "17 nov.")
})

test("the current year is read in the app time zone", () => {
  // 31 Dec 23:30 UTC is already 1 Jan in Paris: a 2026-12-31 date is last year at 2027-01-20.
  const now = new Date(Date.UTC(2027, 0, 20, 12, 0, 0))
  const d = new Date(Date.UTC(2026, 11, 31, 23, 30, 0))
  assert.equal(rel("en", d, now), "Jan 1")
})

test("accepts ISO strings", () => {
  assert.equal(rel("en", new Date(NOW.getTime() - 5 * MIN).toISOString()), "5 min. ago")
})

const day = (locale: "fr" | "en", date: Date | string, options?: DateTimeFormatOptions) =>
  formatDay(createFormatter({ locale, timeZone: APP_TIME_ZONE, now: NOW }), date, options)

// 23:30 UTC on 16 Nov is already 17 Nov in Paris: the day is the app zone's.
const LATE = new Date(Date.UTC(2026, 10, 16, 23, 30, 0))

test("en: formatDay prints the app-zone day, medium by default", () => {
  assert.equal(day("en", LATE), "Nov 17, 2026")
  assert.equal(day("en", LATE.toISOString()), "Nov 17, 2026")
  assert.equal(day("en", LATE, { day: "numeric", month: "numeric", year: "numeric" }), "11/17/2026")
})

test("fr: formatDay prints the app-zone day, medium by default", () => {
  assert.equal(day("fr", LATE), "17 nov. 2026")
  assert.equal(day("fr", LATE, { day: "numeric", month: "numeric", year: "numeric" }), "17/11/2026")
})

// Money: the paid-OCR cost and budget lines, through the real messages.
const NNBSP = "\u202f"
const usd = (locale: "fr" | "en", amount: number, whole = false) =>
  formatUsd(createFormatter({ locale, timeZone: APP_TIME_ZONE, now: NOW }), amount, whole)
const budgetLine = (locale: "fr" | "en") => {
  const messages = locale === "en" ? en : fr
  const t = createTranslator({ locale, messages, namespace: "ingest.panel.advanced" })
  return t("budget", { spent: usd(locale, 1234.5), ceiling: usd(locale, 5000) })
}

test("en: USD amounts use the English grouping and the $ sign once", () => {
  assert.equal(usd("en", 1234.5), "$1,234.50")
  assert.equal(usd("en", 5000, true), "$5,000")
  assert.equal(budgetLine("en"), "Platform budget: $1,234.50 / $5,000.00 used")
})

test("fr: USD amounts use the French grouping and the currency once", () => {
  assert.equal(usd("fr", 1234.5), `1${NNBSP}234,50\u00a0$US`)
  assert.equal(usd("fr", 5000, true), `5${NNBSP}000\u00a0$US`)
  assert.equal(budgetLine("fr"), `Budget plateforme : 1${NNBSP}234,50\u00a0$US / 5${NNBSP}000,00\u00a0$US utilisés`)
})
