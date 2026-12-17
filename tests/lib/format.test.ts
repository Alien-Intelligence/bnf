// tests/lib/format.test.ts
// Relative times follow the page locale on every caller: the same instant
// renders in French on /fr pages and in English on /en pages.
import { test } from "node:test"
import assert from "node:assert/strict"

import { formatRelative } from "@/lib/format"

const NOW = Date.UTC(2026, 11, 17, 12, 0, 0)
const ago = (ms: number) => new Date(NOW - ms)
const MIN = 60_000
const HOUR = 60 * MIN
const DAY = 24 * HOUR
// Intl joins number and unit with a no-break space (\u00a0) in French.

test("formatRelative: just now, fr and en", () => {
  assert.equal(formatRelative(ago(5_000), "fr", NOW), "maintenant")
  assert.equal(formatRelative(ago(5_000), "en", NOW), "now")
})

test("formatRelative: minutes, fr and en", () => {
  assert.equal(formatRelative(ago(5 * MIN), "fr", NOW), "il y a 5\u00a0min")
  assert.equal(formatRelative(ago(5 * MIN), "en", NOW), "5 min. ago")
})

test("formatRelative: hours, fr and en", () => {
  assert.equal(formatRelative(ago(3 * HOUR), "fr", NOW), "il y a 3\u00a0h")
  assert.equal(formatRelative(ago(3 * HOUR), "en", NOW), "3 hr. ago")
})

test("formatRelative: days, fr and en", () => {
  assert.equal(formatRelative(ago(2 * DAY), "fr", NOW), "avant-hier")
  assert.equal(formatRelative(ago(3 * DAY), "fr", NOW), "il y a 3\u00a0j")
  assert.equal(formatRelative(ago(3 * DAY), "en", NOW), "3 days ago")
})

test("formatRelative: beyond a week is an absolute date in the locale", () => {
  assert.equal(formatRelative(ago(30 * DAY), "fr", NOW), "17 nov.")
  assert.equal(formatRelative(ago(30 * DAY), "en", NOW), "Nov 17")
})

test("formatRelative: accepts ISO strings", () => {
  assert.equal(
    formatRelative(new Date(NOW - 5 * MIN).toISOString(), "en", NOW),
    "5 min. ago",
  )
})
