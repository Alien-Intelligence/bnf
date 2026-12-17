// The root `/` path is rewritten by the next-intl proxy (proxy.ts) to the
// default locale, so app/[locale]/(marketing)/page.tsx renders for it: the
// public landing for anonymous visitors, a redirect to /projects for
// signed-in ones. This file only satisfies Next.js's requirement for a page at
// the root segment; it is never rendered in normal operation.
export default function RootPage() {
  return null
}
