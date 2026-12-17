"use client"

import { useCallback, useLayoutEffect, useMemo, useRef } from "react"
import ReactMarkdown, { type Components } from "react-markdown"
import { linkTargetProps } from "@/lib/markdown/links"
import { MARKDOWN_PIPELINE } from "@/lib/markdown/pipeline"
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

// Markdown element styles ported 1:1 from the prototype's `mdToHtml`
// (design/BnF Corpus Research.dc.html lines 1582-1604): `###` is a mono
// uppercase eyebrow, `##` a weighted heading, list items carry a teal em-dash,
// and blockquotes get the teal left rule. GFM (tables, etc.) still flows through
// react-markdown, so agent notes richer than the prototype keep rendering.
const MD_COMPONENTS: Components = {
  h1: ({ children }) => (
    <h1 className="mb-2.5 mt-7 text-[21px] font-semibold tracking-tight text-foreground first:mt-0">
      {children}
    </h1>
  ),
  h2: ({ id, children }) => (
    <h2 id={id} className="mb-2.5 mt-6 text-[17px] font-semibold tracking-tight text-foreground first:mt-0">
      {children}
    </h2>
  ),
  h3: ({ children }) => (
    <h3 className="mb-2 mt-6 font-mono text-xs uppercase tracking-wide text-muted-foreground first:mt-0">
      {children}
    </h3>
  ),
  h4: ({ children }) => (
    <h4 className="mb-1.5 mt-4 text-sm font-semibold text-foreground">{children}</h4>
  ),
  p: ({ children }) => (
    <p className="mb-3 text-sm leading-[1.7] text-neutral-200">{children}</p>
  ),
  ul: ({ children }) => (
    <ul className="my-2 flex list-none flex-col gap-1.75 pl-0">{children}</ul>
  ),
  ol: ({ children }) => (
    <ol className="my-2 flex list-decimal flex-col gap-1.75 pl-5 marker:text-neutral-600">
      {children}
    </ol>
  ),
  li: ({ id, children }) => (
    <li id={id} className="flex gap-2.5 text-sm leading-[1.7] text-neutral-200 before:shrink-0 before:text-brand-teal before:content-['—']">
      <span className="min-w-0">{children}</span>
    </li>
  ),
  blockquote: ({ children }) => (
    <blockquote className="my-3.5 border-l-2 border-brand-teal pl-3.5 text-[13.5px] italic leading-[1.6] text-muted-foreground">
      {children}
    </blockquote>
  ),
  strong: ({ children }) => (
    <strong className="font-semibold text-foreground">{children}</strong>
  ),
  em: ({ children }) => <em className="italic text-neutral-200">{children}</em>,
  code: ({ children }) => (
    <code className="rounded bg-muted px-1.5 py-0.5 font-mono text-xs text-brand-teal">
      {children}
    </code>
  ),
  // `a` and `img` are supplied per-instance in NoteBody: `a` maps `#cite-<n>`
  // hrefs to <BadgeArkCitation> (else a normal external link), `img` maps `#img-<n>`
  // srcs to a folio <figure>.
  hr: () => <hr className="my-5 border-border" />,
  table: ({ children }) => (
    <div className="my-5 overflow-x-auto">
      <table className="w-full border-collapse text-[13px]">{children}</table>
    </div>
  ),
  th: ({ children }) => (
    <th className="border-b border-border px-3 py-2 text-left align-bottom font-mono text-[10.5px] font-medium uppercase tracking-wide whitespace-nowrap text-muted-foreground">
      {children}
    </th>
  ),
  td: ({ children }) => (
    <td className="border-b border-border/60 px-3 py-2.5 align-top leading-relaxed text-neutral-200">
      {children}
    </td>
  ),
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
      ...MD_COMPONENTS,
      a: ({ id, href, children }) => {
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
        return (
          <a
            id={id}
            href={href}
            {...linkTargetProps(href)}
            className="text-brand-teal underline underline-offset-2 hover:text-brand-teal/80"
          >
            {children}
          </a>
        )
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

  return (
    <div className="max-w-none text-neutral-200">
      {hasLowOcr ? <CardNoteLowOcrBanner /> : null}
      <ReactMarkdown
        {...MARKDOWN_PIPELINE}
        components={components}
      >
        {markdown}
      </ReactMarkdown>
    </div>
  )
}
