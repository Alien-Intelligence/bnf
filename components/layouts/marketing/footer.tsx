// components/layouts/marketing/footer.tsx
// LayoutMarketingFooter — the public pages' footer: the product line and the
// two entry points again.

import { useTranslations } from "next-intl"
import { Link } from "@/i18n/navigation"
import { ROUTES } from "@/lib/constants"

export function LayoutMarketingFooter() {
  const t = useTranslations("landing.footer")

  return (
    <footer className="border-t">
      <div className="mx-auto flex w-full max-w-6xl flex-col gap-3 px-6 py-8 sm:flex-row sm:items-center sm:justify-between">
        <span className="font-mono text-[11px] text-muted-foreground">{t("line")}</span>
        <nav className="flex gap-4 text-sm text-muted-foreground">
          <Link href={ROUTES.signIn} className="hover:text-foreground">
            {t("signIn")}
          </Link>
          <Link href={ROUTES.demo} className="hover:text-foreground">
            {t("requestDemo")}
          </Link>
        </nav>
      </div>
    </footer>
  )
}
