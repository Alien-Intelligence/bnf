"use client"

// hooks/use-relative-time.ts
// The one relative-time helper of the UI: `(date) => "5 min. ago"` in the page
// locale and the app time zone. It starts from the request's `now` so the
// hydration matches the server render, then follows the browser clock once a
// minute so a page left open does not freeze at "now".

import { useEffect, useState } from "react"
import { useFormatter, useNow } from "next-intl"
import { MS_PER_MINUTE } from "@/lib/constants"
import { formatRelative } from "@/lib/format"

export function useRelativeTime(): (date: Date | string) => string {
  const format = useFormatter()
  const requestNow = useNow()
  const [now, setNow] = useState(requestNow)

  useEffect(() => {
    const tick = () => setNow(new Date())
    const first = setTimeout(tick, 0)
    const interval = setInterval(tick, MS_PER_MINUTE)
    return () => {
      clearTimeout(first)
      clearInterval(interval)
    }
  }, [])

  return (date) => formatRelative(format, date, now)
}
