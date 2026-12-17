// tests/components/markdown/render-surfaces.test.ts
// The three markdown surfaces (docs page, note body, chat message) rendered for
// real: the real useMarkdownPipeline() hook, the real components and the real
// next-intl provider in French, two blocks per surface on one page.
// react-dom/server cannot load under the react-server condition this suite runs
// with, so render-surfaces.script.tsx does the rendering in a child process
// started without it, and this file inspects the HTML it prints.
//
// What breaks it: a constant footnote id prefix (two blocks then share ids and a
// reference jumps to the first block's note) and a hardcoded English label.

import { test } from "node:test"
import assert from "node:assert/strict"
import { execFileSync } from "node:child_process"
import path from "node:path"

const ROOT = path.resolve(import.meta.dirname, "../../..")
const SCRIPT = path.join(ROOT, "tests/components/markdown/render-surfaces.script.tsx")
const RENDER_TIMEOUT_MS = 120_000

type Rendered = Record<string, { blocks: string; hostile: string }>

function renderSurfaces(): Rendered {
  const env = { ...process.env }
  delete env.NODE_OPTIONS
  const stdout = execFileSync(process.execPath, ["--import", "tsx", SCRIPT], {
    cwd: ROOT,
    env,
    encoding: "utf8",
    timeout: RENDER_TIMEOUT_MS,
    maxBuffer: 16 * 1024 * 1024,
    stdio: ["ignore", "pipe", "pipe"],
  })
  return JSON.parse(stdout) as Rendered
}

const RENDERED = renderSurfaces()
const SURFACE_NAMES = ["docs", "notes", "chat"] as const

function attributes(tag: string): Map<string, string> {
  const found = new Map<string, string>()
  for (const [, name, value] of tag.matchAll(/\s([a-zA-Z-]+)="([^"]*)"/g)) found.set(name, value)
  return found
}

function openingTags(html: string, name: string): Map<string, string>[] {
  return [...html.matchAll(new RegExp(`<${name}\\b[^>]*>`, "g"))].map(([tag]) => attributes(tag))
}

function elementText(html: string, name: string, id: string): string {
  const match = new RegExp(`<${name}\\b[^>]*\\sid="${id}"[^>]*>([\\s\\S]*?)</${name}>`).exec(html)
  assert.ok(match, `<${name} id="${id}"> not found`)
  return match[1].replace(/<[^>]*>/g, " ")
}

for (const surface of SURFACE_NAMES) {
  const { blocks } = RENDERED[surface]

  test(`${surface}: two blocks on a page share no id`, () => {
    const ids = openingTags(blocks, "[a-z0-9]+").flatMap((attrs) => (attrs.has("id") ? [attrs.get("id")] : []))
    assert.ok(ids.length >= 6, `expected the footnote ids of two blocks, got ${JSON.stringify(ids)}`)
    assert.deepEqual(
      ids.filter((id, i) => ids.indexOf(id) !== i),
      [],
      "an id appears twice on the page",
    )
  })

  test(`${surface}: each reference points to the footnote of its own block`, () => {
    const references = openingTags(blocks, "a").filter((attrs) => attrs.has("data-footnote-ref"))
    assert.equal(references.length, 2)
    const [alpha, bravo] = references.map((attrs) => attrs.get("href")?.replace(/^#/, "") ?? "")
    assert.notEqual(alpha, bravo, "both references point to the same footnote")
    assert.match(elementText(blocks, "li", alpha), /Note de ALPHA/)
    assert.match(elementText(blocks, "li", bravo), /Note de BRAVO/)
  })

  test(`${surface}: back-links return to their own block's reference`, () => {
    const backlinks = openingTags(blocks, "a").filter((attrs) => attrs.has("data-footnote-backref"))
    const referenceIds = openingTags(blocks, "a").flatMap((attrs) =>
      attrs.has("data-footnote-ref") ? [attrs.get("id")] : [],
    )
    assert.deepEqual(
      backlinks.map((attrs) => attrs.get("href")?.replace(/^#/, "")),
      referenceIds,
    )
  })

  test(`${surface}: footnote labels are in French`, () => {
    const headings = [...blocks.matchAll(/<h2\b[^>]*\bsr-only[^>]*>([^<]*)<\/h2>/g)].map(([, text]) => text)
    assert.deepEqual(headings, ["Notes de bas de page", "Notes de bas de page"])
    const backlinks = openingTags(blocks, "a").filter((attrs) => attrs.has("data-footnote-backref"))
    assert.deepEqual(
      backlinks.map((attrs) => attrs.get("aria-label")),
      ["Retour à la référence 1", "Retour à la référence 1"],
    )
  })
}

for (const surface of SURFACE_NAMES) {
  test(`${surface}: a link whose href sanitisation removed is plain text, not an anchor`, () => {
    const { hostile } = RENDERED[surface]
    const anchors = openingTags(hostile, "a")
    assert.deepEqual(
      anchors.map((attrs) => attrs.get("href")),
      ["https://gallica.bnf.fr/ark:/12148/bpt6k1"],
      "only the https link may render as an anchor",
    )
    assert.match(hostile, /piege/, "the text of the removed link stays visible")
  })
}

test("notes: the footnote list is numbered, like docs and chat, not dashed", () => {
  const { blocks } = RENDERED.notes
  const lists = [...blocks.matchAll(/<ol\b[^>]*>([\s\S]*?)<\/ol>/g)]
  assert.equal(lists.length, 2)
  for (const [, items] of lists) {
    for (const [tag] of items.matchAll(/<li\b[^>]*>/g)) {
      const classes = attributes(tag).get("class") ?? ""
      assert.doesNotMatch(classes, /content-\[/, "an ordered item carries the em-dash bullet")
      assert.doesNotMatch(classes, /(^|\s)flex(\s|$)/, "display:flex removes the list marker")
    }
  }
})
