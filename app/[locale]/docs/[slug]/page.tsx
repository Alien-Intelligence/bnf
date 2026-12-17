// app/[locale]/docs/[slug]/page.tsx
// One documentation page, rendered from content/docs/<locale>/<slug>.md.
// PUBLIC by design (see ../page.tsx). Every locale × slug is generated at
// build time and `dynamicParams = false` turns anything else into a 404, so
// the slug constant is the whole attack surface: an unknown slug never reaches
// the filesystem.

import type { Metadata } from "next"
import { getTranslations, setRequestLocale } from "next-intl/server"
import { notFound } from "next/navigation"
import { LayoutDocsMarkdown } from "@/components/layouts/docs/markdown"
import { LayoutDocsPage } from "@/components/layouts/docs/page"
import { DOC_SLUGS, isDocSlug } from "@/lib/constants"
import { isAppLocale, loadDocSource } from "@/lib/docs/content"
import { routing } from "@/i18n/routing"

export const dynamicParams = false

type DocParams = { locale: string; slug: string }

export function generateStaticParams(): DocParams[] {
  return routing.locales.flatMap((locale) => DOC_SLUGS.map((slug) => ({ locale, slug })))
}

export async function generateMetadata({
  params,
}: {
  params: Promise<DocParams>
}): Promise<Metadata> {
  const { locale, slug } = await params
  if (!isAppLocale(locale) || !isDocSlug(slug)) notFound()
  const t = await getTranslations({ locale, namespace: "docs.pages" })
  return { title: t(`${slug}.title`), description: t(`${slug}.summary`) }
}

export default async function DocPage({ params }: { params: Promise<DocParams> }) {
  const { locale, slug } = await params
  if (!isAppLocale(locale) || !isDocSlug(slug)) notFound()
  setRequestLocale(locale)
  const source = await loadDocSource(locale, slug)

  return (
    <LayoutDocsPage activeSlug={slug}>
      <LayoutDocsMarkdown source={source} />
    </LayoutDocsPage>
  )
}
