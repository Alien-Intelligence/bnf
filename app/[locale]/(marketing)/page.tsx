// app/[locale]/(marketing)/page.tsx
// The locale root: the public landing for anonymous visitors. A signed-in
// visitor never sees it — they go straight to their projects, in their locale,
// through the same session helper every other page uses. Static content, so
// there is no client.tsx (playbook/page-client-split "Static pages").

import type { Metadata } from "next"
import { getTranslations, setRequestLocale } from "next-intl/server"
import { LayoutMarketingAudience } from "@/components/layouts/marketing/audience"
import { LayoutMarketingCta } from "@/components/layouts/marketing/cta"
import { LayoutMarketingHero } from "@/components/layouts/marketing/hero"
import { LayoutMarketingSteps } from "@/components/layouts/marketing/steps"
import { CardMarketingVideoSlot } from "@/components/cards/marketing/video-slot"
import { redirect } from "@/i18n/navigation"
import { findSessionUser } from "@/lib/auth-helpers"
import { localePrefixedPath } from "@/lib/auth-redirect"
import { APP_LOCALES, HREFLANG_DEFAULT, LANDING_VIDEO, OG_IMAGE_SIZE, OG_LOCALE, ROUTES } from "@/lib/constants"
import { routing, type AppLocale } from "@/i18n/routing"

type LandingParams = { params: Promise<{ locale: string }> }

function asAppLocale(locale: string): AppLocale {
  const known = routing.locales.find((l) => l === locale)
  if (!known) throw new Error(`Unsupported locale "${locale}"`)
  return known
}

export async function generateMetadata({ params }: LandingParams): Promise<Metadata> {
  const locale = asAppLocale((await params).locale)
  const t = await getTranslations({ locale, namespace: "landing.meta" })
  const title = t("title")
  const description = t("description")
  const image = {
    url: localePrefixedPath(ROUTES.ogImage, locale),
    ...OG_IMAGE_SIZE,
    alt: t("siteName"),
  }

  return {
    title: { absolute: title },
    description,
    alternates: {
      canonical: localePrefixedPath(ROUTES.root, locale),
      languages: {
        ...Object.fromEntries(APP_LOCALES.map((l) => [l, localePrefixedPath(ROUTES.root, l)])),
        [HREFLANG_DEFAULT]: localePrefixedPath(ROUTES.root, routing.defaultLocale),
      },
    },
    openGraph: {
      type: "website",
      siteName: t("siteName"),
      locale: OG_LOCALE[locale],
      title,
      description,
      url: localePrefixedPath(ROUTES.root, locale),
      images: [image],
    },
    twitter: { card: "summary_large_image", title, description, images: [image] },
  }
}

export default async function LandingPage({ params }: LandingParams) {
  const locale = asAppLocale((await params).locale)
  setRequestLocale(locale)

  const user = await findSessionUser()
  if (user) redirect({ href: ROUTES.projects, locale })

  return (
    <>
      <LayoutMarketingHero />
      <section className="mx-auto w-full max-w-6xl px-6 py-8">
        <CardMarketingVideoSlot video={LANDING_VIDEO} />
      </section>
      <LayoutMarketingSteps />
      <LayoutMarketingAudience />
      <LayoutMarketingCta />
    </>
  )
}
