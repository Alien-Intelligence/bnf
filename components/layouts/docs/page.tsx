// components/layouts/docs/page.tsx
// LayoutDocsPage — the public shell of the documentation: brand header (home,
// language switch, sign-in), a sidebar listing every page, and the article.
// Rendered without a session, so it carries nothing user-specific; the sign-in
// link is the same for everyone.

import Image from "next/image"
import { useTranslations } from "next-intl"
import type { ReactNode } from "react"
import { Link } from "@/i18n/navigation"
import { LayoutDocsMobileNav } from "@/components/layouts/docs/mobile-nav"
import { LayoutDocsPager } from "@/components/layouts/docs/pager"
import { LayoutWorkspaceLangToggle } from "@/components/layouts/workspace/lang-toggle"
import { BRAND_ASSET, DOC_SLUGS, ROUTES, type DocSlug } from "@/lib/constants"
import { cn } from "@/lib/utils"

interface LayoutDocsPageProps {
  /** The page being read; null on the index. */
  activeSlug: DocSlug | null
  children: ReactNode
}

export function LayoutDocsPage({ activeSlug, children }: LayoutDocsPageProps) {
  const t = useTranslations("docs")
  const tBrand = useTranslations("brand")

  return (
    <div className="flex min-h-screen flex-col">
      <header className="flex items-center justify-between gap-3 border-b px-4 py-3 sm:px-6">
        <Link href={ROUTES.docs} className="flex min-w-0 items-center gap-2 sm:gap-3">
          <Image
            src={BRAND_ASSET.ALIEN_LOGO.src}
            alt={tBrand("alien")}
            width={BRAND_ASSET.ALIEN_LOGO.width}
            height={BRAND_ASSET.ALIEN_LOGO.height}
            className="h-4 w-auto opacity-90 sm:h-5"
          />
          <span className="h-6 w-px bg-border" aria-hidden />
          <Image
            src={BRAND_ASSET.BNF_LOGO.src}
            alt={tBrand("bnf")}
            width={BRAND_ASSET.BNF_LOGO.width}
            height={BRAND_ASSET.BNF_LOGO.height}
            className="h-[18px] w-auto opacity-90 sm:h-5.5"
          />
        </Link>
        <div className="flex shrink-0 items-center gap-3 sm:gap-4">
          <LayoutWorkspaceLangToggle />
          <Link
            href={ROUTES.signIn}
            className="whitespace-nowrap text-sm text-muted-foreground transition-colors hover:text-foreground"
          >
            {t("nav.signIn")}
          </Link>
        </div>
      </header>

      <div className="mx-auto flex w-full max-w-6xl flex-1 gap-10 px-6 py-10">
        <nav aria-label={t("nav.label")} className="hidden w-56 shrink-0 md:block">
          <span className="mono-eyebrow mb-3 block">{t("title")}</span>
          <ul className="flex flex-col gap-1">
            {DOC_SLUGS.map((slug) => (
              <li key={slug}>
                <Link
                  href={ROUTES.doc(slug)}
                  aria-current={slug === activeSlug ? "page" : undefined}
                  className={cn(
                    "block rounded-md px-3 py-1.5 text-sm transition-colors",
                    slug === activeSlug
                      ? "bg-secondary text-foreground"
                      : "text-muted-foreground hover:text-foreground",
                  )}
                >
                  {t(`pages.${slug}.title`)}
                </Link>
              </li>
            ))}
          </ul>
        </nav>
        <main className="min-w-0 max-w-3xl flex-1">
          <LayoutDocsMobileNav activeSlug={activeSlug} />
          {children}
          {activeSlug ? <LayoutDocsPager slug={activeSlug} /> : null}
        </main>
      </div>
    </div>
  )
}
