// components/layouts/docs/markdown.tsx
// LayoutDocsMarkdown — renders one documentation page's markdown. A server
// component: the page is static, nothing here needs the client. The content is
// our own, but it still goes through rehype-sanitize, like every other
// markdown surface of the app. In-app links (`/docs/...`) go through the
// locale-aware Link so the `as-needed` prefix is honoured; anything else opens
// in a new tab.

import ReactMarkdown, { type Components } from "react-markdown"
import remarkGfm from "remark-gfm"
import rehypeSanitize from "rehype-sanitize"
import { Link } from "@/i18n/navigation"

const DOCS_MD_COMPONENTS: Components = {
  h1: ({ children }) => (
    <h1 className="mb-4 text-3xl font-semibold tracking-tight text-foreground">{children}</h1>
  ),
  h2: ({ children }) => (
    <h2 className="mb-3 mt-10 text-xl font-semibold tracking-tight text-foreground">{children}</h2>
  ),
  h3: ({ children }) => (
    <h3 className="mb-2 mt-6 text-base font-semibold text-foreground">{children}</h3>
  ),
  p: ({ children }) => <p className="mb-4 text-sm leading-7 text-neutral-200">{children}</p>,
  ul: ({ children }) => (
    <ul className="mb-4 list-disc space-y-1.5 pl-6 text-sm leading-7 text-neutral-200 marker:text-brand-teal">
      {children}
    </ul>
  ),
  ol: ({ children }) => (
    <ol className="mb-4 list-decimal space-y-1.5 pl-6 text-sm leading-7 text-neutral-200 marker:text-muted-foreground">
      {children}
    </ol>
  ),
  blockquote: ({ children }) => (
    <blockquote className="my-5 border-l-2 border-brand-teal pl-4 text-sm italic text-muted-foreground">
      {children}
    </blockquote>
  ),
  strong: ({ children }) => <strong className="font-semibold text-foreground">{children}</strong>,
  code: ({ children }) => (
    <code className="rounded bg-muted px-1.5 py-0.5 font-mono text-xs text-brand-teal">{children}</code>
  ),
  hr: () => <hr className="my-8 border-border" />,
  table: ({ children }) => (
    <div className="my-5 overflow-x-auto">
      <table className="w-full border-collapse text-sm">{children}</table>
    </div>
  ),
  th: ({ children }) => (
    <th className="border-b border-border px-3 py-2 text-left font-medium text-foreground">{children}</th>
  ),
  td: ({ children }) => (
    <td className="border-b border-border/60 px-3 py-2 align-top text-neutral-200">{children}</td>
  ),
  a: ({ href, children }) => {
    const className = "text-brand-teal underline underline-offset-2 hover:text-brand-teal/80"
    if (href?.startsWith("/")) {
      return (
        <Link href={href} className={className}>
          {children}
        </Link>
      )
    }
    return (
      <a href={href} target="_blank" rel="noopener noreferrer" className={className}>
        {children}
      </a>
    )
  },
}

export function LayoutDocsMarkdown({ source }: { source: string }) {
  return (
    <ReactMarkdown
      remarkPlugins={[remarkGfm]}
      rehypePlugins={[rehypeSanitize]}
      components={DOCS_MD_COMPONENTS}
    >
      {source}
    </ReactMarkdown>
  )
}
