"use client"

// components/layouts/research/espace.tsx
// LayoutResearchEspace — the Step 3 "Espace de recherche" main area (prototype
// lines 575-684). A sub-header (cluster label + Atelier/Carnet disposition
// toggle) sits above a split: the research chat at 40% (left) and the artefact
// reader at 60% (right). The reader shows either the open-note tabs (Atelier) or
// the stitched research journal (Carnet), driven by `disposition`.
//
// The artefacts LIST lives in the rail (CardNotesPicker); here the reader only
// shows notes the user has OPENED, as closable tabs — the design's tab model.

import { useMemo } from "react"
import { ArrowLeft, Download, FileText, HelpCircle, NotebookText, PenLine, RotateCw, X } from "lucide-react"
import { useTranslations } from "next-intl"
import { LayoutCorpusChat } from "@/components/layouts/corpus/chat"
import { NoteBody } from "@/components/cards/notes/note-body"
import { FeedbackButton } from "@/components/cards/feedback/feedback-button"
import { CardSharedLoadError } from "@/components/cards/shared/load-error"
import type { CarnetEntryState } from "@/components/layouts/research/carnet"
import { Skeleton } from "@/components/ui/skeleton"
import { Button } from "@/components/ui/button"
import { useNote, useNoteDetails } from "@/hooks/api/notes"
import { useRelativeTime } from "@/hooks/use-relative-time"
import {
  noteToMarkdown,
  notesToMarkdown,
  downloadMarkdown,
  filenameFromTitle,
} from "@/lib/notes/export"
import { cn } from "@/lib/utils"
import type { NoteDetail, NoteListItem } from "@/models/notes/schema"
import { useNoteExportCopy } from "@/lib/notes/export-copy"
import type { ParsedCitation } from "@/lib/citations/syntax"
import type { UseTurnStreamResult } from "@/hooks/api/turn-stream"
import { CARNET_EXPORT_FILENAME, type AgentProvider } from "@/lib/constants"

type Disposition = "atelier" | "carnet"

interface LayoutResearchEspaceProps {
  projectId: string
  locale: string
  projectName: string
  stream: UseTurnStreamResult
  /** Active durable session id — anchors the session-level feedback button in
   *  the research chat header. */
  appSessionId?: string | null
  notes: NoteListItem[]
  openNoteIds: string[]
  activeNoteId: string | null
  onActivateNote: (id: string) => void
  onCloseNote: (id: string) => void
  disposition: Disposition
  onDispositionChange: (d: Disposition) => void
  clusterId: string
  docCount: number
  onCitationClick: (c: ParsedCitation) => void
  /** Open another note from a `[[note:<id>|<label>]]` cross-reference. */
  onNoteLinkClick: (noteId: string) => void
  onOpenHelp: () => void
  /** Model selector wiring, forwarded to the research chat panel (openrouter
   *  only). See LayoutCorpusChat. */
  agentProvider?: AgentProvider
  selectedModel?: string
  onModelChange?: (id: string) => void
}

export function LayoutResearchEspace({
  projectId,
  locale,
  projectName,
  stream,
  appSessionId,
  notes,
  openNoteIds,
  activeNoteId,
  onActivateNote,
  onCloseNote,
  disposition,
  onDispositionChange,
  clusterId,
  docCount,
  onCitationClick,
  onNoteLinkClick,
  onOpenHelp,
  agentProvider,
  selectedModel,
  onModelChange,
}: LayoutResearchEspaceProps) {
  const t = useTranslations("research.espace")
  const tChat = useTranslations("research.chat")

  const ragLabel = `${clusterId} · ${t("docs", { count: docCount })}`

  // Live set of note ids in this project — lets a note-link pill grey out when
  // its target was deleted. Derived from the same list that feeds the reader, so
  // it stays in sync as the agent writes notes.
  const knownNoteIds = useMemo(() => new Set(notes.map((n) => n.id)), [notes])

  return (
    <div className="flex h-full flex-col">
      {/* ── Espace sub-header ───────────────────────────────────────────── */}
      <div className="flex shrink-0 items-center justify-between border-b px-5 py-3">
        <div className="flex items-center gap-2.5">
          <span className="text-[13.5px] font-semibold">{t("title")}</span>
          <button
            type="button"
            onClick={onOpenHelp}
            title={t("title")}
            aria-label={t("title")}
            className="flex size-5.5 shrink-0 items-center justify-center rounded-full border bg-card text-muted-foreground transition-colors hover:border-brand-teal/45 hover:text-brand-teal"
          >
            <HelpCircle className="size-3.5" />
          </button>
          <span className="font-mono text-[11px] text-muted-foreground">{ragLabel}</span>
        </div>

        <div className="flex items-center gap-2">
          <span className="mono-eyebrow">{t("disposition")}</span>
          <div className="flex overflow-hidden rounded-md border">
            <DispositionButton
              active={disposition === "atelier"}
              onClick={() => onDispositionChange("atelier")}
            >
              {t("atelier")}
            </DispositionButton>
            <DispositionButton
              active={disposition === "carnet"}
              onClick={() => onDispositionChange("carnet")}
            >
              {t("carnet")}
            </DispositionButton>
          </div>
        </div>
      </div>

      {/* ── Split: chat 40% (left) · reader 60% (right) ─────────────────── */}
      <div className="flex min-h-0 flex-1">
        <div className="flex w-2/5 min-w-[22.5rem] max-w-[35rem] flex-col overflow-hidden border-r">
          <LayoutCorpusChat
            stream={stream}
            projectId={projectId}
            locale={locale}
            appSessionId={appSessionId}
            headerTitle={t("openSource")}
            headerSubtitle={t("openSubtitle")}
            introText={tChat("intro")}
            placeholder={tChat("placeholder")}
            agentProvider={agentProvider}
            selectedModel={selectedModel}
            onModelChange={onModelChange}
          />
        </div>

        <div className="flex min-w-0 flex-1 flex-col overflow-hidden">
          {disposition === "carnet" ? (
            <ReaderCarnet
              notes={notes}
              projectName={projectName}
              onCitationClick={onCitationClick}
              knownNoteIds={knownNoteIds}
            />
          ) : (
            <ReaderAtelier
              projectId={projectId}
              notes={notes}
              openNoteIds={openNoteIds}
              activeNoteId={activeNoteId}
              onActivateNote={onActivateNote}
              onCloseNote={onCloseNote}
              onCitationClick={onCitationClick}
              onNoteLinkClick={onNoteLinkClick}
              knownNoteIds={knownNoteIds}
            />
          )}
        </div>
      </div>
    </div>
  )
}

// ── Disposition toggle button ──────────────────────────────────────────────

function DispositionButton({
  active,
  onClick,
  children,
}: {
  active: boolean
  onClick: () => void
  children: React.ReactNode
}) {
  return (
    <button
      type="button"
      onClick={onClick}
      className={cn(
        "px-3 py-1 text-xs font-medium transition-colors",
        active
          ? "bg-primary text-primary-foreground"
          : "bg-card text-muted-foreground hover:text-foreground",
      )}
    >
      {children}
    </button>
  )
}

// ── Atelier reader — open notes as closable tabs + active note ──────────────

interface ReaderAtelierProps {
  projectId: string
  notes: NoteListItem[]
  openNoteIds: string[]
  activeNoteId: string | null
  onActivateNote: (id: string) => void
  onCloseNote: (id: string) => void
  onCitationClick: (c: ParsedCitation) => void
  onNoteLinkClick: (noteId: string) => void
  knownNoteIds: ReadonlySet<string>
}

function ReaderAtelier({
  projectId,
  notes,
  openNoteIds,
  activeNoteId,
  onActivateNote,
  onCloseNote,
  onCitationClick,
  onNoteLinkClick,
  knownNoteIds,
}: ReaderAtelierProps) {
  const tEspace = useTranslations("research.espace")
  const tAtelier = useTranslations("research.atelier")

  const titleFor = (id: string) =>
    notes.find((n) => n.id === id)?.title ?? tAtelier("noteTab")

  if (openNoteIds.length === 0) {
    // Notes are agent-authored — the empty reader points the librarian at the
    // assistant rather than offering a blank-note form (see item 8 of the
    // ingestion-and-notes-ux plan). No manual create affordance here.
    return (
      <div className="flex h-full flex-col items-center justify-center gap-3 p-10 text-center">
        <span className="flex size-9 items-center justify-center rounded-full border border-brand-teal/30 bg-brand-teal/10 text-brand-teal">
          <ArrowLeft className="size-4.5" strokeWidth={1.9} aria-hidden />
        </span>
        <p className="max-w-[19rem] text-sm font-semibold leading-snug">
          {tEspace("emptyReaderTalk")}
        </p>
        <p className="max-w-[24rem] text-[12.5px] leading-relaxed text-muted-foreground">
          {tEspace("emptyReaderTalkSub")}
        </p>
      </div>
    )
  }

  return (
    <div className="flex h-full flex-col">
      {/* Tab bar */}
      <div className="flex h-10.5 shrink-0 items-center gap-0.5 overflow-x-auto border-b pl-3.5 pr-2">
        {openNoteIds.map((id) => {
          const isActive = id === activeNoteId
          return (
            <span
              key={id}
              className={cn(
                "flex shrink-0 items-center gap-1 border-b-2 pl-1 transition-colors",
                isActive ? "border-primary" : "border-transparent",
              )}
            >
              <button
                type="button"
                onClick={() => onActivateNote(id)}
                className={cn(
                  "flex max-w-[10rem] items-center gap-1.5 truncate py-2.5 text-xs",
                  isActive ? "text-foreground" : "text-muted-foreground hover:text-foreground",
                )}
              >
                <FileText className="size-3.5 shrink-0" aria-hidden />
                <span className="truncate">{titleFor(id)}</span>
              </button>
              <button
                type="button"
                onClick={() => onCloseNote(id)}
                title={tAtelier("closeTab")}
                aria-label={tAtelier("closeTab")}
                className="flex size-4 items-center justify-center rounded text-muted-foreground hover:bg-muted hover:text-foreground"
              >
                <X className="size-2.5" strokeWidth={2.4} />
              </button>
            </span>
          )
        })}
      </div>

      {/* Active note */}
      <div className="min-h-0 flex-1 overflow-y-auto">
        <ActiveNotePane
          projectId={projectId}
          activeNoteId={activeNoteId}
          onCitationClick={onCitationClick}
          onNoteLinkClick={onNoteLinkClick}
          knownNoteIds={knownNoteIds}
        />
      </div>
    </div>
  )
}

/** The reader under the tab strip: the active note, or a hint to pick a tab. */
function ActiveNotePane({
  projectId,
  activeNoteId,
  onCitationClick,
  onNoteLinkClick,
  knownNoteIds,
}: {
  projectId: string
  activeNoteId: string | null
  onCitationClick: (c: ParsedCitation) => void
  onNoteLinkClick: (noteId: string) => void
  knownNoteIds: ReadonlySet<string>
}) {
  const t = useTranslations("research.atelier")
  if (activeNoteId === null) {
    return <p className="p-10 text-center text-sm text-muted-foreground">{t("noActiveTab")}</p>
  }
  return (
    <NoteReader
      projectId={projectId}
      noteId={activeNoteId}
      onCitationClick={onCitationClick}
      onNoteLinkClick={onNoteLinkClick}
      knownNoteIds={knownNoteIds}
    />
  )
}

/** A note's last update, relative, in the active locale (next-intl, not a French-only helper). */
function NoteUpdatedAt({ date }: { date: Date | string }) {
  const relativeTime = useRelativeTime()
  return <>{relativeTime(date)}</>
}

// ── Single artefact reader (artefact eyebrow + title + meta + body) ─────────

function NoteReader({
  projectId,
  noteId,
  onCitationClick,
  onNoteLinkClick,
  knownNoteIds,
}: {
  projectId: string
  noteId: string
  onCitationClick: (c: ParsedCitation) => void
  onNoteLinkClick: (noteId: string) => void
  knownNoteIds: ReadonlySet<string>
}) {
  const t = useTranslations("research.atelier")
  const exportCopy = useNoteExportCopy()
  const { data: note, isLoading, isError, refetch } = useNote(noteId)

  if (isLoading) {
    return (
      <div className="mx-auto max-w-[42.5rem] space-y-3 px-10 py-8">
        <Skeleton className="h-4 w-40" />
        <Skeleton className="h-7 w-2/3" />
        <Skeleton className="h-4 w-full" />
        <Skeleton className="h-4 w-4/5" />
      </div>
    )
  }

  if (isError || note === undefined) {
    return (
      <div className="p-10">
        <CardSharedLoadError layout="block" message={t("loadError")} onRetry={() => void refetch()} />
      </div>
    )
  }

  const citeCount = note.citations.length

  return (
    <div className="px-10 pb-16 pt-7">
      <div className="mx-auto max-w-[42.5rem]">
        <div className="flex items-center justify-between gap-3">
          <span className="flex items-center gap-1.5 font-mono text-[10.5px] uppercase tracking-wide text-brand-teal">
            <PenLine className="size-3.5" strokeWidth={1.8} aria-hidden />
            {t("artefactHeader")}
          </span>
          <div className="flex shrink-0 items-center gap-3">
            <span className="font-mono text-[10.5px] text-neutral-600">
              {t("cites", { count: citeCount })}
            </span>
            <FeedbackButton projectId={projectId} target="note" targetId={note.id} />
            <Button
              variant="outline"
              size="sm"
              onClick={() =>
                downloadMarkdown(
                  filenameFromTitle(note.title, "note"),
                  noteToMarkdown(note, exportCopy),
                )
              }
              className="h-7 gap-1.5 text-[11.5px]"
            >
              <Download className="size-3.5" strokeWidth={1.8} />
              {t("export")}
            </Button>
          </div>
        </div>
        <h1 className="mb-1 mt-2.5 text-[25px] font-semibold tracking-tight">{note.title}</h1>
        <div className="mb-5 font-mono text-[11.5px] text-muted-foreground">
          <NoteUpdatedAt date={note.updatedAt} />
        </div>
        <NoteBody
          body={note.body_md ?? ""}
          ocr={note.ocr}
          onCitationClick={onCitationClick}
          onNoteLinkClick={onNoteLinkClick}
          knownNoteIds={knownNoteIds}
        />
      </div>
    </div>
  )
}

// ── Carnet reader — every note stitched into one document ───────────────────

function ReaderCarnet({
  notes,
  projectName,
  onCitationClick,
  knownNoteIds,
}: {
  notes: NoteListItem[]
  projectName: string
  onCitationClick: (c: ParsedCitation) => void
  knownNoteIds: ReadonlySet<string>
}) {
  const t = useTranslations("research.carnet")
  const exportCopy = useNoteExportCopy()
  const results = useNoteDetails(notes.map((n) => n.id))

  // Found bug B5: the export used to stitch whatever had loaded, silently
  // dropping notes still loading or that failed to load. It now waits for
  // EVERY note; a failed one blocks it with an explicit retry instead.
  const states = results.map(carnetEntryState)
  // Only a note with nothing to show is failed: a background refetch error
  // while data is in hand keeps showing that data.
  const failed = results.filter((r) => r.data === undefined && r.isError)
  const readyNotes = states.flatMap((st) => (st.kind === "ready" ? [st.note] : []))
  const exportable = notes.length > 0 && readyNotes.length === notes.length
  const retryFailed = () => {
    for (const r of failed) void r.refetch()
  }
  const onExport = () => {
    if (!exportable) return
    downloadMarkdown(CARNET_EXPORT_FILENAME, notesToMarkdown(readyNotes, exportCopy))
  }

  // Clicking a TOC row OR an inline note-link pill scrolls its stitched section
  // into view (smoothly) within the carnet's own scroll area — no URL hash
  // mutation, no jump to the Atelier tab view.
  const scrollToSection = (noteId: string) => {
    document
      .getElementById(carnetSectionId(noteId))
      ?.scrollIntoView({ behavior: "smooth", block: "start" })
  }

  return (
    <div className="flex h-full flex-col">
      {/* Compiled-journal header */}
      <div className="flex h-10.5 shrink-0 items-center justify-between border-b px-5.5">
        <span className="flex items-center gap-2 font-mono text-[10.5px] uppercase tracking-wide text-muted-foreground">
          <NotebookText className="size-3.5" strokeWidth={1.8} aria-hidden />
          {t("compiledHeader", { count: notes.length })}
        </span>
        <CarnetHeaderAction
          failedCount={failed.length}
          exportable={exportable}
          onRetry={retryFailed}
          onExport={onExport}
        />
      </div>

      <div className="min-h-0 flex-1 overflow-y-auto px-10 pb-20 pt-8">
        <ReaderCarnetBody
          notes={notes}
          states={states}
          projectName={projectName}
          onCitationClick={onCitationClick}
          onTocClick={scrollToSection}
          knownNoteIds={knownNoteIds}
        />
      </div>
    </div>
  )
}

/**
 * The compiled journal's header action: a failed note blocks the export with
 * an explicit retry (found bug B5); otherwise the export, enabled only once
 * every note is loaded.
 */
function CarnetHeaderAction({
  failedCount,
  exportable,
  onRetry,
  onExport,
}: {
  failedCount: number
  exportable: boolean
  onRetry: () => void
  onExport: () => void
}) {
  const t = useTranslations("research.carnet")
  if (failedCount > 0) {
    return (
      <Button variant="destructive" size="sm" onClick={onRetry} title={t("exportBlocked")} className="text-[11.5px]">
        <RotateCw strokeWidth={1.8} />
        {t("retryLoad")}
      </Button>
    )
  }
  return (
    <Button variant="outline" size="sm" onClick={onExport} disabled={!exportable} className="text-[11.5px]">
      <Download strokeWidth={1.8} />
      {t("export")}
    </Button>
  )
}

/** The compiled journal: empty → project header + TOC + every stitched note. */
function ReaderCarnetBody({
  notes,
  states,
  projectName,
  onCitationClick,
  onTocClick,
  knownNoteIds,
}: {
  notes: NoteListItem[]
  states: CarnetEntryState[]
  projectName: string
  onCitationClick: (c: ParsedCitation) => void
  onTocClick: (noteId: string) => void
  knownNoteIds: ReadonlySet<string>
}) {
  const t = useTranslations("research.carnet")
  if (notes.length === 0) {
    return <p className="py-10 text-center text-sm text-muted-foreground">{t("empty")}</p>
  }
  return (
    <div className="mx-auto max-w-[42.5rem]">
      {/* Project header + TOC */}
      <div className="mb-7 border-b pb-6">
        <div className="font-mono text-[10.5px] uppercase tracking-wide text-brand-teal">
          {t("projectEyebrow")}
        </div>
        <h1 className="mb-3.5 mt-2 text-[27px] font-semibold tracking-tight">{projectName}</h1>
        <div className="flex flex-col gap-1.5">
          {notes.map((n, i) => (
            <button
              key={n.id}
              type="button"
              onClick={() => onTocClick(n.id)}
              title={n.title}
              className="group flex items-baseline gap-2.5 text-left text-[13px] text-neutral-300 transition-colors hover:text-foreground"
            >
              <span className="w-5.5 shrink-0 font-mono text-[11px] text-neutral-600 group-hover:text-brand-teal">
                {String(i + 1).padStart(2, "0")}
              </span>
              <span className="min-w-0 flex-1 truncate group-hover:underline">{n.title}</span>
              <span className="shrink-0 font-mono text-[10px] text-neutral-600">{n.citationCount}</span>
            </button>
          ))}
        </div>
      </div>

      {/* Stitched notes */}
      {states.map((state, i) => (
        <CarnetSection
          key={notes[i].id}
          sectionId={carnetSectionId(notes[i].id)}
          index={i}
          fallbackTitle={notes[i].title}
          state={state}
          onCitationClick={onCitationClick}
          onNoteLinkClick={onTocClick}
          knownNoteIds={knownNoteIds}
        />
      ))}
    </div>
  )
}

/** A stitched note's date line: a placeholder until the note is loaded. */
function CarnetSectionDate({ state }: { state: CarnetEntryState }) {
  if (state.kind === "ready") return <NoteUpdatedAt date={state.note.updatedAt} />
  return <Skeleton className="inline-block h-3 w-16 align-middle" />
}

/** Stable DOM id for a carnet section, shared by the TOC scroll target and the
 *  section element. Prefixed so it can't collide with other ids on the page. */
function carnetSectionId(noteId: string): string {
  return `carnet-${noteId}`
}

/** One stitched note's state; a refetch error with data in hand stays ready. */
function carnetEntryState(r: {
  data: NoteDetail | undefined
  isError: boolean
  refetch: () => Promise<unknown>
}): CarnetEntryState {
  if (r.data !== undefined) return { kind: "ready", note: r.data }
  if (r.isError) return { kind: "error", retry: () => void r.refetch() }
  return { kind: "loading" }
}

function CarnetSection({
  sectionId,
  index,
  fallbackTitle,
  state,
  onCitationClick,
  onNoteLinkClick,
  knownNoteIds,
}: {
  sectionId: string
  index: number
  fallbackTitle: string
  state: CarnetEntryState
  onCitationClick: (c: ParsedCitation) => void
  onNoteLinkClick: (noteId: string) => void
  knownNoteIds: ReadonlySet<string>
}) {
  const note = state.kind === "ready" ? state.note : null
  return (
    <section id={sectionId} className={cn("scroll-mt-6", index > 0 && "mt-9 border-t pt-7")}>
      <div className="mb-1 flex items-baseline gap-2.5">
        <span className="font-mono text-xs text-neutral-600">{String(index + 1).padStart(2, "0")}</span>
        <span className="font-mono text-[11px] text-muted-foreground">
          <CarnetSectionDate state={state} />
        </span>
      </div>
      <h2 className="mb-3 text-xl font-semibold">{note === null ? fallbackTitle : note.title}</h2>
      <CarnetSectionBody
        state={state}
        onCitationClick={onCitationClick}
        onNoteLinkClick={onNoteLinkClick}
        knownNoteIds={knownNoteIds}
      />
    </section>
  )
}

function CarnetSectionBody({
  state,
  onCitationClick,
  onNoteLinkClick,
  knownNoteIds,
}: {
  state: CarnetEntryState
  onCitationClick: (c: ParsedCitation) => void
  onNoteLinkClick: (noteId: string) => void
  knownNoteIds: ReadonlySet<string>
}) {
  const t = useTranslations("research.carnet")
  if (state.kind === "loading") {
    return (
      <div className="space-y-2">
        <Skeleton className="h-4 w-full" />
        <Skeleton className="h-4 w-4/5" />
      </div>
    )
  }
  if (state.kind === "error") {
    // A failed note is said so, never rendered as an empty body.
    return <CardSharedLoadError layout="inline" message={t("loadError")} onRetry={state.retry} />
  }
  return (
    <NoteBody
      body={state.note.body_md ?? ""}
      ocr={state.note.ocr}
      onCitationClick={onCitationClick}
      onNoteLinkClick={onNoteLinkClick}
      knownNoteIds={knownNoteIds}
    />
  )
}
