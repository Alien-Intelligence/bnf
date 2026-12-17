// app/[locale]/docs/page.tsx
// The documentation index: every page, in reading order. PUBLIC by design — no
// session read, no auth guard (proxy.ts only negotiates the locale and gates
// nothing), so visitors without an account can read how the product works.

import type { Metadata } from "next"
import { getTranslations, setRequestLocale } from "next-intl/server"
import { notFound } from "next/navigation"
import { CardDocsEntry } from "@/components/cards/docs/entry"
import { LayoutDocsPage } from "@/components/layouts/docs/page"
import { DOC_SLUGS } from "@/lib/constants"
import { isAppLocale } from "@/lib/docs/content"
import { routing } from "@/i18n/routing"

export const dynamicParams = false

export function generateStaticParams() {
  return routing.locales.map((locale) => ({ locale }))
}

export async function generateMetadata({
  params,
}: {
  params: Promise<{ locale: string }>
}): Promise<Metadata> {
  const { locale } = await params
  if (!isAppLocale(locale)) notFound()
  const t = await getTranslations({ locale, namespace: "docs" })
  return { title: t("title"), description: t("subtitle") }
}

export default async function DocsIndexPage({
  params,
}: {
  params: Promise<{ locale: string }>
}) {
  const { locale } = await params
  if (!isAppLocale(locale)) notFound()
  setRequestLocale(locale)
  const t = await getTranslations({ locale, namespace: "docs" })

  return (
    <LayoutDocsPage activeSlug={null}>
      <h1 className="mb-2 text-3xl font-semibold tracking-tight">{t("title")}</h1>
      <p className="mb-8 text-sm text-muted-foreground">{t("subtitle")}</p>
      <div className="grid gap-4 sm:grid-cols-2">
        {DOC_SLUGS.map((slug) => (
          <CardDocsEntry
            key={slug}
            slug={slug}
            title={t(`pages.${slug}.title`)}
            summary={t(`pages.${slug}.summary`)}
          />
        ))}
      </div>
    </LayoutDocsPage>
  )
}
