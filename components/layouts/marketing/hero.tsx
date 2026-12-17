// components/layouts/marketing/hero.tsx
// LayoutMarketingHero — the landing's first screen: what the product is, and
// the three actions (request a demo, sign in, watch the video).

import Image from "next/image"
import { useTranslations } from "next-intl"
import { buttonVariants } from "@/components/ui/button"
import { Link } from "@/i18n/navigation"
import { LANDING_VIDEO_ANCHOR, ROUTES } from "@/lib/constants"

export function LayoutMarketingHero() {
  const t = useTranslations("landing.hero")

  return (
    <section className="mx-auto flex w-full max-w-6xl flex-col gap-6 px-6 pb-12 pt-16 sm:pt-24">
      <Image src="/brand/glyph-w.svg" alt="" width={19} height={27} priority className="h-10 w-auto self-start opacity-90" />
      <span className="mono-eyebrow">{t("eyebrow")}</span>
      <h1 className="max-w-3xl text-4xl font-semibold leading-tight sm:text-5xl">{t("title")}</h1>
      <p className="max-w-2xl text-base text-muted-foreground sm:text-lg">{t("subtitle")}</p>
      <div className="flex flex-wrap items-center gap-3">
        <Link href={ROUTES.demo} className={buttonVariants({ size: "lg" })}>
          {t("requestDemo")}
        </Link>
        <Link href={ROUTES.signIn} className={buttonVariants({ variant: "outline", size: "lg" })}>
          {t("signIn")}
        </Link>
        <a href={`#${LANDING_VIDEO_ANCHOR}`} className={buttonVariants({ variant: "link", size: "lg" })}>
          {t("watchVideo")}
        </a>
      </div>
    </section>
  )
}
