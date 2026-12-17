// tests/components/markdown/render-surfaces.script.tsx
// Child-process entry of render-surfaces.test.ts. It renders the REAL markdown
// surfaces (docs page, note body, chat message) through react-dom/server inside
// the real next-intl provider, and prints one JSON object of HTML strings.
// It must run WITHOUT the react-server condition (the unit suite runs with it,
// and react-dom/server cannot load there).

import { renderToStaticMarkup, renderToString } from "react-dom/server"
import { NextIntlClientProvider } from "next-intl"
import type { ReactNode } from "react"
import fr from "@/messages/fr.json"
import { OCR_ACCESS, type NoteOcrRows } from "@/models/documents/schema"
import { LayoutDocsMarkdown } from "@/components/layouts/docs/markdown"
import { NoteBody } from "@/components/cards/notes/note-body"
import { StreamingMarkdown } from "@/components/layouts/corpus/streaming-markdown"

const NOOP = () => undefined
const OCR: NoteOcrRows = { access: OCR_ACCESS.OK, folioOcr: [], documentOcr: [] }

const footnoted = (name: string) => `Texte ${name}[^1]\n\n[^1]: Note de ${name}\n`
const HOSTILE = "[piege](javascript:alert(1)) et [bnf](https://gallica.bnf.fr/ark:/12148/bpt6k1)\n"

type Surface = (source: string) => ReactNode

const SURFACES: Record<string, Surface> = {
  docs: (source) => <LayoutDocsMarkdown source={source} />,
  notes: (source) => <NoteBody body={source} ocr={OCR} onCitationClick={NOOP} />,
  chat: (source) => <StreamingMarkdown content={source} streaming={false} />,
}

function page(children: ReactNode): ReactNode {
  return (
    <NextIntlClientProvider locale="fr" messages={fr} timeZone="Europe/Paris">
      {children}
    </NextIntlClientProvider>
  )
}

const out: Record<string, { blocks: string; hostile: string }> = {}
for (const [name, surface] of Object.entries(SURFACES)) {
  out[name] = {
    blocks: renderToString(page(<div>{surface(footnoted("ALPHA"))}{surface(footnoted("BRAVO"))}</div>)),
    hostile: renderToStaticMarkup(page(surface(HOSTILE))),
  }
}
process.stdout.write(JSON.stringify(out))
