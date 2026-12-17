// lib/format.ts
// Small, framework-free formatting helpers shared across cards/lists.
// Every helper takes the page locale explicitly: there is no default, so a
// caller can never silently render another language than the page's own. The
// agent's own output is never passed through here — see playbook/i18n.md.

const MINUTE = 60_000
const HOUR = 60 * MINUTE
const DAY = 24 * HOUR

/**
 * Compact relative time in the page locale: "now", "5 min. ago", "3 hr. ago",
 * "2 days ago" (fr: "maintenant", "il y a 5 min", …), then an absolute
 * "12 Mar" / "12 mars" beyond a week. Used by the session list, the research
 * artefacts picker and the ingest job history so they read identically.
 * `locale` is the active next-intl locale (`useLocale()` / `getLocale()`);
 * `now` is injectable for tests.
 */
export function formatRelative(
  date: Date | string,
  locale: string,
  now: number = Date.now(),
): string {
  const d = typeof date === "string" ? new Date(date) : date
  const diff = now - d.getTime()
  const rtf = new Intl.RelativeTimeFormat(locale, {
    numeric: "auto",
    style: "short",
  })

  if (diff < MINUTE) return rtf.format(0, "second")
  if (diff < HOUR) return rtf.format(-Math.floor(diff / MINUTE), "minute")
  if (diff < DAY) return rtf.format(-Math.floor(diff / HOUR), "hour")
  if (diff < 7 * DAY) return rtf.format(-Math.floor(diff / DAY), "day")
  return d.toLocaleDateString(locale, { day: "numeric", month: "short" })
}
