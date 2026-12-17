// lib/docs/content.test.ts
// Parity of the public documentation: the slug constant, the per-locale
// markdown files and the i18n titles must describe the same set of pages in
// every locale, and each page must render. Pure test: no server, no database.

import { test } from "node:test"
import assert from "node:assert/strict"
import { readdirSync } from "node:fs"
import path from "node:path"
import { isValidElement, type ReactElement, type ReactNode } from "react"
import ReactMarkdown from "react-markdown"

import { DOC_SLUGS, DOCS_CONTENT_DIR, isDocSlug } from "@/lib/constants"
import { routing } from "@/i18n/routing"
import { DOCS_MARKDOWN_PIPELINE } from "./markdown-pipeline"
import { docFilePath, isAppLocale, loadDocSource } from "./content"
import fr from "@/messages/fr.json"
import en from "@/messages/en.json"

const MESSAGES = { fr, en } as const
const SLUG_FORMAT = /^[a-z0-9]+(?:-[a-z0-9]+)*$/
const INTERNAL_DOC_LINK = /\]\((\/docs\/[^)#\s]*)\)/g

// react-dom/server refuses to load under the react-server condition this suite
// runs with, so the page is parsed through the same react-markdown pipeline as
// the route (DOCS_MARKDOWN_PIPELINE, imported by both) and the element tree is inspected. `next build` renders them for real.
function parsePage(source: string): ReactNode {
  return ReactMarkdown({ children: source, ...DOCS_MARKDOWN_PIPELINE })
}

type ElementProps = { children?: ReactNode; [prop: string]: unknown }

/** Every element of a parsed tree, depth first. */
function elementsOf(node: ReactNode, found: ReactElement<ElementProps>[] = []): ReactElement<ElementProps>[] {
  if (Array.isArray(node)) {
    for (const child of node) elementsOf(child, found)
  } else if (isValidElement<ElementProps>(node)) {
    found.push(node)
    elementsOf(node.props.children, found)
  }
  return found
}

function headingLevels(node: ReactNode): Set<string> {
  const levels = new Set<string>()
  for (const el of elementsOf(node)) {
    if (typeof el.type === "string" && /^h[1-6]$/.test(el.type)) levels.add(el.type)
  }
  return levels
}

test("the slug constant has no duplicate and only safe file names", () => {
  assert.equal(new Set(DOC_SLUGS).size, DOC_SLUGS.length)
  for (const slug of DOC_SLUGS) assert.match(slug, SLUG_FORMAT)
})

test("only listed slugs and routing locales ever reach a file path", () => {
  assert.equal(isDocSlug("sharing"), true)
  for (const hostile of ["", "..", "../package", "sharing.md", "sharing/../x", "Sharing", "unknown"]) {
    assert.equal(isDocSlug(hostile), false, hostile)
    assert.throws(() => docFilePath("fr", hostile), /Unknown documentation slug/)
  }
  assert.equal(isAppLocale("fr"), true)
  assert.equal(isAppLocale("de"), false)
  assert.equal(isAppLocale("../fr"), false)
})

test("hostile markdown through the shipped pipeline: no script, no handler, no javascript: link (react-markdown's defaults, not rehype-sanitize)", () => {
  const hostile = [
    "# Title",
    "<script>alert(1)</script>",
    "<img src=x onerror=alert(1)>",
    '<a href="javascript:alert(1)" onclick="alert(2)">raw link</a>',
    "[markdown link](javascript:alert(3))",
    "[mixed case](JaVaScRiPt:alert(4))",
    "[data link](data:text/html;base64,PHNjcmlwdD5hbGVydCg1KTwvc2NyaXB0Pg==)",
    "![image](javascript:alert(6))",
    '<div style="background:url(javascript:alert(7))" onmouseover="alert(8)">styled</div>',
  ].join("\n\n")

  const elements = elementsOf(parsePage(hostile))
  assert.ok(elements.length > 0, "the page still renders")
  for (const el of elements) {
    assert.notEqual(el.type, "script")
    for (const [name, value] of Object.entries(el.props)) {
      assert.ok(!/^on/i.test(name), `event handler prop ${name} survived`)
      if (name === "href" || name === "src") {
        assert.ok(
          !/^\s*(javascript|data):/i.test(String(value)),
          `${name} kept a dangerous scheme: ${String(value)}`,
        )
      }
    }
  }
})

for (const locale of routing.locales) {
  test(`${locale}: the content directory holds exactly the listed slugs`, () => {
    const dir = path.join(process.cwd(), DOCS_CONTENT_DIR, locale)
    const files = readdirSync(dir).sort()
    assert.deepEqual(files, DOC_SLUGS.map((slug) => `${slug}.md`).sort())
  })

  test(`${locale}: the i18n namespace titles exactly the listed slugs`, () => {
    const { pages } = MESSAGES[locale].docs
    assert.deepEqual(Object.keys(pages).sort(), [...DOC_SLUGS].sort())
    for (const slug of DOC_SLUGS) {
      const page = pages[slug]
      assert.ok(page.title.trim() !== "", `${slug} title`)
      assert.ok(page.summary.trim() !== "", `${slug} summary`)
    }
  })

  for (const slug of DOC_SLUGS) {
    test(`${locale}/${slug}: one H1, links to listed pages only, and it renders`, async () => {
      const source = await loadDocSource(locale, slug)

      const h1s = source.split("\n").filter((line) => line.startsWith("# "))
      assert.equal(h1s.length, 1, "exactly one H1")
      assert.ok(source.startsWith("# "), "the H1 opens the page")

      for (const [, href] of source.matchAll(INTERNAL_DOC_LINK)) {
        assert.ok(isDocSlug(href.slice("/docs/".length)), `unknown docs link ${href}`)
      }

      const headings = headingLevels(parsePage(source))
      assert.ok(headings.has("h1"), "renders an h1")
      assert.ok(headings.has("h2"), "renders at least one h2")
    })
  }
}
