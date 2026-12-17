// app/sitemap.ts
// The public pages, one entry per locale, each linking its alternates.

import type { MetadataRoute } from "next"
import { env } from "@/lib/env"
import { localePrefixedPath } from "@/lib/auth-redirect"
import { APP_LOCALES, PUBLIC_ROUTES } from "@/lib/constants"

// Read APP_URL at request time: the image is built with a placeholder APP_URL
// and run with the real one, so a prerendered file would serve the build host.
export const dynamic = "force-dynamic"

export default function sitemap(): MetadataRoute.Sitemap {
  const absolute = (path: string) => new URL(path, env.APP_URL).toString()

  return PUBLIC_ROUTES.flatMap((route) =>
    APP_LOCALES.map((locale) => ({
      url: absolute(localePrefixedPath(route, locale)),
      alternates: {
        languages: Object.fromEntries(
          APP_LOCALES.map((l) => [l, absolute(localePrefixedPath(route, l))]),
        ),
      },
    })),
  )
}
