// components/layouts/docs/markdown.tsx
// LayoutDocsMarkdown — renders one documentation page's markdown. A server
// component: the page is static, nothing here needs the client. The content is
// our own, rendered with the shared pipeline (lib/markdown/pipeline.ts).
// In-app links (`/docs/...`) go through the
// locale-aware Link so the `as-needed` prefix is honoured; anything else opens
// in a new tab.

import ReactMarkdown from "react-markdown"
import { Link } from "@/i18n/navigation"
import { useMarkdownPipeline } from "@/lib/markdown/use-markdown-pipeline"
import { docsComponents } from "./markdown-components"

const DOCS_COMPONENTS = docsComponents(Link)

export function LayoutDocsMarkdown({ source }: { source: string }) {
  const pipeline = useMarkdownPipeline()
  return (
    <ReactMarkdown {...pipeline} components={DOCS_COMPONENTS}>
      {source}
    </ReactMarkdown>
  )
}
