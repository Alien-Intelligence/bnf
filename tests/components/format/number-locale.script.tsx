// tests/components/format/number-locale.script.tsx
// Child-process entry of number-locale.test.ts: renders every counting card in
// the real next-intl provider, once per locale, and prints the HTML as JSON.
// It must run WITHOUT the react-server condition (react-dom/server cannot load
// under it).

import { renderToStaticMarkup } from "react-dom/server"
import { NextIntlClientProvider } from "next-intl"
import type { ReactNode } from "react"
import en from "@/messages/en.json"
import fr from "@/messages/fr.json"
import { APP_TIME_ZONE } from "@/lib/constants"
import { CardCorpusFacetBars } from "@/components/cards/corpus/facet-bars"
import { CardCorpusPeriodHistogram } from "@/components/cards/corpus/period-histogram"
import { CardCorpusSummary } from "@/components/cards/corpus/summary"
import { CardSharedStatBar } from "@/components/cards/shared/stat-bar"
import { CardSharedStatTile } from "@/components/cards/shared/stat-tile"
import type { CorpusSnapshot } from "@/models/corpus/schema"

const NOOP = () => undefined
const BIG = 1234567

// Only the fields CardCorpusSummary reads; the rest of the snapshot is irrelevant here.
const CORPUS = {
  total: BIG,
  undatedCount: 0,
  pendingCount: 0,
  facets: { period: { "1880s": 1 }, type: { livre: 1 }, lang: { fre: 1 } },
  indexation: { failed: 0, excluded: 0, notIngested: 0 },
} as unknown as CorpusSnapshot

const CARDS: Record<string, () => ReactNode> = {
  statTile: () => <CardSharedStatTile label="x" value={BIG} of={BIG} />,
  statBar: () => (
    <CardSharedStatBar label="x" sub="y" count={BIG} max={BIG} color="red" active={false} dimmed={false} onClick={NOOP} />
  ),
  facetBars: () => (
    <CardCorpusFacetBars
      facet={{ livre: BIG }}
      selected={[]}
      onToggle={NOOP}
      getLabel={(c) => c}
      getColor={() => "red"}
    />
  ),
  summary: () => <CardCorpusSummary corpus={CORPUS} />,
  histogram: () => (
    <CardCorpusPeriodHistogram
      periodFacet={{ "1880s": BIG }}
      undatedCount={0}
      onSelectRange={NOOP}
      onSelectUndated={NOOP}
    />
  ),
}

const MESSAGES = { en, fr } as const
const out: Record<string, Record<string, string>> = {}
for (const locale of ["en", "fr"] as const) {
  out[locale] = {}
  for (const [name, card] of Object.entries(CARDS)) {
    out[locale][name] = renderToStaticMarkup(
      <NextIntlClientProvider locale={locale} messages={MESSAGES[locale]} timeZone={APP_TIME_ZONE}>
        {card()}
      </NextIntlClientProvider>,
    )
  }
}
process.stdout.write(JSON.stringify(out))
