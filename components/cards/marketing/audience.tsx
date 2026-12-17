// components/cards/marketing/audience.tsx
// CardMarketingAudience — one "who it is for" entry on the landing.

import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card"

interface CardMarketingAudienceProps {
  title: string
  body: string
}

export function CardMarketingAudience({ title, body }: CardMarketingAudienceProps) {
  return (
    <Card size="sm">
      <CardHeader>
        <CardTitle>{title}</CardTitle>
      </CardHeader>
      <CardContent className="text-sm text-muted-foreground">{body}</CardContent>
    </Card>
  )
}
