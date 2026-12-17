// lib/docs/content.ts
// Reads the per-locale markdown of one documentation page. The file name is
// built from a validated slug and a routing locale, never from a raw URL
// segment: a value that is neither throws before any path is composed.
// Pages are generated at build time (app/[locale]/docs/[slug]/page.tsx), so
// this runs during `next build`, not per request.

import "server-only"

import { readFile } from "node:fs/promises"
import path from "node:path"
import { DOCS_CONTENT_DIR, isDocSlug } from "@/lib/constants"
import { routing, type AppLocale } from "@/i18n/routing"

export function isAppLocale(value: string): value is AppLocale {
  return (routing.locales as readonly string[]).includes(value)
}

/** Absolute path of `<DOCS_CONTENT_DIR>/<locale>/<slug>.md`. */
export function docFilePath(locale: AppLocale, slug: string): string {
  if (!isDocSlug(slug)) throw new Error(`Unknown documentation slug: ${slug}`)
  return path.join(process.cwd(), DOCS_CONTENT_DIR, locale, `${slug}.md`)
}

/** The markdown source of a page. A missing file is a broken build, so it throws. */
export async function loadDocSource(locale: AppLocale, slug: string): Promise<string> {
  const file = docFilePath(locale, slug)
  const source = await readFile(file, "utf8")
  if (source.trim() === "") throw new Error(`Documentation page is empty: ${file}`)
  return source
}
