// lib/markdown/pipeline.test.ts
// The shared markdown pipeline (lib/markdown/pipeline.ts) that docs pages, notes
// and chat messages render through. react-dom/server cannot load under the
// react-server condition this suite runs with, so a page is parsed by calling
// ReactMarkdown directly and the element tree is inspected, text nodes included.
// Each checker is also run against a deliberately broken config (the "controls"):
// a check that cannot go red proves nothing.

import { test } from "node:test"
import assert from "node:assert/strict"
import { readFileSync } from "node:fs"
import path from "node:path"
import { createElement, isValidElement, type ReactElement, type ReactNode } from "react"
import ReactMarkdown, { type Components, type Options } from "react-markdown"
import remarkGfm from "remark-gfm"
import rehypeSanitize from "rehype-sanitize"

import { NOTE_MD_COMPONENTS } from "@/components/cards/notes/note-body-components"
import { CHAT_MD_COMPONENTS as CHAT_COMPONENTS } from "@/components/layouts/corpus/streaming-markdown-components"
import { docsComponents } from "@/components/layouts/docs/markdown-components"
import { linkTargetProps } from "./links"
import { assertNoRawHtml, markdownPipeline, type MarkdownLabels } from "./pipeline"
import { anchorProps, headingClass } from "./props"

type ElementProps = { children?: ReactNode; [prop: string]: unknown }
type Config = Pick<Options, "remarkPlugins" | "rehypePlugins" | "urlTransform" | "remarkRehypeOptions">

const FR: MarkdownLabels = {
  footnoteLabel: "Notes de bas de page",
  footnoteBackLabel: (n) => `Retour à la référence ${n}`,
}
const EN: MarkdownLabels = {
  footnoteLabel: "Footnotes",
  footnoteBackLabel: (n) => `Back to reference ${n}`,
}
/** The pipeline of one block, as the surfaces build it with useMarkdownPipeline(). */
const block = (idPrefix = "a", labels: MarkdownLabels = EN) => markdownPipeline({ idPrefix, labels })
const MARKDOWN_PIPELINE = block()

const SURFACE_COMPONENTS = {
  docs: docsComponents((props) => createElement("a", props)),
  notes: NOTE_MD_COMPONENTS,
  chat: CHAT_COMPONENTS,
} as const

const SURFACES = [
  "components/layouts/docs/markdown.tsx",
  "components/cards/notes/note-body.tsx",
  "components/layouts/corpus/streaming-markdown.tsx",
] as const

function parse(source: string, config: Config = MARKDOWN_PIPELINE, components?: Components): ReactNode {
  return ReactMarkdown({ children: source, ...config, components })
}

/** Resolves component elements (the surfaces' overrides) down to DOM elements. */
function expand(node: ReactNode): ReactNode {
  if (Array.isArray(node)) return node.map(expand)
  if (!isValidElement<ElementProps>(node)) return node
  if (typeof node.type === "function") {
    return expand((node.type as (props: ElementProps) => ReactNode)(node.props))
  }
  return { ...node, props: { ...node.props, children: expand(node.props.children) } } as ReactElement
}

function walk(node: ReactNode, elements: ReactElement<ElementProps>[], texts: string[]): void {
  if (Array.isArray(node)) {
    for (const child of node) walk(child, elements, texts)
  } else if (isValidElement<ElementProps>(node)) {
    elements.push(node)
    walk(node.props.children, elements, texts)
  } else if (typeof node === "string") {
    texts.push(node)
  }
}

function inspect(source: string, config?: Config, components?: Components) {
  const elements: ReactElement<ElementProps>[] = []
  const texts: string[] = []
  walk(expand(parse(source, config, components)), elements, texts)
  return { elements, texts }
}

// --- footnotes -------------------------------------------------------------

const FOOTNOTE_PAGE = "Text[^a] and more[^b].\n\n[^a]: first note\n[^b]: second note\n"

/** `#` hrefs that point at no element id. */
function danglingAnchors(source: string, config?: Config, components?: Components): string[] {
  const { elements } = inspect(source, config, components)
  const ids = new Set(elements.map((el) => el.props.id).filter((id): id is string => typeof id === "string"))
  return elements
    .map((el) => el.props.href)
    .filter((href): href is string => typeof href === "string" && href.startsWith("#"))
    .filter((href) => !ids.has(href.slice(1)))
}

test("footnote links resolve to an existing id (shared by docs, notes and chat)", () => {
  const { elements } = inspect(FOOTNOTE_PAGE)
  assert.ok(elements.filter((el) => typeof el.props.href === "string").length >= 4, "two references, two back-links")
  assert.deepEqual(danglingAnchors(FOOTNOTE_PAGE), [])
})

test("footnote links still resolve through the chat component overrides", () => {
  assert.deepEqual(danglingAnchors(FOOTNOTE_PAGE, MARKDOWN_PIPELINE, CHAT_COMPONENTS), [])
  // control: a component that drops `id` (as li did before) leaves them dangling.
  const dropsId: Components = { ...CHAT_COMPONENTS, li: ({ children }) => createElement("li", null, children) }
  assert.ok(danglingAnchors(FOOTNOTE_PAGE, MARKDOWN_PIPELINE, dropsId).length > 0)
})

// --- one id space per block ---------------------------------------------------

/** Element ids of one parsed block. */
function idsOf(source: string, config: Config, components?: Components): string[] {
  return inspect(source, config, components)
    .elements.map((el) => el.props.id)
    .filter((id): id is string => typeof id === "string")
}

test("two blocks on one page share no id, and each block's links resolve inside that block", () => {
  for (const [surface, components] of Object.entries(SURFACE_COMPONENTS)) {
    const first = block("A")
    const second = block("B")
    const idsFirst = idsOf(FOOTNOTE_PAGE, first, components)
    const idsSecond = idsOf(FOOTNOTE_PAGE, second, components)
    assert.ok(idsFirst.length >= 4, `${surface}: references and notes carry ids`)
    assert.deepEqual(idsFirst.filter((id) => idsSecond.includes(id)), [], `${surface}: duplicate ids across blocks`)
    // every in-page link of a block resolves among that block's own ids (never the other block's)
    for (const [own, other] of [[first, idsSecond], [second, idsFirst]] as const) {
      const ids = idsOf(FOOTNOTE_PAGE, own, components)
      const hrefs = inspect(FOOTNOTE_PAGE, own, components)
        .elements.map((el) => el.props.href)
        .filter((href): href is string => typeof href === "string" && href.startsWith("#"))
      assert.ok(hrefs.length >= 4)
      for (const href of hrefs) {
        assert.ok(ids.includes(href.slice(1)), `${surface}: ${href} resolves to its own block`)
        assert.ok(!other.includes(href.slice(1)), `${surface}: ${href} points into the other block`)
      }
    }
  }
})

test("control: blocks built with one shared prefix (the pre-fix pipeline) collide on every footnote id", () => {
  const shared: Config = { ...block("A"), remarkRehypeOptions: { clobberPrefix: "user-content-" } }
  const ids = idsOf(FOOTNOTE_PAGE, shared)
  assert.ok(ids.length >= 4)
  // a second block rendered with the same options has exactly the same ids
  assert.deepEqual(idsOf(FOOTNOTE_PAGE, shared), ids)
})

test("the footnote section heading id is scoped to its block too", () => {
  assert.ok(idsOf(FOOTNOTE_PAGE, block("A")).includes("user-content-A-footnote-label"))
  assert.ok(!idsOf(FOOTNOTE_PAGE, block("A")).includes("footnote-label"))
})

test("an id prefix with no usable character is refused", () => {
  assert.throws(() => block(":::"), /no usable character/)
  assert.equal(block(":R1:").remarkRehypeOptions.clobberPrefix, "user-content-R1-")
})

// --- footnote labels and accessible names -------------------------------------

/** The footnote section's heading text and its back-links' accessible names. */
function footnoteTexts(labels: MarkdownLabels, components: Components) {
  const { elements, texts } = inspect(FOOTNOTE_PAGE, block("A", labels), components)
  const heading = elements.find((el) => el.type === "h2")
  const backLinks = elements.filter((el) => el.type === "a" && "data-footnote-backref" in el.props)
  return { heading, backLinks, texts }
}

test("the footnote section heading and back-link names are in the page's language, on every surface", () => {
  for (const [surface, components] of Object.entries(SURFACE_COMPONENTS)) {
    for (const [labels, label, back] of [
      [FR, "Notes de bas de page", "Retour à la référence 1"],
      [EN, "Footnotes", "Back to reference 1"],
    ] as const) {
      const { heading, backLinks, texts } = footnoteTexts(labels, components)
      assert.ok(texts.includes(label), `${surface}: heading text ${label}`)
      assert.ok(!(labels === FR && texts.includes("Footnotes")), `${surface}: no English default on a French page`)
      assert.equal(heading?.props.className, "sr-only", `${surface}: the heading stays visually hidden`)
      assert.equal(backLinks[0]?.props["aria-label"], back, `${surface}: back-link name`)
    }
  }
})

test("anchorProps keeps the footnote attributes and nothing else; headingClass hides only the footnote label", () => {
  assert.deepEqual(
    anchorProps({
      id: "x", "aria-label": "n", "aria-describedby": "d", "data-footnote-ref": true, href: "#y", node: {}, onClick: 1,
    }),
    { id: "x", "aria-label": "n", "aria-describedby": "d", "data-footnote-ref": true },
  )
  assert.equal(headingClass("sr-only", "text-xl"), "sr-only")
  assert.equal(headingClass(undefined, "text-xl"), "text-xl")
})

test("surface overrides forward id and the accessible attributes of footnote links", () => {
  for (const [surface, components] of Object.entries(SURFACE_COMPONENTS)) {
    const { elements } = inspect(FOOTNOTE_PAGE, block("A"), components)
    const refs = elements.filter((el) => el.type === "a" && "data-footnote-ref" in el.props)
    assert.ok(refs.length >= 2, `${surface}: references`)
    assert.ok(refs.every((el) => typeof el.props.id === "string"), `${surface}: reference id`)
    const ids = new Set(elements.map((el) => el.props.id))
    assert.ok(
      refs.every((el) => typeof el.props["aria-describedby"] === "string" && ids.has(el.props["aria-describedby"])),
      `${surface}: aria-describedby names the footnote heading of its own block`,
    )
    const backs = elements.filter((el) => el.type === "a" && "data-footnote-backref" in el.props)
    assert.ok(backs.length >= 2 && backs.every((el) => typeof el.props["aria-label"] === "string"), `${surface}: back-link name`)
    assert.ok(elements.filter((el) => el.type === "li").every((el) => typeof el.props.id === "string"), `${surface}: li id`)
  }
})

test("note body overrides: removing id from li or h2, or the footnote attributes from a, goes red", () => {
  const withoutId: Components = { ...NOTE_MD_COMPONENTS, li: ({ children }) => createElement("li", null, children) }
  assert.deepEqual(danglingAnchors(FOOTNOTE_PAGE, MARKDOWN_PIPELINE, NOTE_MD_COMPONENTS), [])
  assert.ok(danglingAnchors(FOOTNOTE_PAGE, MARKDOWN_PIPELINE, withoutId).length > 0)
  const plainA: Components = { ...NOTE_MD_COMPONENTS, a: ({ href, children }) => createElement("a", { href }, children) }
  const names = (components: Components) =>
    inspect(FOOTNOTE_PAGE, MARKDOWN_PIPELINE, components).elements.filter((el) => el.props["aria-label"] !== undefined)
  assert.ok(names(NOTE_MD_COMPONENTS).length >= 2)
  assert.equal(names(plainA).length, 0)
})

test("control: the default sanitiser schema leaves footnote links dangling", () => {
  const withDefaultSchema: Config = { remarkPlugins: [remarkGfm], rehypePlugins: [rehypeSanitize] }
  assert.ok(danglingAnchors(FOOTNOTE_PAGE, withDefaultSchema).length > 0)
})

test("every markdown surface renders through the shared pipeline and owns no sanitiser of its own", () => {
  for (const file of SURFACES) {
    const source = readFileSync(path.join(process.cwd(), file), "utf8")
    assert.match(source, /useMarkdownPipeline\(\)/, `${file} must build its pipeline with useMarkdownPipeline()`)
    assert.match(source, /\.\.\.pipeline\b/, `${file} must spread the pipeline`)
    assert.doesNotMatch(source, /from "rehype-sanitize"|rehypePlugins=\{/, `${file} must not configure plugins itself`)
  }
})

// --- raw HTML and URL schemes ---------------------------------------------

const RAW_HTML = [
  "<script>alert(1)</script>",
  "<b onclick=alert(2)>bold</b>",
  "<img src=x onerror=alert(3)>",
  '<span style="color:red">styled</span>',
]
const LEAK = /<\/?(script|b|img|span)|onclick|onerror|alert\(/i

/** What a raw-HTML page leaves behind: elements, event props, or literal text. */
function rawHtmlLeaks(config?: Config): string[] {
  const leaks: string[] = []
  for (const html of RAW_HTML) {
    const { elements, texts } = inspect(`# T\n\n${html}\n`, config)
    for (const el of elements) {
      if (["script", "b", "img", "span"].includes(String(el.type))) leaks.push(`element <${String(el.type)}>`)
      for (const name of Object.keys(el.props)) if (/^on/i.test(name)) leaks.push(`prop ${name}`)
    }
    for (const text of texts) if (LEAK.test(text)) leaks.push(`text ${JSON.stringify(text)}`)
  }
  return leaks
}

test("raw HTML leaves no element and no literal text", () => {
  assert.deepEqual(rawHtmlLeaks(), [])
})

test("control: with ONLY the sanitiser removed, raw HTML shows up as literal text", () => {
  const withoutSanitiser: Config = { remarkPlugins: [remarkGfm], rehypePlugins: [] }
  assert.ok(rawHtmlLeaks(withoutSanitiser).length > 0)
})

const DANGEROUS_LINKS = [
  "[a](javascript:alert(1))",
  "[b](JaVaScRiPt:alert(2))",
  "[c](data:text/html;base64,PHNjcmlwdD5hbGVydCgzKTwvc2NyaXB0Pg==)",
  "[d](vbscript:msgbox(4))",
]

/** Links whose href attribute survived at all (it must be absent, not empty). */
function survivingHrefs(config?: Config): string[] {
  const kept: string[] = []
  for (const link of DANGEROUS_LINKS) {
    for (const el of inspect(link, config).elements) {
      if (el.type === "a" && "href" in el.props) kept.push(`${link} -> ${JSON.stringify(el.props.href)}`)
    }
  }
  return kept
}

test("javascript:, data: and vbscript: links come out with no href attribute", () => {
  assert.deepEqual(survivingHrefs(), [])
})

const DANGEROUS_SCHEME = /^(javascript|data|vbscript):/i

/** Hrefs that still carry a dangerous scheme. */
function dangerousSchemes(config?: Config): string[] {
  const found: string[] = []
  for (const link of DANGEROUS_LINKS) {
    for (const el of inspect(link, config).elements) {
      const href = el.props.href
      if (typeof href === "string" && DANGEROUS_SCHEME.test(href.replace(/[\s\u0000-\u001f]/g, ""))) found.push(href)
    }
  }
  return found
}

test("schemes are blocked by two independent layers: urlTransform and the sanitiser", () => {
  const identity = (url: string) => url
  const noSanitiser: Config = { remarkPlugins: [remarkGfm], rehypePlugins: [] }
  assert.deepEqual(dangerousSchemes(), [])
  // each layer alone is enough...
  assert.deepEqual(dangerousSchemes({ ...MARKDOWN_PIPELINE, urlTransform: identity }), [])
  assert.deepEqual(dangerousSchemes(noSanitiser), [])
  // ...and the control: with both gone the dangerous hrefs come through.
  assert.ok(dangerousSchemes({ ...noSanitiser, urlTransform: identity }).length > 0)
})

test("control: with ONLY the sanitiser removed, a blocked link keeps an empty href attribute", () => {
  assert.ok(survivingHrefs({ remarkPlugins: [remarkGfm], rehypePlugins: [] }).length > 0)
})

// --- raw-HTML guard ----------------------------------------------------------

test("the shared pipeline has no raw-HTML plugin, and the guard bites when one is added", () => {
  assert.doesNotThrow(() => assertNoRawHtml(MARKDOWN_PIPELINE))
  function rehypeRaw() {
    return undefined
  }
  const message = /requires a sanitiser with a schema/
  assert.throws(() => assertNoRawHtml({ rehypePlugins: [...MARKDOWN_PIPELINE.rehypePlugins, rehypeRaw] }), message)
  assert.throws(() => assertNoRawHtml({ rehypePlugins: [[rehypeRaw, {}]] }), message)
  assert.throws(() => assertNoRawHtml({ remarkRehypeOptions: { allowDangerousHtml: true } }), message)
})

// --- links -------------------------------------------------------------------

test("in-page anchors stay in the page; other links open in a new tab", () => {
  assert.deepEqual(linkTargetProps("#user-content-fn-a"), {})
  assert.deepEqual(linkTargetProps("https://gallica.bnf.fr/x"), { target: "_blank", rel: "noopener noreferrer" })
  assert.deepEqual(linkTargetProps(undefined), { target: "_blank", rel: "noopener noreferrer" })
})
