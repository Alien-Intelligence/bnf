// scripts/e2e-landing.ts
// The public landing over REAL HTTP, against a running server:
//
//   npm run dev -- -p <port>      # port = APP_URL's, in another terminal
//   npm run e2e:landing
//
// Anonymous `/` and `/en` render the landing in their own language with their
// own meta tags and an Open Graph image that is really an image; `/robots.txt`
// and `/sitemap.xml` are served and built from APP_URL; and a signed-in visitor
// (a throwaway account, signed up over HTTP exactly as the form does) is sent
// to the projects list in the locale they came in. Every GET uses
// `redirect: "manual"` so the assertions read what a browser sees.
//
// Base URL: `E2E_BASE_URL` when set, else the app's own `APP_URL`. No silent
// default: a wrong port would make every assertion read as a regression.
//
// Build-time vs runtime host: the Docker image is built with a placeholder
// APP_URL and run with the real one, so nothing public may bake the build
// host in. To prove it, build with one APP_URL, start with another, and pass
// the build one as `E2E_BUILD_APP_URL`: every public response (landing HTML,
// robots.txt, sitemap.xml) must then carry the runtime host and never the
// build one. Without it that check is skipped (and reported as such).
import { randomUUID } from "node:crypto"
import { routing } from "@/i18n/routing"
import { prisma } from "@/lib/db"
import { localePrefixedPath } from "@/lib/auth-redirect"
import { APP_LOCALES, AUTH_ENDPOINT, HREFLANG_DEFAULT, OG_LOCALE, PUBLIC_ROUTES, ROBOTS_DISALLOWED_ROUTES, ROUTES } from "@/lib/constants"
import en from "@/messages/en.json"
import fr from "@/messages/fr.json"
import { check, printVerdict, requireServer, section } from "./e2e/harness"

const PW = "TestPassword123!"
const SESSION_COOKIE = "better-auth.session_token"
/** What Next answers to redirect() from a server component. */
const REDIRECT_STATUS = 307
/** Per-request ceiling: the dev server compiles a page on first hit. */
const REQUEST_TIMEOUT_MS = 60_000
/** Wall-clock ceiling on the whole run (CLAUDE_ERROR_PATTERNS §14). */
const RUN_DEADLINE_MS = 300_000
const RUN_DEADLINE = AbortSignal.timeout(RUN_DEADLINE_MS)

const BASE = resolveBase()
const BUILD_APP_URL = process.env["E2E_BUILD_APP_URL"]?.replace(/\/+$/, "") ?? null

const MESSAGES = { fr: fr.landing, en: en.landing } satisfies Record<(typeof APP_LOCALES)[number], unknown>

function resolveBase(): string {
  const raw = process.env["E2E_BASE_URL"] ?? process.env["APP_URL"]
  if (!raw) throw new Error("Set E2E_BASE_URL or APP_URL (the server to test against)")
  return raw.replace(/\/+$/, "")
}

function bounded(): AbortSignal {
  return AbortSignal.any([AbortSignal.timeout(REQUEST_TIMEOUT_MS), RUN_DEADLINE])
}

async function get(path: string, cookie: string | null = null): Promise<Response> {
  return fetch(`${BASE}${path}`, {
    redirect: "manual",
    headers: cookie ? { cookie } : {},
    signal: bounded(),
  })
}

/** The `content` of the first <meta> whose `attr` equals `key`, or null. */
function meta(html: string, attr: "name" | "property", key: string): string | null {
  for (const tag of html.match(/<meta\s[^>]*>/g) ?? []) {
    if (!new RegExp(`${attr}="${key}"`).test(tag)) continue
    return /content="([^"]*)"/.exec(tag)?.[1] ?? null
  }
  return null
}

/** The absolute URL Next renders for an app path: the site root has no trailing slash. */
function absoluteUrl(path: string): string {
  return `${BASE}${path === ROUTES.root ? "" : path}`
}

/** HTML-escapes what React escapes in text, so message strings compare to markup. */
function escaped(text: string): string {
  return text.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;").replace(/"/g, "&quot;").replace(/'/g, "&#x27;")
}

/** Every public body, collected so the build-host check can scan all of them. */
const publicBodies: { name: string; body: string }[] = []

async function anonymousLanding(locale: (typeof APP_LOCALES)[number]): Promise<void> {
  const path = localePrefixedPath(ROUTES.root, locale)
  const m = MESSAGES[locale]
  const res = await get(path)
  const html = await res.text()
  publicBodies.push({ name: `GET ${path}`, body: html })
  const tag = `[${locale}] GET ${path}`

  check(`${tag} anonymous → 200`, res.status === 200, `status=${res.status}`)
  check(`${tag} <html lang="${locale}">`, html.includes(`<html lang="${locale}"`), "lang attribute")
  check(`${tag} renders the localized headline`, html.includes(escaped(m.hero.title)), m.hero.title)
  check(`${tag} renders the three steps`, [m.steps.items.constituer.label, m.steps.items.ingerer.label, m.steps.items.rechercher.label].every((s) => html.includes(escaped(s))), "step labels")
  check(`${tag} has the video slot`, html.includes('id="video"') && html.includes(escaped(m.video.placeholderTitle)), "placeholder region")
  check(`${tag} links to the demo and to sign-in`, html.includes(`href="${localePrefixedPath(ROUTES.demo, locale)}"`) && html.includes(`href="${localePrefixedPath(ROUTES.signIn, locale)}"`), "CTA hrefs")

  const title = /<title>([^<]*)<\/title>/.exec(html)?.[1] ?? null
  check(`${tag} <title> is the localized title`, title === escaped(m.meta.title), `title=${title}`)
  check(`${tag} meta description`, meta(html, "name", "description") === escaped(m.meta.description), "description")
  check(`${tag} og:title / og:locale`, meta(html, "property", "og:title") === escaped(m.meta.title) && meta(html, "property", "og:locale") === OG_LOCALE[locale], `og:locale=${meta(html, "property", "og:locale")}`)
  const canonical = new RegExp(`<link rel="canonical" href="([^"]*)"`).exec(html)?.[1] ?? null
  check(`${tag} canonical is on APP_URL`, canonical === absoluteUrl(localePrefixedPath(ROUTES.root, locale)), `canonical=${canonical}`)
  for (const l of APP_LOCALES) {
    check(`${tag} hreflang ${l}`, html.includes(`hrefLang="${l}" href="${absoluteUrl(localePrefixedPath(ROUTES.root, l))}"`), `hreflang=${l}`)
  }

  check(`${tag} hreflang x-default → the default locale's page`, html.includes(`hrefLang="${HREFLANG_DEFAULT}" href="${absoluteUrl(localePrefixedPath(ROUTES.root, routing.defaultLocale))}"`), "x-default")
  check(`${tag} meta description ≤ 160 characters`, m.meta.description.length <= 160, `length=${m.meta.description.length}`)
  const ogImage = meta(html, "property", "og:image")
  check(`${tag} og:image present, on APP_URL`, ogImage !== null && ogImage.startsWith(`${BASE}/`), `og:image=${ogImage}`)
  check(`${tag} twitter:card summary_large_image`, meta(html, "name", "twitter:card") === "summary_large_image", "twitter:card")
  check(`${tag} og:image path is the locale's own, never a redirected /fr/ form`, ogImage === absoluteUrl(localePrefixedPath(ROUTES.ogImage, locale)), `og:image=${ogImage}`)
  if (ogImage === null) return
  // The image URL is absolute on APP_URL; fetch it from the server under test.
  const img = await fetch(`${BASE}${new URL(ogImage).pathname}`, { redirect: "manual", signal: bounded() })
  const bytes = new Uint8Array(await img.arrayBuffer())
  const isPng = bytes[0] === 0x89 && bytes[1] === 0x50 && bytes[2] === 0x4e && bytes[3] === 0x47
  check(`${tag} og:image returns a PNG`, img.status === 200 && img.headers.get("content-type") === "image/png" && isPng, `status=${img.status} type=${img.headers.get("content-type")} bytes=${bytes.length}`)
}

async function crawlers(): Promise<void> {
  const robots = await get("/robots.txt")
  const text = await robots.text()
  publicBodies.push({ name: "GET /robots.txt", body: text })
  check("GET /robots.txt → 200 text/plain", robots.status === 200 && (robots.headers.get("content-type") ?? "").startsWith("text/plain"), `status=${robots.status}`)
  check("robots allows the public pages", PUBLIC_ROUTES.every((r) => APP_LOCALES.every((l) => text.includes(`Allow: ${localePrefixedPath(r, l)}\n`))), "Allow lines")
  const missing = ROBOTS_DISALLOWED_ROUTES.flatMap((r) => APP_LOCALES.map((l) => `Disallow: ${localePrefixedPath(r, l)}`)).filter((line) => !text.includes(`${line}\n`))
  check("robots disallows workspace/admin/auth/api in every locale", missing.length === 0, missing.join(", ") || "all present")
  check("robots names the sitemap on APP_URL", text.includes(`Sitemap: ${BASE}/sitemap.xml`), "Sitemap line")

  const sitemap = await get("/sitemap.xml")
  const xml = await sitemap.text()
  publicBodies.push({ name: "GET /sitemap.xml", body: xml })
  check("GET /sitemap.xml lists every locale form of the public pages", sitemap.status === 200 && PUBLIC_ROUTES.every((r) => APP_LOCALES.every((l) => xml.includes(`<loc>${BASE}${localePrefixedPath(r, l)}</loc>`))), `status=${sitemap.status}`)
}

function buildHostLeak(): void {
  if (BUILD_APP_URL === null) {
    console.log("  SKIP  build-host check: E2E_BUILD_APP_URL is not set")
    return
  }
  if (BUILD_APP_URL === BASE) throw new Error("E2E_BUILD_APP_URL equals the runtime APP_URL: the check would prove nothing")
  const leaking = publicBodies.filter((b) => b.body.includes(BUILD_APP_URL)).map((b) => b.name)
  check(`no public response carries the build-time host ${BUILD_APP_URL}`, leaking.length === 0, leaking.join(", ") || "none")
}

async function signedInRedirect(): Promise<void> {
  const email = `e2e-landing-${randomUUID().slice(0, 8)}@bnf-e2e.local`
  const res = await fetch(`${BASE}${AUTH_ENDPOINT.SIGN_UP_EMAIL}`, {
    method: "POST",
    headers: { "Content-Type": "application/json", origin: BASE },
    body: JSON.stringify({ email, password: PW, name: `e2e landing ${email}` }),
    signal: bounded(),
  })
  if (!res.ok) throw new Error(`sign-up: ${res.status} ${await res.text()}`)
  const cookie = res.headers.getSetCookie().map((c) => c.split(";")[0]).join("; ")
  if (!cookie.split("; ").some((c) => c.startsWith(`${SESSION_COOKIE}=`))) throw new Error(`sign-up answered ${res.status} without a ${SESSION_COOKIE} cookie`)

  try {
    for (const locale of APP_LOCALES) {
      const path = localePrefixedPath(ROUTES.root, locale)
      const expected = localePrefixedPath(ROUTES.projects, locale)
      const got = await get(path, cookie)
      const location = got.headers.get("location")
      const where = location === null ? null : `${new URL(location, BASE).pathname}`
      check(`[${locale}] GET ${path} signed in → ${expected}`, got.status === REDIRECT_STATUS && where === expected, `status=${got.status} location=${where}`)
    }
  } finally {
    // user.delete cascades to sessions and accounts (prisma/schema.prisma).
    await prisma.user.delete({ where: { email } })
    console.log(`  deleted ${email}`)
  }
}

async function main(): Promise<void> {
  await requireServer(BASE)
  if (routing.defaultLocale !== "fr") throw new Error("this check assumes French is the default locale")

  section("Anonymous landing, both locales")
  for (const locale of APP_LOCALES) await anonymousLanding(locale)
  section("robots.txt and sitemap.xml")
  await crawlers()
  section("Build-time host must not leak")
  buildHostLeak()
  section("Signed in: / goes to the projects list")
  await signedInRedirect()
  printVerdict({ base: BASE })
}

void main()
  .catch((e: unknown) => {
    console.error(e)
    process.exitCode = 1
  })
  .then(async () => {
    try {
      await prisma.$disconnect()
    } catch (e) {
      console.error("[e2e-landing] prisma.$disconnect failed", e)
      process.exitCode = 1
    }
  })
