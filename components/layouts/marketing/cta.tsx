// components/layouts/marketing/cta.tsx
// LayoutMarketingCta — the closing call to action: request a demo, or sign in.

import { useTranslations } from "next-intl"
import { buttonVariants } from "@/components/ui/button"
import { Link } from "@/i18n/navigation"
import { ROUTES } from "@/lib/constants"

export function LayoutMarketingCta() {
  const t = useTranslations("landing.cta")

  return (
    <section className="mx-auto flex w-full max-w-6xl flex-col items-start gap-4 px-6 py-16">
      <h2 className="max-w-2xl text-3xl font-semibold leading-tight">{t("title")}</h2>
      <p className="max-w-2xl text-muted-foreground">{t("body")}</p>
      <div className="flex flex-wrap gap-3">
        <Link href={ROUTES.demo} className={buttonVariants({ size: "lg" })}>
          {t("requestDemo")}
        </Link>
        <Link href={ROUTES.signIn} className={buttonVariants({ variant: "outline", size: "lg" })}>
          {t("signIn")}
        </Link>
      </div>
    </section>
  )
}
