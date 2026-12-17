// components/layouts/docs/mobile-nav.tsx
// LayoutDocsMobileNav — the page list for screens below `md`, where the
// sidebar is hidden: every documentation page as a wrapping row of links, the
// current one marked. The same slug constant feeds both lists.

import { useTranslations } from "next-intl"
import { Link } from "@/i18n/navigation"
import { DOC_SLUGS, ROUTES, type DocSlug } from "@/lib/constants"
import { cn } from "@/lib/utils"

export function LayoutDocsMobileNav({ activeSlug }: { activeSlug: DocSlug | null }) {
  const t = useTranslations("docs")

  return (
    <nav aria-label={t("nav.label")} className="mb-8 md:hidden">
      <ul className="flex flex-wrap gap-2">
        {DOC_SLUGS.map((slug) => (
          <li key={slug}>
            <Link
              href={ROUTES.doc(slug)}
              aria-current={slug === activeSlug ? "page" : undefined}
              className={cn(
                "block rounded-full border px-3 py-1 text-xs transition-colors",
                slug === activeSlug
                  ? "border-transparent bg-secondary text-foreground"
                  : "text-muted-foreground hover:text-foreground",
              )}
            >
              {t(`pages.${slug}.title`)}
            </Link>
          </li>
        ))}
      </ul>
    </nav>
  )
}
