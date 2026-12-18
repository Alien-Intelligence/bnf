// lib/admin/signups.ts
// The admin overview's sign-up trend: one bucket per calendar day of the app
// time zone (Europe/Paris), the same zone every displayed date is formatted in
// (lib/format.ts), so a sign-up at 23:30Z lands under the day /admin/accounts
// shows for it, not the UTC day before.

import { APP_TIME_ZONE } from "@/lib/constants"

/** One day of the signup trend. `date` is a calendar day (YYYY-MM-DD) in APP_TIME_ZONE. */
export type SignupDay = { date: string; count: number }

const DAY_KEY = new Intl.DateTimeFormat("en-CA", {
  timeZone: APP_TIME_ZONE,
  year: "numeric",
  month: "2-digit",
  day: "2-digit",
})

/** The calendar day (YYYY-MM-DD) of an instant in the app time zone. */
export function appDayKey(d: Date): string {
  return DAY_KEY.format(d)
}

/** The calendar day before a YYYY-MM-DD key, by calendar arithmetic (DST-proof). */
function previousDay(key: string): string {
  const [year, month, day] = key.split("-").map(Number)
  return new Date(Date.UTC(year, month - 1, day - 1)).toISOString().slice(0, 10)
}

/**
 * Sign-ups per app-zone day over the `days` days ending today (inclusive),
 * oldest first, every day present (0 when empty) so the chart has no gaps.
 */
export function bucketSignups(createdAts: Date[], now: Date, days: number): SignupDay[] {
  const keys: string[] = []
  for (let key = appDayKey(now); keys.length < days; key = previousDay(key)) {
    keys.unshift(key)
  }
  const counts = new Map(keys.map((key) => [key, 0]))
  for (const createdAt of createdAts) {
    const key = appDayKey(createdAt)
    const count = counts.get(key)
    if (count !== undefined) counts.set(key, count + 1)
  }
  return keys.map((date) => ({ date, count: counts.get(date) ?? 0 }))
}
