// components/layouts/docs/pager.tsx
// LayoutDocsPager — previous / next page links under an article, in the order
// of DOC_SLUGS. Shown at every width: it is the only way forward on a phone.

import { useTranslations } from "next-intl"
import { Link } from "@/i18n/navigation"
import { DOC_SLUGS, ROUTES, type DocSlug } from "@/lib/constants"

export function LayoutDocsPager({ slug }: { slug: DocSlug }) {
  const t = useTranslations("docs")
  const index = DOC_SLUGS.indexOf(slug)
  const previous = index > 0 ? DOC_SLUGS[index - 1] : null
  const next = index < DOC_SLUGS.length - 1 ? DOC_SLUGS[index + 1] : null

  return (
    <nav
      aria-label={t("nav.pager")}
      className="mt-12 flex items-start justify-between gap-4 border-t pt-6 text-sm"
    >
      {previous ? (
        <Link href={ROUTES.doc(previous)} className="text-muted-foreground hover:text-foreground">
          <span className="mono-eyebrow block">{t("nav.previous")}</span>
          {t(`pages.${previous}.title`)}
        </Link>
      ) : (
        <span />
      )}
      {next ? (
        <Link href={ROUTES.doc(next)} className="text-right text-muted-foreground hover:text-foreground">
          <span className="mono-eyebrow block">{t("nav.next")}</span>
          {t(`pages.${next}.title`)}
        </Link>
      ) : null}
    </nav>
  )
}
