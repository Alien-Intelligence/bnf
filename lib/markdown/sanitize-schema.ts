// lib/markdown/sanitize-schema.ts
// The one rehype-sanitize schema of the app: hast-util-sanitize's default with
// the id clobber prefix switched off.
//
// Why: remark-rehype already gives footnote ids AND their `#` hrefs the
// `user-content-` prefix, consistently. The default schema prefixes ids a second
// time but never touches hrefs, so `#user-content-fn-a` pointed at an element
// whose id had become `user-content-user-content-fn-a`: footnote links broke.
// The prefix exists to stop user-written ids from clobbering DOM globals; ids
// can only come from remark-rehype here (there is no rehype-raw, so raw HTML
// never reaches the tree), and that prefix does the job.

import { defaultSchema, type Options as SanitizeSchema } from "rehype-sanitize"

export const MARKDOWN_SANITIZE_SCHEMA: SanitizeSchema = {
  ...defaultSchema,
  clobberPrefix: "",
}
