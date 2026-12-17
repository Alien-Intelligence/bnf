"use client"

import { useCallback, useLayoutEffect, useMemo, useRef } from "react"
import ReactMarkdown, { type Components } from "react-markdown"
import { LayoutMarkdownAnchor } from "@/components/layouts/markdown/anchor"
import { useMarkdownPipeline } from "@/lib/markdown/use-markdown-pipeline"
import {
  parseCitations,
  parseImageCitations,
  parseNoteLinks,
  CITATION_REGEX,
  IMAGE_CITATION_REGEX,
  NOTELINK_REGEX,
} from "@/lib/citations/syntax"
import type { ParsedCitation } from "@/lib/citations/syntax"
import { iiifImageUrl } from "@/lib/citations/external"
import { citationOcrSummary } from "@/lib/citations/ocr"
import { NOTE_IMAGE_IIIF_SIZE } from "@/lib/constants"
import { folioOcrState, noteOcrIndex } from "@/lib/ocr/quality"
import type { NoteOcrRows } from "@/models/documents/schema"
import { BadgeArkCitation } from "@/components/badges/citations/ark"
import { CardNoteLowOcrBanner } from "./low-ocr-banner"
import { NOTE_MD_COMPONENTS } from "./note-body-components"
import { NoteLinkPill } from "./note-link-pill"

// Fragment tags that carry a citation / image embed through markdown rendering.
// Both are protocol-less (no colon), so react-markdown's urlTransform and
// rehype-sanitize pass them through untouched; the `a` / `img` components below
// swap them for the real pill / figure (with the IIIF URL set client-side,
// after sanitize).
const CITE_HREF_PREFIX = "#cite-"
const IMAGE_SRC_PREFIX = "#img-"
const NOTE_HREF_PREFIX = "#note-"

interface NoteBodyProps {
  body: string
  /**
   * The note's OCR rows (NoteDetail.ocr): the stored quality of its cited
   * folios and the sync status of the documents it cites — or why they are not
   * given (revoked grant, failed read). Required, with no default, so no note
   * view can forget it: a low folio marks its pill and the note shows the BnF
   * disclaimer banner once; an unknown one is never shown as fine.
   */
  ocr: NoteOcrRows
  onCitationClick: (c: ParsedCitation) => void
  /** Open another note from a `[[note:<id>|<label>]]` cross-reference. When
   *  omitted, note links render as non-navigating pills. */
  onNoteLinkClick?: (noteId: string) => void
  /** Ids of notes known to exist in this project. When provided, a note link
   *  whose target is absent renders as a greyed dead link. When omitted, every
   *  link is assumed live (avoids false "introuvable" before the list loads). */
  knownNoteIds?: ReadonlySet<string>
}

export function NoteBody({
  body,
  ocr,
  onCitationClick,
  onNoteLinkClick,
  knownNoteIds,
}: NoteBodyProps) {
  // The cited folios' OCR quality, keyed by (ark, folio), and the text
  // citations that point at a low folio. Image embeds never count (D11).
  const ocrIndex = useMemo(() => noteOcrIndex(ocr), [ocr])
  const hasLowOcr = useMemo(() => citationOcrSummary(body, ocrIndex).low.length > 0, [body, ocrIndex])

  // Image embeds, text citations, and note links in left-to-right order. The
  // rewrite below numbers its `#img-<n>` / `#cite-<n>` / `#note-<n>` carriers in
  // the same order, so index n maps straight back to the matching parsed token.
  // The three regexes are disjoint on the original tokens (image needs a leading
  // `!`; citation needs `ark:/…` and excludes `![[…]]`; note link needs `note:`
  // and excludes `![[…]]`), so the three arrays don't overlap.
  const images = useMemo(() => parseImageCitations(body), [body])
  const citations = useMemo(() => parseCitations(body), [body])
  const noteLinks = useMemo(() => parseNoteLinks(body), [body])

  // Rewrite citation/image/note-link tokens into inline markdown on the RAW
  // body, BEFORE parsing. Images become `![n](#img-n)`, citations `[n](#cite-n)`,
  // note links `[n](#note-n)` — all stay in their phrasing context (inline within
  // the paragraph/list/quote) instead of breaking the block flow. It must run
  // pre-parse: once markdown is parsed, `[[…]]` is ambiguous (a shortcut link
  // reference) and no longer survives as plain text a post-parse plugin could
  // match. None of the carrier strings contain `[[`, so the replaces don't
  // contaminate each other.
  const markdown = useMemo(() => {
    let img = 0
    let cite = 0
    let note = 0
    return body
      .replace(IMAGE_CITATION_REGEX, () => `![${img}](${IMAGE_SRC_PREFIX}${img++})`)
      .replace(CITATION_REGEX, () => `[${cite}](${CITE_HREF_PREFIX}${cite++})`)
      .replace(NOTELINK_REGEX, () => `[${note}](${NOTE_HREF_PREFIX}${note++})`)
  }, [body])

  // The renderers below are COMPONENT TYPES to react-markdown: a new `a` or
  // `img` function remounts every pill and figure in the note. So they must
  // never depend on the caller's handler identity — a parent re-rendering on
  // every streamed token (the research espace during an agent turn) would
  // remount each pill ~30×/s, swallowing clicks and closing the source sheet
  // the moment it opened. The handlers are read through a ref instead, and
  // the renderers change only with the note itself.
  const handlers = useRef({ onCitationClick, onNoteLinkClick })
  useLayoutEffect(() => {
    handlers.current = { onCitationClick, onNoteLinkClick }
  })
  const emitCitation = useCallback(
    (c: ParsedCitation) => handlers.current.onCitationClick(c),
    [],
  )
  const emitNoteLink = useCallback(
    (noteId: string) => handlers.current.onNoteLinkClick?.(noteId),
    [],
  )
  const linksNotes = onNoteLinkClick !== undefined

  const components: Components = useMemo(
    () => ({
      ...NOTE_MD_COMPONENTS,
      a: (props) => {
        const { href } = props
        if (href?.startsWith(CITE_HREF_PREFIX)) {
          const citation = citations[Number(href.slice(CITE_HREF_PREFIX.length))]
          if (citation) {
            return (
              <BadgeArkCitation
                citation={citation}
                ocr={folioOcrState(ocrIndex, citation.ark, citation.folio)}
                onClick={emitCitation}
              />
            )
          }
        }
        if (href?.startsWith(NOTE_HREF_PREFIX)) {
          const link = noteLinks[Number(href.slice(NOTE_HREF_PREFIX.length))]
          if (link) {
            // Absent from a provided id set → dead link. With no set provided we
            // assume live (the list may not have loaded yet).
            const exists = knownNoteIds ? knownNoteIds.has(link.noteId) : true
            return (
              <NoteLinkPill
                label={link.label}
                exists={exists}
                onClick={exists && linksNotes ? () => emitNoteLink(link.noteId) : undefined}
              />
            )
          }
        }
        return <LayoutMarkdownAnchor {...props} />
      },
      img: ({ src }) => {
        if (typeof src === "string" && src.startsWith(IMAGE_SRC_PREFIX)) {
          const image = images[Number(src.slice(IMAGE_SRC_PREFIX.length))]
          if (image) {
            return (
              // <button> is phrasing content, so it's valid inside the <p> that
              // wraps a lone image — a <figure> would not be. Clicking opens the
              // same source panel as a citation pill.
              <button
                type="button"
                onClick={() => emitCitation(image)}
                className="my-4 block w-full overflow-hidden rounded-lg border bg-muted/20 text-left transition-colors hover:border-brand-teal/40"
              >
                {/* eslint-disable-next-line @next/next/no-img-element */}
                <img
                  src={iiifImageUrl(image.ark, image.folio, NOTE_IMAGE_IIIF_SIZE)}
                  alt={image.label}
                  className="block w-full object-contain"
                  loading="lazy"
                />
                <span className="block border-t px-3 py-2 font-mono text-[11px] leading-snug text-muted-foreground">
                  {image.label} · f{image.folio}
                </span>
              </button>
            )
          }
        }
        return null
      },
    }),
    [citations, images, noteLinks, knownNoteIds, ocrIndex, emitCitation, emitNoteLink, linksNotes],
  )

  const pipeline = useMarkdownPipeline()

  return (
    <div className="max-w-none text-neutral-200">
      {hasLowOcr ? <CardNoteLowOcrBanner /> : null}
      <ReactMarkdown
        {...pipeline}
        components={components}
      >
        {markdown}
      </ReactMarkdown>
    </div>
  )
}
