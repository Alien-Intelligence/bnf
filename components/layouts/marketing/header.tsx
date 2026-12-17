// components/layouts/marketing/header.tsx
// LayoutMarketingHeader — the public pages' top bar: co-brand logos linking to
// the landing, the language switch, and the two entry points (sign in, request
// a demo). Public, so it carries no session-dependent content. The row wraps:
// the French lockup + nav need 372px, more than a 320-390px phone offers, so
// the nav drops under the logos there instead of leaving the viewport.

import { useTranslations } from "next-intl"
import { LayoutSharedBrandLogos } from "@/components/layouts/shared/brand-logos"
import { LayoutSharedLangToggle } from "@/components/layouts/shared/lang-toggle"
import { buttonVariants } from "@/components/ui/button"
import { Link } from "@/i18n/navigation"
import { cn } from "@/lib/utils"
import { ROUTES } from "@/lib/constants"

export function LayoutMarketingHeader() {
  const t = useTranslations("landing.header")

  return (
    <header className="border-b bg-background/80 backdrop-blur">
      <div className="mx-auto flex min-h-14 w-full max-w-6xl flex-wrap items-center justify-between gap-x-4 gap-y-1 px-4 py-1.5 sm:px-6">
        <Link href={ROUTES.root} aria-label={t("home")} className="flex shrink-0 items-center gap-2 sm:gap-3">
          <LayoutSharedBrandLogos />
        </Link>
        <nav className="flex shrink-0 items-center gap-1 sm:gap-2">
          <LayoutSharedLangToggle />
          <Link href={ROUTES.signIn} className={cn(buttonVariants({ variant: "ghost" }), "px-1.5 sm:px-2.5")}>
            {t("signIn")}
          </Link>
          <Link href={ROUTES.demo} className={cn(buttonVariants(), "hidden sm:inline-flex")}>
            {t("requestDemo")}
          </Link>
        </nav>
      </div>
    </header>
  )
}
