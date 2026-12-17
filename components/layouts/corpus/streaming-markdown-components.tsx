// components/layouts/corpus/streaming-markdown-components.tsx
// The element overrides of a chat message body. Kept apart from
// streaming-markdown.tsx (which needs the i18n runtime) so tests can render
// them directly.

import type { Components } from "react-markdown"
import { LayoutMarkdownAnchor } from "@/components/layouts/markdown/anchor"
import { headingClass } from "@/lib/markdown/props"

// Compact, dark-appropriate element styling for the chat bubble. Margins are
// collapsed on the first/last child so the bubble stays tight.
// `id` is forwarded on `a`, `li` and `h2`: footnote references, notes and the
// footnote label are linked by id, and a component that drops it breaks them.
// The footnote label (h2) keeps its `sr-only` class.
export const CHAT_MD_COMPONENTS: Components = {
  p: ({ children }) => (
    <p className="my-2 first:mt-0 last:mb-0 whitespace-pre-wrap">{children}</p>
  ),
  strong: ({ children }) => (
    <strong className="font-semibold text-foreground">{children}</strong>
  ),
  em: ({ children }) => <em className="italic">{children}</em>,
  a: (props) => <LayoutMarkdownAnchor {...props} />,
  ul: ({ children }) => (
    <ul className="my-2 ml-4 list-disc space-y-1 first:mt-0 last:mb-0 marker:text-muted-foreground">
      {children}
    </ul>
  ),
  ol: ({ children }) => (
    <ol className="my-2 ml-4 list-decimal space-y-1 first:mt-0 last:mb-0 marker:text-muted-foreground">
      {children}
    </ol>
  ),
  li: ({ id, children }) => (
    <li id={id} className="pl-0.5">
      {children}
    </li>
  ),
  h1: ({ children }) => (
    <h2 className="mb-1.5 mt-3 text-[15px] font-semibold first:mt-0">{children}</h2>
  ),
  h2: ({ id, className, children }) => (
    <h2 id={id} className={headingClass(className, "mb-1.5 mt-3 text-[14px] font-semibold first:mt-0")}>
      {children}
    </h2>
  ),
  h3: ({ children }) => (
    <h3 className="mb-1 mt-2.5 text-[13px] font-semibold first:mt-0">{children}</h3>
  ),
  hr: () => <hr className="my-3 border-border" />,
  blockquote: ({ children }) => (
    <blockquote className="my-2 border-l-2 border-border pl-3 text-muted-foreground">
      {children}
    </blockquote>
  ),
  code: ({ children }) => (
    <code className="rounded bg-secondary px-1 py-0.5 font-mono text-[11.5px]">
      {children}
    </code>
  ),
  pre: ({ children }) => (
    <pre className="my-2 overflow-x-auto rounded-md bg-secondary p-3 font-mono text-[11.5px] leading-relaxed">
      {children}
    </pre>
  ),
  table: ({ children }) => (
    <div className="my-2.5 overflow-x-auto">
      <table className="w-full border-collapse text-[12px]">{children}</table>
    </div>
  ),
  th: ({ children }) => (
    <th className="border-b border-border px-2 py-1.5 text-left align-bottom font-mono text-[10px] font-medium uppercase tracking-wide whitespace-nowrap text-muted-foreground">
      {children}
    </th>
  ),
  td: ({ children }) => (
    <td className="border-b border-border/60 px-2 py-1.5 align-top text-neutral-200">
      {children}
    </td>
  ),
}
