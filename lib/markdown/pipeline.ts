// lib/markdown/pipeline.ts
// The react-markdown plugin set shared by every markdown surface of the app
// (documentation pages, notes, chat messages). A surface adds only its own
// `components`; it gets the plugin set from `useMarkdownPipeline()` (which calls
// `markdownPipeline` with the block's own id prefix and the translated labels).
//
// WHO DOES WHAT:
//  - react-markdown's default `urlTransform` neutralises URL schemes
//    (`javascript:`, `data:`, `vbscript:`): that is why none is set here.
//  - rehype-sanitize (with MARKDOWN_SANITIZE_SCHEMA) drops raw-HTML text and
//    attributes: without it, `<script>` or `<b onclick>` in the source would
//    show up as literal text, and a blocked link would keep an empty `href=""`.
//  - remark-rehype owns the prefix of footnote ids and hrefs (`clobberPrefix`,
//    unique per block); the sanitiser must not prefix again (see sanitize-schema.ts).
//  - Raw HTML is never turned into elements: there is no `rehype-raw` and
//    `allowDangerousHtml` is off. `assertNoRawHtml` fails the test suite if
//    that changes, because raw HTML needs a sanitiser schema designed for it.

import type { Options } from "react-markdown"
import remarkGfm from "remark-gfm"
import rehypeSanitize from "rehype-sanitize"
import { MARKDOWN_SANITIZE_SCHEMA } from "./sanitize-schema"

/** Natural-language strings remark-rehype writes into the footnote section. */
export interface MarkdownLabels {
  /** Visually hidden heading of the footnote section. */
  footnoteLabel: string
  /** Accessible name of a footnote's back-link: footnote number `reference` (from 1), its `rereference`-th call (from 1). */
  footnoteBackLabel: (reference: number, rereference: number) => string
}

export interface MarkdownPipelineOptions {
  /**
   * Unique per rendered markdown block (React `useId()`): footnote ids and
   * hrefs are prefixed with it, so two blocks on one page never share an id and
   * a reference always jumps to its own block's note.
   */
  idPrefix: string
  labels: MarkdownLabels
}

/** DOM ids may carry `:` or `«»` (useId); keep the prefix to characters that are safe in a fragment and a selector. */
function safeIdPrefix(idPrefix: string): string {
  const safe = idPrefix.replace(/[^A-Za-z0-9_-]/g, "")
  if (safe === "") throw new Error(`Markdown idPrefix ${JSON.stringify(idPrefix)} has no usable character`)
  return `user-content-${safe}-`
}

type HastNode = { type: string; tagName?: string; properties?: Record<string, unknown>; children?: HastNode[] }

/**
 * remark-rehype gives the footnote section heading the fixed id `footnote-label`
 * (outside `clobberPrefix`) and points every reference's `aria-describedby` at
 * it: two blocks on a page would share it. Scope the id and its references to
 * the block like every other footnote id.
 */
function rehypeScopeFootnoteLabel({ prefix }: { prefix: string }) {
  const label = `${prefix}footnote-label`
  // `aria-describedby` is a token list: hast holds it as an array.
  const rescope = (value: unknown): unknown =>
    value === "footnote-label" ? label : Array.isArray(value) ? value.map(rescope) : value
  const scope = (node: HastNode): void => {
    const props = node.properties
    if (props?.id === "footnote-label") props.id = label
    if (props?.ariaDescribedBy !== undefined) props.ariaDescribedBy = rescope(props.ariaDescribedBy)
    node.children?.forEach(scope)
  }
  return scope
}

/** The plugin set and footnote options for ONE markdown block of a surface. */
export function markdownPipeline({ idPrefix, labels }: MarkdownPipelineOptions) {
  const prefix = safeIdPrefix(idPrefix)
  return {
    remarkPlugins: [remarkGfm],
    rehypePlugins: [
      [rehypeSanitize, MARKDOWN_SANITIZE_SCHEMA],
      [rehypeScopeFootnoteLabel, { prefix }],
    ],
    remarkRehypeOptions: {
      clobberPrefix: prefix,
      footnoteLabel: labels.footnoteLabel,
      // remark-rehype counts references from 0; the labels speak of "reference 1".
      footnoteBackLabel: (referenceIndex: number, rereferenceIndex: number) =>
        labels.footnoteBackLabel(referenceIndex + 1, rereferenceIndex),
    },
  } as const satisfies Pick<Options, "remarkPlugins" | "rehypePlugins" | "remarkRehypeOptions">
}

type PipelineShape = {
  rehypePlugins?: Options["rehypePlugins"]
  remarkRehypeOptions?: Options["remarkRehypeOptions"]
}

/** Names of the plugin functions that turn raw HTML into elements. */
const RAW_HTML_PLUGIN_NAMES = ["rehypeRaw", "raw"]

function pluginName(entry: unknown): string {
  const plugin = Array.isArray(entry) ? entry[0] : entry
  return typeof plugin === "function" ? plugin.name : ""
}

/**
 * Throws when a pipeline would render raw HTML. Pure: it only reads the config.
 * A test tripwire, not a runtime guard: nothing calls it while the app renders.
 */
export function assertNoRawHtml(pipeline: PipelineShape): void {
  const raw = (pipeline.rehypePlugins ?? []).map(pluginName).find((n) => RAW_HTML_PLUGIN_NAMES.includes(n))
  if (raw !== undefined || pipeline.remarkRehypeOptions?.allowDangerousHtml === true) {
    throw new Error(
      "A markdown pipeline renders raw HTML (rehype-raw / allowDangerousHtml). " +
        "Adding rehype-raw requires a sanitiser with a schema built for it (rehype-sanitize " +
        "configured for the elements and attributes the surface allows, and its footnote ids); " +
        "add both together, deliberately, and update this guard.",
    )
  }
}
