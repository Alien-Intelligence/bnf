// tests/components/format/number-locale.test.ts
// Counts on the cards follow the page locale: 1,234,567 on /en, 1 234 567 on /fr
// (narrow no-break space groups). The cards used to hardcode fr-FR, so an
// English page showed French grouping. Rendered for real in a child process
// started without the react-server condition (see the script).

import { test } from "node:test"
import assert from "node:assert/strict"
import { execFileSync } from "node:child_process"
import path from "node:path"

const ROOT = path.resolve(import.meta.dirname, "../../..")
const SCRIPT = path.join(ROOT, "tests/components/format/number-locale.script.tsx")
const RENDER_TIMEOUT_MS = 120_000

const env = { ...process.env }
delete env.NODE_OPTIONS
const RENDERED = JSON.parse(
  execFileSync(process.execPath, ["--import", "tsx", SCRIPT], {
    cwd: ROOT,
    env,
    encoding: "utf8",
    timeout: RENDER_TIMEOUT_MS,
    maxBuffer: 16 * 1024 * 1024,
    stdio: ["ignore", "pipe", "pipe"],
  }),
) as Record<"en" | "fr", Record<string, string>>

const CARDS = ["statTile", "statBar", "facetBars", "summary", "histogram"] as const
const EN = "1,234,567"
const FR = "1\u202f234\u202f567"

for (const card of CARDS) {
  test(`${card}: English page groups the digits the English way`, () => {
    const html = RENDERED.en[card]
    assert.ok(html.includes(EN), `${card} (en) must contain ${EN}: ${html.slice(0, 300)}`)
    assert.ok(!html.includes(FR), `${card} (en) must not use French grouping`)
  })

  test(`${card}: French page groups the digits the French way`, () => {
    const html = RENDERED.fr[card]
    assert.ok(html.includes(FR), `${card} (fr) must contain ${FR}: ${html.slice(0, 300)}`)
    assert.ok(!html.includes(EN), `${card} (fr) must not use English grouping`)
  })
}
