// scripts/e2e-landing-layout.ts
// The public header's layout in a REAL browser, against a running server:
//
//   npm run dev -- -p <port>      # or the built server
//   E2E_BASE_URL=http://localhost:<port> npm run e2e:landing-layout
//
// On every public page and in both locales, at the phone widths that matter
// (320 = the WCAG 1.4.10 reflow width, 360, 375, 390): the document is no
// wider than the viewport (no sideways scroll), and the sign-in link and the
// language toggle sit fully inside it, their text neither clipped nor
// ellipsised. The French header is the tight one (logos + nav need 372px).
//
// Browser: playwright-core's chromium; `E2E_CHROMIUM_PATH` points it at a
// specific executable when the default download is not installed. Optional
// `E2E_SCREENSHOT_DIR` saves a full-page PNG per page/locale/width.
import { mkdirSync } from "node:fs"
import path from "node:path"
import { chromium, type Page } from "playwright-core"
import { localePrefixedPath } from "@/lib/auth-redirect"
import { APP_LOCALES, PUBLIC_ROUTES, ROUTES } from "@/lib/constants"
import { check, printVerdict, requireServer, section } from "./e2e/harness"

/** Phone widths under test, CSS px. */
const VIEWPORT_WIDTHS = [320, 360, 375, 390] as const
const VIEWPORT_HEIGHT = 800
/** Per-navigation ceiling: the dev server compiles a page on first hit. */
const NAVIGATION_TIMEOUT_MS = 60_000
/** Sub-pixel layout rounding the boxes may legitimately carry. */
const PIXEL_TOLERANCE = 0.5

interface HeaderGeometry {
  scrollWidth: number
  signIn: { left: number; right: number; clipped: boolean } | null
  langToggle: { left: number; right: number } | null
}

/** Reads the header's geometry in the page: boxes of the sign-in link and the lang toggle, and whether the link's text is cut. */
async function measure(page: Page, signInHref: string): Promise<HeaderGeometry> {
  return page.evaluate((href) => {
    const header = document.querySelector("header")
    const link = header?.querySelector<HTMLAnchorElement>(`a[href="${href}"]`) ?? null
    const toggle = header?.querySelector<HTMLElement>('[role="group"]') ?? null
    const linkBox = link?.getBoundingClientRect() ?? null
    const toggleBox = toggle?.getBoundingClientRect() ?? null
    return {
      scrollWidth: document.documentElement.scrollWidth,
      signIn: link === null || linkBox === null ? null : { left: linkBox.left, right: linkBox.right, clipped: link.scrollWidth > link.clientWidth },
      langToggle: toggleBox === null ? null : { left: toggleBox.left, right: toggleBox.right },
    }
  }, signInHref)
}

async function main(): Promise<void> {
  const base = process.env["E2E_BASE_URL"]?.replace(/\/+$/, "")
  if (!base) throw new Error("Set E2E_BASE_URL (the server to test against)")
  await requireServer(base)
  const shots = process.env["E2E_SCREENSHOT_DIR"]
  if (shots) mkdirSync(shots, { recursive: true })

  const browser = await chromium.launch({ executablePath: process.env["E2E_CHROMIUM_PATH"] })
  try {
    for (const route of PUBLIC_ROUTES) {
      for (const locale of APP_LOCALES) {
        const url = localePrefixedPath(route, locale)
        section(`[${locale}] ${url}`)
        for (const width of VIEWPORT_WIDTHS) {
          const context = await browser.newContext({ viewport: { width, height: VIEWPORT_HEIGHT } })
          try {
            const page = await context.newPage()
            await page.goto(`${base}${url}`, { waitUntil: "load", timeout: NAVIGATION_TIMEOUT_MS })
            const g = await measure(page, localePrefixedPath(ROUTES.signIn, locale))
            const tag = `[${locale}] ${url} @${width}`
            check(`${tag} document no wider than the viewport`, g.scrollWidth <= width, `scrollWidth=${g.scrollWidth}`)
            check(
              `${tag} sign-in link fully inside the viewport, text not clipped`,
              g.signIn !== null && g.signIn.left >= -PIXEL_TOLERANCE && g.signIn.right <= width + PIXEL_TOLERANCE && !g.signIn.clipped,
              g.signIn === null ? "link not found" : `left=${g.signIn.left} right=${g.signIn.right} clipped=${g.signIn.clipped}`,
            )
            check(
              `${tag} lang toggle fully inside the viewport`,
              g.langToggle !== null && g.langToggle.left >= -PIXEL_TOLERANCE && g.langToggle.right <= width + PIXEL_TOLERANCE,
              g.langToggle === null ? "toggle not found" : `left=${g.langToggle.left} right=${g.langToggle.right}`,
            )
            if (shots) await page.screenshot({ path: path.join(shots, `landing-${locale}-${width}.png`), fullPage: false })
          } finally {
            await context.close()
          }
        }
      }
    }
  } finally {
    await browser.close()
  }
  printVerdict({ base })
}

void main().catch((e: unknown) => {
  console.error(e)
  process.exitCode = 1
})
