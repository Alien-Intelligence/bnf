// components/cards/docs/entry.tsx
// CardDocsEntry — one documentation page on the docs index: its title and a
// one-line summary, the whole card a link to the page.

import { Card, CardDescription, CardHeader, CardTitle } from "@/components/ui/card"
import { Link } from "@/i18n/navigation"
import { ROUTES, type DocSlug } from "@/lib/constants"

interface CardDocsEntryProps {
  slug: DocSlug
  title: string
  summary: string
}

export function CardDocsEntry({ slug, title, summary }: CardDocsEntryProps) {
  return (
    <Link href={ROUTES.doc(slug)} className="block transition-opacity hover:opacity-90">
      <Card className="h-full">
        <CardHeader>
          <CardTitle className="text-base font-semibold">{title}</CardTitle>
          <CardDescription>{summary}</CardDescription>
        </CardHeader>
      </Card>
    </Link>
  )
}
