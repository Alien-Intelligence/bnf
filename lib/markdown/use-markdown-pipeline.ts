// lib/markdown/use-markdown-pipeline.ts
// The pipeline of one markdown block: its own footnote id prefix (useId, stable
// across server render and hydration) and the labels in the active locale.
// Works in server components (docs pages) and client components (notes, chat).

import { useId } from "react"
import { useTranslations } from "next-intl"
import { markdownPipeline } from "./pipeline"

export function useMarkdownPipeline() {
  const t = useTranslations("markdown")
  const idPrefix = useId()
  return markdownPipeline({
    idPrefix,
    labels: {
      footnoteLabel: t("footnoteLabel"),
      footnoteBackLabel: (reference, rereference) =>
        t("footnoteBackLabel", { index: rereference > 1 ? `${reference}-${rereference}` : reference }),
    },
  })
}
