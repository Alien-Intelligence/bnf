// components/layouts/markdown/anchor.tsx
// LayoutMarkdownAnchor — the link of a markdown block (notes, chat): in-page
// `#` anchors stay in the tab, anything else opens in a new one. It forwards the
// footnote attributes (id, aria-label, aria-describedby, data-footnote-*) that
// the footnote links and their accessible names depend on. A link whose `href`
// sanitisation removed (`javascript:`) is no link: it renders as its text.

import type { ComponentProps } from "react"
import { linkTargetProps } from "@/lib/markdown/links"
import { anchorProps } from "@/lib/markdown/props"

export function LayoutMarkdownAnchor(props: ComponentProps<"a">) {
  const { href, children } = props
  if (href === undefined) return <>{children}</>
  return (
    <a
      {...anchorProps(props)}
      href={href}
      {...linkTargetProps(href)}
      className="text-brand-teal underline underline-offset-2 hover:text-brand-teal/80"
    >
      {children}
    </a>
  )
}
