// components/layouts/marketing/steps.tsx
// LayoutMarketingSteps — the three-step workflow section: Constituer, Ingérer,
// Rechercher. Step keys come from WORKSPACE_STEPS so the landing, the header
// step-nav and the i18n keys share one sequence.

import { BookMarked, DatabaseZap, Library, type LucideIcon } from "lucide-react"
import { useTranslations } from "next-intl"
import { CardMarketingStep } from "@/components/cards/marketing/step"
import { WORKSPACE_STEP, WORKSPACE_STEPS, type WorkspaceStep } from "@/lib/constants"

const STEP_ICON: Record<WorkspaceStep, LucideIcon> = {
  [WORKSPACE_STEP.CONSTITUER]: Library,
  [WORKSPACE_STEP.INGERER]: DatabaseZap,
  [WORKSPACE_STEP.RECHERCHER]: BookMarked,
}

export function LayoutMarketingSteps() {
  const t = useTranslations("landing.steps")

  return (
    <section className="mx-auto flex w-full max-w-6xl flex-col gap-8 px-6 py-16">
      <div className="flex max-w-2xl flex-col gap-3">
        <span className="mono-eyebrow">{t("eyebrow")}</span>
        <h2 className="text-3xl font-semibold leading-tight">{t("title")}</h2>
        <p className="text-muted-foreground">{t("intro")}</p>
      </div>
      <div className="grid gap-4 md:grid-cols-3">
        {WORKSPACE_STEPS.map((step, i) => (
          <CardMarketingStep
            key={step}
            index={i + 1}
            icon={STEP_ICON[step]}
            label={t(`items.${step}.label`)}
            title={t(`items.${step}.title`)}
            body={t(`items.${step}.body`)}
          />
        ))}
      </div>
    </section>
  )
}
