// components/layouts/marketing/audience.tsx
// LayoutMarketingAudience — who the product is for.

import { useTranslations } from "next-intl"
import { CardMarketingAudience } from "@/components/cards/marketing/audience"
import { LANDING_AUDIENCES } from "@/lib/constants"

export function LayoutMarketingAudience() {
  const t = useTranslations("landing.audience")

  return (
    <section className="mx-auto flex w-full max-w-6xl flex-col gap-8 px-6 py-16">
      <div className="flex max-w-2xl flex-col gap-3">
        <span className="mono-eyebrow">{t("eyebrow")}</span>
        <h2 className="text-3xl font-semibold leading-tight">{t("title")}</h2>
        <p className="text-muted-foreground">{t("intro")}</p>
      </div>
      <div className="grid gap-4 md:grid-cols-3">
        {LANDING_AUDIENCES.map((audience) => (
          <CardMarketingAudience
            key={audience}
            title={t(`items.${audience}.title`)}
            body={t(`items.${audience}.body`)}
          />
        ))}
      </div>
    </section>
  )
}
