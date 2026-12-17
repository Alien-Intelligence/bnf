// components/cards/notes/note-body-components.tsx
// The element overrides of a note body. Kept apart from note-body.tsx (which
// pulls the citation pills and their icons) so tests can render them directly.

import type { Components } from "react-markdown"
import { LayoutMarkdownAnchor } from "@/components/layouts/markdown/anchor"
import { headingClass } from "@/lib/markdown/props"

// Markdown element styles ported 1:1 from the prototype's `mdToHtml`
// (design/BnF Corpus Research.dc.html lines 1582-1604): `###` is a mono
// uppercase eyebrow, `##` a weighted heading, unordered list items carry a teal em-dash,
// and blockquotes get the teal left rule. GFM (tables, etc.) still flows through
// react-markdown, so agent notes richer than the prototype keep rendering.
// The dash and its `flex` layout sit on the `ul`: on an `li` they would also strip
// the numbers of an ordered list (the footnotes).
export const NOTE_MD_COMPONENTS: Components = {
  h1: ({ children }) => (
    <h1 className="mb-2.5 mt-7 text-[21px] font-semibold tracking-tight text-foreground first:mt-0">
      {children}
    </h1>
  ),
  h2: ({ id, className, children }) => (
    <h2
      id={id}
      className={headingClass(className, "mb-2.5 mt-6 text-[17px] font-semibold tracking-tight text-foreground first:mt-0")}
    >
      {children}
    </h2>
  ),
  h3: ({ children }) => (
    <h3 className="mb-2 mt-6 font-mono text-xs uppercase tracking-wide text-muted-foreground first:mt-0">
      {children}
    </h3>
  ),
  h4: ({ children }) => (
    <h4 className="mb-1.5 mt-4 text-sm font-semibold text-foreground">{children}</h4>
  ),
  p: ({ children }) => (
    <p className="mb-3 text-sm leading-[1.7] text-neutral-200">{children}</p>
  ),
  ul: ({ children }) => (
    <ul className="my-2 flex list-none flex-col gap-1.75 pl-0 [&>li]:flex [&>li]:gap-2.5 [&>li]:before:shrink-0 [&>li]:before:text-brand-teal [&>li]:before:content-['—']">
      {children}
    </ul>
  ),
  ol: ({ children }) => (
    <ol className="my-2 flex list-decimal flex-col gap-1.75 pl-5 marker:text-neutral-600">
      {children}
    </ol>
  ),
  li: ({ id, children }) => (
    <li id={id} className="text-sm leading-[1.7] text-neutral-200">
      <span className="min-w-0">{children}</span>
    </li>
  ),
  blockquote: ({ children }) => (
    <blockquote className="my-3.5 border-l-2 border-brand-teal pl-3.5 text-[13.5px] italic leading-[1.6] text-muted-foreground">
      {children}
    </blockquote>
  ),
  strong: ({ children }) => (
    <strong className="font-semibold text-foreground">{children}</strong>
  ),
  em: ({ children }) => <em className="italic text-neutral-200">{children}</em>,
  code: ({ children }) => (
    <code className="rounded bg-muted px-1.5 py-0.5 font-mono text-xs text-brand-teal">
      {children}
    </code>
  ),
  // NoteBody overrides `a` and `img` per instance: `a` maps `#cite-<n>` and
  // `#note-<n>` hrefs to pills (every other link falls back to this `a`), `img`
  // maps `#img-<n>` srcs to a folio <figure>.
  // The footnote label (h2) keeps its `sr-only` class, and `id` is forwarded on
  // `h2` and `li`: footnotes are linked by id.
  a: (props) => <LayoutMarkdownAnchor {...props} />,
  hr: () => <hr className="my-5 border-border" />,
  table: ({ children }) => (
    <div className="my-5 overflow-x-auto">
      <table className="w-full border-collapse text-[13px]">{children}</table>
    </div>
  ),
  th: ({ children }) => (
    <th className="border-b border-border px-3 py-2 text-left align-bottom font-mono text-[10.5px] font-medium uppercase tracking-wide whitespace-nowrap text-muted-foreground">
      {children}
    </th>
  ),
  td: ({ children }) => (
    <td className="border-b border-border/60 px-3 py-2.5 align-top leading-relaxed text-neutral-200">
      {children}
    </td>
  ),
}
