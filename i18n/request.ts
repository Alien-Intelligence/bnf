import { getRequestConfig } from "next-intl/server"
import { hasLocale } from "next-intl"
import { APP_TIME_ZONE } from "@/lib/constants"
import { routing } from "./routing"

export default getRequestConfig(async ({ requestLocale }) => {
  const requested = await requestLocale
  const locale = hasLocale(routing.locales, requested)
    ? requested
    : routing.defaultLocale
  return {
    locale,
    timeZone: APP_TIME_ZONE,
    // One `now` per request: the server render and the hydration agree on what
    // "3 minutes ago" means (useRelativeTime then ticks from the browser clock).
    now: new Date(),
    messages: (await import(`../messages/${locale}.json`)).default,
  }
})
