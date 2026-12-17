// app/robots.ts
// Crawlers may read the public pages; the workspace, admin console, auth pages
// and API are disallowed in every locale form (`/projects` and `/en/projects`).
// The absolute sitemap URL comes from APP_URL — never a literal host.

import type { MetadataRoute } from "next"
import { env } from "@/lib/env"
import { localePrefixedPath } from "@/lib/auth-redirect"
import { APP_LOCALES, PUBLIC_ROUTES, ROBOTS_DISALLOWED_ROUTES } from "@/lib/constants"

export default function robots(): MetadataRoute.Robots {
  return {
    rules: {
      userAgent: "*",
      allow: APP_LOCALES.flatMap((locale) => PUBLIC_ROUTES.map((route) => localePrefixedPath(route, locale))),
      disallow: APP_LOCALES.flatMap((locale) =>
        ROBOTS_DISALLOWED_ROUTES.map((route) => localePrefixedPath(route, locale)),
      ),
    },
    sitemap: new URL("/sitemap.xml", env.APP_URL).toString(),
  }
}
