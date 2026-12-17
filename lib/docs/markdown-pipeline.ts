// lib/docs/markdown-pipeline.ts
// The react-markdown options of a documentation page, in one place: the route's
// renderer (components/layouts/docs/markdown.tsx) and the content test both
// import this object, so the test exercises exactly what ships.
//
// Raw HTML is never parsed (no rehype-raw), and react-markdown's default
// `urlTransform` drops `javascript:` and other unsafe URL schemes; both are
// left at their defaults on purpose. `rehype-sanitize` stays as a second layer
// should raw HTML ever be enabled. It protects nothing today (the only change
// it makes to this pipeline's output is a second `user-content-` prefix on
// footnote ids; evidence in the WP18.6 fix2 sanitiser probe log).

import type { Options } from "react-markdown"
import remarkGfm from "remark-gfm"
import rehypeSanitize from "rehype-sanitize"

export const DOCS_MARKDOWN_PIPELINE = {
  remarkPlugins: [remarkGfm],
  rehypePlugins: [rehypeSanitize],
} as const satisfies Pick<Options, "remarkPlugins" | "rehypePlugins">
