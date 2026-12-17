// components/layouts/marketing/header.tsx
// LayoutMarketingHeader — the public pages' top bar: co-brand logos linking to
// the landing, the language switch, and the two entry points (sign in, request
// a demo). Public, so it carries no session-dependent content.

import Image from "next/image"
import { useTranslations } from "next-intl"
import { LayoutWorkspaceLangToggle } from "@/components/layouts/workspace/lang-toggle"
import { buttonVariants } from "@/components/ui/button"
import { Link } from "@/i18n/navigation"
import { BRAND_ASSET, ROUTES } from "@/lib/constants"

export function LayoutMarketingHeader() {
  const t = useTranslations("landing.header")
  const tBrand = useTranslations("brand")

  return (
    <header className="border-b bg-background/80 backdrop-blur">
      <div className="mx-auto flex h-14 w-full max-w-6xl items-center justify-between gap-4 px-6">
        <Link href={ROUTES.root} aria-label={t("home")} className="flex items-center gap-3">
          <Image
            src={BRAND_ASSET.ALIEN_LOGO.src}
            alt={tBrand("alien")}
            width={BRAND_ASSET.ALIEN_LOGO.width}
            height={BRAND_ASSET.ALIEN_LOGO.height}
            priority
            className="h-4 w-auto opacity-90"
          />
          <span className="h-5 w-px bg-border" aria-hidden />
          <Image
            src={BRAND_ASSET.BNF_LOGO.src}
            alt={tBrand("bnf")}
            width={BRAND_ASSET.BNF_LOGO.width}
            height={BRAND_ASSET.BNF_LOGO.height}
            priority
            className="h-5 w-auto opacity-90"
          />
        </Link>
        <nav className="flex items-center gap-2">
          <LayoutWorkspaceLangToggle />
          <Link href={ROUTES.signIn} className={buttonVariants({ variant: "ghost" })}>
            {t("signIn")}
          </Link>
          <Link href={ROUTES.demo} className={buttonVariants()}>
            {t("requestDemo")}
          </Link>
        </nav>
      </div>
    </header>
  )
}
