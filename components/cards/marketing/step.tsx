// components/cards/marketing/step.tsx
// CardMarketingStep — one of the three workflow steps on the landing
// (Constituer, Ingérer, Rechercher): a numbered Card with an icon, the step
// name, a one-line title and what happens in it.

import type { LucideIcon } from "lucide-react"
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card"

interface CardMarketingStepProps {
  index: number
  icon: LucideIcon
  label: string
  title: string
  body: string
}

export function CardMarketingStep({ index, icon: Icon, label, title, body }: CardMarketingStepProps) {
  return (
    <Card>
      <CardHeader>
        <div className="flex items-center justify-between">
          <span className="mono-eyebrow">{`0${index}`}</span>
          <Icon className="size-5 text-muted-foreground" strokeWidth={1.5} aria-hidden />
        </div>
        <CardTitle className="text-lg">{label}</CardTitle>
        <CardDescription>{title}</CardDescription>
      </CardHeader>
      <CardContent className="text-sm text-muted-foreground">{body}</CardContent>
    </Card>
  )
}
