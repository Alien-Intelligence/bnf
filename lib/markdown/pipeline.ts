// lib/markdown/pipeline.ts
// The react-markdown plugin set shared by every markdown surface of the app
// (documentation pages, notes, chat messages). A surface adds only its own
// `components`; the route/page and the tests import this same object.
//
// WHO DOES WHAT:
//  - react-markdown's default `urlTransform` neutralises URL schemes
//    (`javascript:`, `data:`, `vbscript:`): that is why none is set here.
//  - rehype-sanitize (with MARKDOWN_SANITIZE_SCHEMA) drops raw-HTML text and
//    attributes: without it, `<script>` or `<b onclick>` in the source would
//    show up as literal text, and a blocked link would keep an empty `href=""`.
//  - remark-rehype owns the `user-content-` prefix of footnote ids and hrefs;
//    the sanitiser must not prefix again (see sanitize-schema.ts).
//  - Raw HTML is never turned into elements: there is no `rehype-raw` and
//    `allowDangerousHtml` is off. `assertNoRawHtml` fails the test suite if
//    that changes, because raw HTML needs a sanitiser schema designed for it.

import type { Options } from "react-markdown"
import remarkGfm from "remark-gfm"
import rehypeSanitize from "rehype-sanitize"
import { MARKDOWN_SANITIZE_SCHEMA } from "./sanitize-schema"

export const MARKDOWN_PIPELINE = {
  remarkPlugins: [remarkGfm],
  rehypePlugins: [[rehypeSanitize, MARKDOWN_SANITIZE_SCHEMA]],
} as const satisfies Pick<Options, "remarkPlugins" | "rehypePlugins">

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

/** Throws when a pipeline would render raw HTML. Pure: it only reads the config. */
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
