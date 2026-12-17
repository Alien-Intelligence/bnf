// lib/markdown/links.ts
// How a rendered markdown link behaves. An in-page `#anchor` (footnotes, back
// links) stays in the page; everything else opens in a new tab.

export type LinkTargetProps = { target?: "_blank"; rel?: string }

export function linkTargetProps(href: string | undefined): LinkTargetProps {
  if (href?.startsWith("#")) return {}
  return { target: "_blank", rel: "noopener noreferrer" }
}
