// lib/markdown/props.ts
// Props a markdown element override must forward from the hast node. Footnotes
// link elements by `id` and name their back-link with `aria-label`; an override
// that rebuilds an element from `children` alone silently breaks them.

type AnyProps = Record<string, unknown>

/** The attributes of a footnote reference / back-link that an `<a>` override must keep. */
export function anchorProps(props: object): AnyProps {
  const kept: AnyProps = {}
  for (const [name, value] of Object.entries(props)) {
    if (value === undefined) continue
    if (name === "id" || name === "aria-label" || name === "aria-describedby" || name.startsWith("data-footnote-")) {
      kept[name] = value
    }
  }
  return kept
}

/** The footnote section's heading is visually hidden (`sr-only`); every other heading gets the surface's own style. */
export function headingClass(className: unknown, surfaceClass: string): string {
  return typeof className === "string" && className.split(" ").includes("sr-only") ? "sr-only" : surfaceClass
}
