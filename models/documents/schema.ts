// models/documents/schema.ts
// Open vocabulary maps for document facets (docType, lang, source).
// These drive the facet UI and badge rendering.
//
// Vocabularies are "open" per design/docs/03 — new codes can appear without
// a schema migration. Labels are i18n key suffixes; components use
// useTranslations("corpus.docTypes") and look up by code.
// Colors are Tailwind utility-class strings for the badge component.
//
// Observed sources derived from real MCP output (research note §6):
//   gallica   — Gallica digital library (ARK prefix: bpt6k, btv1b, bd6t)
//   catalogue — BnF Catalogue bibliographic notices (ARK prefix: cb)
//   databnf   — data.bnf.fr semantic URIs (ARK prefix: temp-work/)
//   other     — everything else
//
// Codes removed vs. slice 1 design-doc speculation:
//   retronews, arsenal, archives37 — not observed in any real MCP return.
//   Do not restore without a concrete ARK example that maps to them.
//
// No imports from other model directories — schema.ts is the foundation layer.

import type { Document, Prisma } from "@/lib/generated/prisma/client"

export type { Document }

/** Shape of a document to upsert (DocumentService.upsertMany). Mirrors the Document table columns. */
export type DocumentUpsertData = Omit<
  Prisma.DocumentCreateInput,
  "project" | "membership"
> & {
  projectId: string
  ark: string
}

/** What a resolve pass learned about one stub row: its ARK and the columns to write. */
export type ResolveRowWrite = {
  ark: string
  data: Prisma.DocumentUpdateManyMutationInput
}

/** One entry in a facet vocabulary map. */
export type VocabEntry = {
  /** i18n key suffix used to look up the display label. */
  label: string
  /** Tailwind class string for the badge: background + text color. */
  color: string
}

// ---------------------------------------------------------------------------
// Background metadata-resolution lifecycle (Document.resolveStatus)
// A freshly-added ARK is inserted as a "stub" (pending); the drainer resolves
// it via the BnF MCP (resolved) or marks it failed after the retry ceiling.
// See lib/documents/resolver.ts and playbook-adjacent plan async-resolve.
// ---------------------------------------------------------------------------

export const DOCUMENT_RESOLVE_STATUS = {
  PENDING: "pending",
  RESOLVED: "resolved",
  FAILED: "failed",
} as const

export type DocumentResolveStatus =
  (typeof DOCUMENT_RESOLVE_STATUS)[keyof typeof DOCUMENT_RESOLVE_STATUS]

// ---------------------------------------------------------------------------
// cb→Gallica canonicalization status (Document.canonicalStatus)
// Set on a catalogue notice (`cb…`) and driven by the BACKGROUND canonicalizer
// (lib/documents/canonicalizer.ts): `corpus_add` marks every newly-added notice
// "pending" and kicks a drain, which classifies each against its digitized
// Gallica reproduction and either swaps it (membership → Gallica doc, status
// cleared) or records why it stayed a notice. The detail panel keys its
// "promote" affordance off the terminal states: "api_error" → offer a manual
// retry; "not_digitized" → state it isn't on Gallica. A notice that WAS
// upgraded leaves no cb member, so it carries no status.
// See lib/bnf/direct.ts (classifyCanonical) and CorpusService.promoteNotice().
// ---------------------------------------------------------------------------

export const DOCUMENT_CANONICAL_STATUS = {
  /** Queued for (or mid-) background canonicalization — not yet classified. */
  PENDING: "pending",
  /** Last pass failed transiently (BnF API flakiness) — a retry may succeed. */
  API_ERROR: "api_error",
  /** Pass ran cleanly; no Gallica reproduction exists — catalogue-only notice. */
  NOT_DIGITIZED: "not_digitized",
} as const

export type DocumentCanonicalStatus =
  (typeof DOCUMENT_CANONICAL_STATUS)[keyof typeof DOCUMENT_CANONICAL_STATUS]

// ---------------------------------------------------------------------------
// Document type vocabulary (doc_type column)
// Canonical codes produced by lib/mcp/normalize.ts mapDocType().
// "open": unknown codes from future MCP output fall through to badge rendering
// with the raw code as label — they will not crash the UI.
// ---------------------------------------------------------------------------

// Colors are dark-first dataset tints (bg-{hue}/15 + text-{hue}); the hue
// mapping follows the prototype TYPES map (design/.dc.html lines 917-925).
const DOC_TYPE_VOCAB = {
  // Core codes observed via Gallica enum and Catalogue free-text mapping
  press: { label: "press", color: "bg-dataset-3/15 text-dataset-3" },
  book: { label: "book", color: "bg-dataset-2/15 text-dataset-2" },
  image: { label: "image", color: "bg-dataset-1/15 text-dataset-1" },
  map: { label: "map", color: "bg-dataset-4/15 text-dataset-4" },
  manuscript: { label: "manuscript", color: "bg-dataset-7/15 text-dataset-7" },
  // Gallica-enum-specific codes added in slice 2 (real MCP output observed)
  score: { label: "score", color: "bg-dataset-2/15 text-dataset-2" },
  video: { label: "video", color: "bg-dataset-5/15 text-dataset-5" },
  audio: { label: "audio", color: "bg-dataset-3/15 text-dataset-3" },
  poster: { label: "poster", color: "bg-dataset-6/15 text-dataset-6" },
  // Low-priority codes from older design-doc spec; present in some Catalogue records
  estampe: { label: "estampe", color: "bg-dataset-6/15 text-dataset-6" },
  enlum: { label: "enlum", color: "bg-dataset-1/15 text-dataset-1" },
  charte: { label: "charte", color: "bg-dataset-4/15 text-dataset-4" },
  // Gallica's `objet` maps here (lib/mcp/vocab.ts GALLICA_DOC_TYPE); it was
  // missing from this map, so the UI rendered the raw code.
  object: { label: "object", color: "bg-dataset-5/15 text-dataset-5" },
  // Printed text of undetermined nature. Gallica labels monographs AND press
  // issues `text` when a search is run without a doc_type filter; mapping that
  // to `book` would mislabel press as books, so the ambiguity is kept visible
  // (canonicalDocTypeFromLabel in lib/mcp/vocab.ts) and corpus_search asks for
  // a rerun with doc_type.
  text: { label: "text", color: "bg-dataset-2/15 text-dataset-2" },
  // Catch-all for Catalogue free-text types that do not match any known pattern
  other: { label: "other", color: "bg-muted text-muted-foreground" },
} as const satisfies Record<string, VocabEntry>

/** A canonical docType code — the keys of the vocabulary. */
export type DocTypeCode = keyof typeof DOC_TYPE_VOCAB

/**
 * The docType vocabulary, looked up by a STORED code. The column is open (a
 * future MCP code renders with its raw label), so lookups take any string and
 * may miss; code that NAMES a type uses DOC_TYPE_CODE, which is checked.
 */
export const DOC_TYPE: Readonly<Record<string, VocabEntry>> = DOC_TYPE_VOCAB

/** The canonical codes code refers to by name — each one checked against the vocabulary. */
export const DOC_TYPE_CODE = {
  PRESS: "press",
  BOOK: "book",
  IMAGE: "image",
  MAP: "map",
  MANUSCRIPT: "manuscript",
  SCORE: "score",
  VIDEO: "video",
  AUDIO: "audio",
  POSTER: "poster",
  ESTAMPE: "estampe",
  ENLUM: "enlum",
  CHARTE: "charte",
  OBJECT: "object",
  TEXT: "text",
  OTHER: "other",
} as const satisfies Record<string, DocTypeCode>

// Record kind (BufferItem.arkKind, and the SQL mirror arkKindWhere over
// Document) — WHAT a BnF record is, as opposed to what its content is
// (docType). The classifier and its SQL mirror are in lib/documents/ark-kind.ts.
// ---------------------------------------------------------------------------

/** The `cb…` id prefix of a BnF catalogue notice. */
export const CATALOGUE_ARK_PREFIX = "cb"

export const ARK_KIND = {
  PERIODICAL_ISSUE: "periodical_issue",
  PERIODICAL_COLLECTION: "periodical_collection",
  MONOGRAPH: "monograph",
  IMAGE: "image",
  CATALOGUE_NOTICE: "catalogue_notice",
  OTHER_DOCUMENT: "other_document",
  UNKNOWN: "unknown",
} as const
export type ArkKind = (typeof ARK_KIND)[keyof typeof ARK_KIND]
/** ARK_KIND's values as a tuple, for z.enum. */
export const ARK_KIND_VALUES = [
  ARK_KIND.PERIODICAL_ISSUE,
  ARK_KIND.PERIODICAL_COLLECTION,
  ARK_KIND.MONOGRAPH,
  ARK_KIND.IMAGE,
  ARK_KIND.CATALOGUE_NOTICE,
  ARK_KIND.OTHER_DOCUMENT,
  ARK_KIND.UNKNOWN,
] as const satisfies readonly ArkKind[]

/**
 * Every Gallica typedoc subcategory (the second ":"-segment of a setSpec), as
 * published by the live ListSets output (verified 2026-10-22). It is the closed
 * vocabulary `gallicaSubtype()` (lib/mcp/vocab.ts) can return and the corpus
 * `subtype` filter validates against, so a typo is refused instead of silently
 * matching nothing. A subtype Gallica adds later is stored (the column is free
 * text) but cannot be filtered on until it is added here.
 */
export const KNOWN_SUBTYPES = [
  "atlas",
  "carte",
  "cartes",
  "coupe",
  "dessins",
  "diagramme",
  "estampes",
  "fascicules",
  "globe",
  "maquette",
  "objets",
  "photographies",
  "plan",
  "teledetection",
  "titres",
  "vue",
] as const

/** Canonical docTypes whose digitized document is an image. */
export const ARK_KIND_IMAGE_TYPES = [
  DOC_TYPE_CODE.IMAGE,
  DOC_TYPE_CODE.POSTER,
  DOC_TYPE_CODE.ESTAMPE,
  DOC_TYPE_CODE.ENLUM,
] as const satisfies readonly DocTypeCode[]
/** Canonical docTypes whose digitized document is neither text nor image. */
export const ARK_KIND_OTHER_DOCUMENT_TYPES = [
  DOC_TYPE_CODE.MAP,
  DOC_TYPE_CODE.MANUSCRIPT,
  DOC_TYPE_CODE.SCORE,
  DOC_TYPE_CODE.AUDIO,
  DOC_TYPE_CODE.VIDEO,
  DOC_TYPE_CODE.OBJECT,
  DOC_TYPE_CODE.CHARTE,
] as const satisfies readonly DocTypeCode[]
/** Gallica digitized-document ARK prefixes (the complement of `cb`). */
export const GALLICA_ARK_PREFIXES = ["bpt6k", "btv1b", "bd6t"] as const

/** The i18n key of each kind under `corpus.buffer.kinds` (keys are camelCase,
 *  codes are snake_case — next-intl keys never carry the domain code). */
export const ARK_KIND_I18N_KEY = {
  [ARK_KIND.PERIODICAL_ISSUE]: "periodicalIssue",
  [ARK_KIND.PERIODICAL_COLLECTION]: "periodicalCollection",
  [ARK_KIND.MONOGRAPH]: "monograph",
  [ARK_KIND.IMAGE]: "image",
  [ARK_KIND.CATALOGUE_NOTICE]: "catalogueNotice",
  [ARK_KIND.OTHER_DOCUMENT]: "otherDocument",
  [ARK_KIND.UNKNOWN]: "unknown",
} as const satisfies Record<ArkKind, string>


/**
 * Kind → hue for the buffer's kind facet. `satisfies` binds the map to the
 * enum, as INGESTION_CLASS_COLOR does: a kind without a colour is a type error.
 */
export const ARK_KIND_COLOR = {
  [ARK_KIND.PERIODICAL_ISSUE]: "var(--dataset-3)",
  [ARK_KIND.PERIODICAL_COLLECTION]: "var(--dataset-6)",
  [ARK_KIND.MONOGRAPH]: "var(--dataset-2)",
  [ARK_KIND.IMAGE]: "var(--dataset-1)",
  [ARK_KIND.CATALOGUE_NOTICE]: "var(--dataset-4)",
  [ARK_KIND.OTHER_DOCUMENT]: "var(--dataset-7)",
  [ARK_KIND.UNKNOWN]: "var(--neutral-500)",
} satisfies Record<ArkKind, string>

// ---------------------------------------------------------------------------
// Language vocabulary (lang column)
// ISO 639-1 codes as normalised by lib/mcp/normalize.ts (MARC → ISO map).
// Open set: unknown codes are stored as-is; extend the MARC map on observation.
// ---------------------------------------------------------------------------

// Languages render as a subtle neutral chip (the prototype keeps language a
// secondary signal; type carries the color). Uniform, dark-first.
const LANG_CHIP = "bg-secondary text-muted-foreground"
export const LANG: Record<string, VocabEntry> = {
  fr: { label: "fr", color: LANG_CHIP },
  en: { label: "en", color: LANG_CHIP },
  la: { label: "la", color: LANG_CHIP },
  de: { label: "de", color: LANG_CHIP },
  it: { label: "it", color: LANG_CHIP },
  es: { label: "es", color: LANG_CHIP },
  pt: { label: "pt", color: LANG_CHIP },
  nl: { label: "nl", color: LANG_CHIP },
  grc: { label: "grc", color: LANG_CHIP },
  el: { label: "el", color: LANG_CHIP },
  ru: { label: "ru", color: LANG_CHIP },
  ja: { label: "ja", color: LANG_CHIP },
  zh: { label: "zh", color: LANG_CHIP },
  ar: { label: "ar", color: LANG_CHIP },
  he: { label: "he", color: LANG_CHIP },
} as const

/**
 * How the BnF names a document's language in the manifest's "Langue" field —
 * its French label, not an ISO code. worker-v2 copies it onto the entry
 * unchanged, so `rag_keyword_search`'s `lang` filter must be written this way
 * (an exact match on the stored value).
 */
export const BNF_LANGUAGE_LABEL = {
  FRENCH: "Français",
  ENGLISH: "Anglais",
} as const

// ---------------------------------------------------------------------------
// Source vocabulary (source column)
// Derived by sourceFromArk() in lib/mcp/normalize.ts from the ARK identifier
// prefix. Only sources observed in real MCP output are listed here.
// ---------------------------------------------------------------------------

/** The source codes code refers to by name (sourceFromArk, lib/mcp/vocab.ts). */
export const DOCUMENT_SOURCE = {
  GALLICA: "gallica",
  CATALOGUE: "catalogue",
  DATABNF: "databnf",
  OTHER: "other",
} as const
export type DocumentSource = (typeof DOCUMENT_SOURCE)[keyof typeof DOCUMENT_SOURCE]

export const SOURCE: Record<string, VocabEntry> = {
  gallica: { label: "gallica", color: "bg-dataset-3/15 text-dataset-3" },
  catalogue: { label: "catalogue", color: "bg-dataset-2/15 text-dataset-2" },
  databnf: { label: "databnf", color: "bg-dataset-1/15 text-dataset-1" },
  other: { label: "other", color: "bg-muted text-muted-foreground" },
} as const

// ---------------------------------------------------------------------------
// Ingestion classification (numérisation & océrisation)
// Mirrors the ingestion pipeline contract in design/docs/07: a document is
// ingestable iff it carries text the pipeline can index. Derived from real
// signals — digitization (a Gallica IIIF manifest), OCR availability
// (ocr_available from the MCP), and doc type — NOT a per-type heuristic.
//
//   ocr          — has an OCR text layer → ingested via its text
//   vision       — digitized image-like type without OCR → described by a
//                  vision model (Gemma), then ingested
//   sans_texte   — digitized text-like type without OCR → NOT ingested
//                  (this pipeline does not run fallback OCR)
//   non_numerise — not digitized at all → NOT ingested
// ---------------------------------------------------------------------------

export const INGESTION_CLASS = {
  OCR: "ocr",
  VISION: "vision",
  SANS_TEXTE: "sans_texte",
  NON_NUMERISE: "non_numerise",
} as const

export type IngestionClass =
  (typeof INGESTION_CLASS)[keyof typeof INGESTION_CLASS]

/**
 * Doc types whose primary content is a single image (no native text), so an
 * OCR-less copy is still ingestable via vision description rather than dropped.
 * Exported so the snapshot query can build the equivalent SQL predicate when
 * filtering by ingestion class (keep the two in sync — one source of truth).
 */
export const INGESTION_IMAGE_LIKE_TYPES = [
  "image",
  "poster",
  "estampe",
  "map",
  "enlum",
  "video",
  "audio",
] as const

const IMAGE_LIKE_TYPES = new Set<string>(INGESTION_IMAGE_LIKE_TYPES)

/**
 * Classify a resolved document for the numérisation/ingestion buckets.
 *
 * `digitized` is whether the document has a Gallica IIIF surface — callers pass
 * `Boolean(doc.iiifManifestUrl)` (manifests are Gallica-only; see
 * lib/mcp/vocab.ts iiifManifestUrl).
 */
export function classifyIngestion(d: {
  docType: string | null
  ocrAvailable: boolean | null
  digitized: boolean
}): IngestionClass {
  if (!d.digitized) return INGESTION_CLASS.NON_NUMERISE
  if (d.ocrAvailable === true) return INGESTION_CLASS.OCR
  if (d.docType !== null && IMAGE_LIKE_TYPES.has(d.docType)) {
    return INGESTION_CLASS.VISION
  }
  return INGESTION_CLASS.SANS_TEXTE
}

/**
 * Bucket → hue for the numérisation breakdown card.
 *
 * Colours live beside their vocabulary, as DOC_TYPE/LANG/SOURCE above do, and
 * `satisfies` binds the map to the enum: adding a class without a colour is a
 * type error rather than a bar that silently renders `background: undefined`.
 */
export const INGESTION_CLASS_COLOR = {
  [INGESTION_CLASS.OCR]: "var(--info)",
  [INGESTION_CLASS.VISION]: "var(--dataset-1)",
  [INGESTION_CLASS.SANS_TEXTE]: "var(--warning)",
  [INGESTION_CLASS.NON_NUMERISE]: "var(--neutral-500)",
} satisfies Record<IngestionClass, string>

/** Whether a classification will be sent to the index (text or vision). */
export function isIngestableClass(c: IngestionClass): boolean {
  return c === INGESTION_CLASS.OCR || c === INGESTION_CLASS.VISION
}

// ---------------------------------------------------------------------------
// Indexation outcome (Document.indexedAt + Document.indexError)
//
// classifyIngestion() above is a PRE-FLIGHT predicate — "would this document be
// sent to the index". This is the OUTCOME — "what actually became of it". The
// two answer different questions and conflating them is the mistake this exists
// to stop: a corpus can be 100% `ocr` by class and still be missing a third of
// its documents because the ingest run shed them.
//
//   indexed      — indexedAt is set. The document is in the RAG index and the
//                  agent can retrieve it.
//   failed       — sent to the worker, never came back indexed, and carries a
//                  reason (rate_limited, page-fail-ratio, embed_failed, …).
//   excluded     — never sent, because it is not ingestable. Not a failure:
//                  a catalogue notice or a scan with no text layer has nothing
//                  to index.
//   not_ingested — eligible, but no ingest run has covered it yet (added after
//                  the last run, or ingestion never run on this project).
//
// The four are mutually exclusive and total: every document lands in exactly
// one, so the counts always sum to the corpus size.
//
// COUPLING: the `excluded` arm mirrors IngestService._partitionByIngestability()
// — the same class test, the same `confident` guard AND the same paid-OCR
// carve-out, so a document reads as `excluded` here iff submit() would have
// dropped it into IngestJob.excludedArks rather than into `paidOcr`.
// Change one and you must change the other; models/corpus/queries.ts carries the
// SQL mirror of this function and is bound by the same rule.
// ---------------------------------------------------------------------------

export const INDEXATION_OUTCOME = {
  INDEXED: "indexed",
  FAILED: "failed",
  EXCLUDED: "excluded",
  NOT_INGESTED: "not_ingested",
} as const

export type IndexationOutcome =
  (typeof INDEXATION_OUTCOME)[keyof typeof INDEXATION_OUTCOME]

/**
 * What became of this document at ingestion time.
 *
 * `digitized` is `Boolean(doc.iiifManifestUrl)`, as for {@link classifyIngestion}.
 *
 * A document indexed WITH a warning (`indexedAt` and `indexError` both set — the
 * F13 partial-transcription annotation, see IngestService.commit) is `indexed`:
 * it IS retrievable. The annotation is not lost — {@link indexationWarning}
 * surfaces it separately, because "in the index, imperfectly" is a different
 * statement from "not in the index".
 */
export function classifyOutcome(
  d: {
    indexedAt: Date | null
    indexError: string | null
    docType: string | null
    ocrAvailable: boolean | null
    digitized: boolean
    resolveStatus: string
    lang: string | null
  },
  opts: { paidOcrEnabled: boolean },
): IndexationOutcome {
  if (d.indexedAt !== null) return INDEXATION_OUTCOME.INDEXED
  if (d.indexError !== null) return INDEXATION_OUTCOME.FAILED

  // Never indexed and no error recorded — it was either never sent, or not yet
  // sent. Only an ingestability verdict we are CONFIDENT in separates the two:
  // an unresolved digitized stub might still turn out to carry OCR, so it is
  // "not yet", never "never". Mirrors _partitionByIngestability's guard.
  const cls = classifyIngestion(d)
  const confident =
    !d.digitized || d.resolveStatus === DOCUMENT_RESOLVE_STATUS.RESOLVED
  if (!confident) return INDEXATION_OUTCOME.NOT_INGESTED
  if (isIngestableClass(cls)) return INDEXATION_OUTCOME.NOT_INGESTED

  // The paid-OCR lane. _partitionByIngestability does NOT drop a digitized,
  // OCR-less, Latin-script document into `excluded` when the project has paid
  // OCR on: it splits into the `paidOcr` bucket and IS sent once the spend is
  // confirmed. Calling it "nothing to index" would be a false statement about
  // 8 122 documents in production — the precise kind of false absence this
  // whole classification exists to stop. It is `not_ingested`: nothing has
  // covered it yet, and something still can.
  if (
    opts.paidOcrEnabled &&
    cls === INGESTION_CLASS.SANS_TEXTE &&
    isLatinScriptLang(d.lang)
  ) {
    return INDEXATION_OUTCOME.NOT_INGESTED
  }

  return INDEXATION_OUTCOME.EXCLUDED
}

/**
 * Bucket → hue for the indexation breakdown card. Semantic, and deliberately
 * consistent with INGESTION_CLASS_COLOR: the bucket a librarian may need to act
 * on is `--warning`, an outright failure `--destructive`, a healthy bucket
 * `--success`, and one that is merely inert (nothing to index) neutral.
 */
export const INDEXATION_OUTCOME_COLOR = {
  [INDEXATION_OUTCOME.INDEXED]: "var(--success)",
  [INDEXATION_OUTCOME.FAILED]: "var(--destructive)",
  [INDEXATION_OUTCOME.NOT_INGESTED]: "var(--warning)",
  [INDEXATION_OUTCOME.EXCLUDED]: "var(--neutral-500)",
} satisfies Record<IndexationOutcome, string>

/**
 * The reason string carried by a document that IS indexed but was flagged during
 * the run (partial transcription, low page yield). Null for every other state —
 * on a `failed` document the reason is the failure itself, not a warning, and
 * the caller reads `indexError` directly.
 */
export function indexationWarning(d: {
  indexedAt: Date | null
  indexError: string | null
}): string | null {
  return d.indexedAt !== null ? d.indexError : null
}

// ---------------------------------------------------------------------------
// Failure reasons (Document.indexError), for librarian-facing copy
//
// The worker writes a machine reason, and it is NOT a bare token: a stage
// appends its detail, so the column holds things like
// "page-fail-ratio 3/4 > 0.5" or "embed_failed_after_retries: 429". The stable
// part is the LEADING token — everything before the first space or colon — so
// that is what we key on. Matching the whole string would silently fall through
// to the raw text for every reason that carries detail, which is most of them.
//
// The vocabulary is open (worker-v2/src/stages/* adds to it freely), so an
// unrecognised token falls back to the raw string rather than being dropped: a
// reason we cannot name is still worth showing a librarian, and swallowing it
// would hide an entire failure mode. Callers keep the raw string available
// regardless — the label is a summary, not a replacement.
// ---------------------------------------------------------------------------

/**
 * Worker reason token → i18n key suffix under `corpus.indexation.reasons`.
 *
 * Grouped by what the librarian needs to know (was there text to index? did the
 * BnF throttle us? did transcription fail?) rather than by which pipeline stage
 * raised it — `ocr_submit` vs `ocr_poll` is our plumbing, not their problem.
 */
const INDEXATION_REASON_KEY: Record<string, string> = {
  // Nothing to index — the document carried no usable text or images.
  assemble_no_text: "noText",
  describe_no_pages: "noText",
  ocr_submit_no_images: "noText",
  embed_no_pages: "noText",
  // Transcription did not complete.
  ocr_timeout: "ocrFailed",
  ocr_batch_failed: "ocrFailed",
  ocr_submit_failed_after_retries: "ocrFailed",
  ocr_poll_failed_after_retries: "ocrFailed",
  describe_failed_after_retries: "ocrFailed",
  assemble_failed_after_retries: "ocrFailed",
  // Too many pages of the document failed for the result to be trustworthy.
  "page-fail-ratio": "partialPages",
  // BnF throttling shed the document.
  rate_limited: "rateLimited",
  // Indexing itself failed after the content was in hand.
  embed_failed_after_retries: "indexFailed",
  register_missing_artifacts: "indexFailed",
  // The per-ARK OCR-quality artifact could not be built (worker-v2
  // stages/ocr-quality.ts): a terminal pipeline failure, not a BnF one.
  ocr_quality_no_metadata: "indexFailed",
  ocr_quality_missing_sidecar: "indexFailed",
  ocr_quality_corrupt_sidecar: "indexFailed",
  ocr_quality_corrupt_metadata: "indexFailed",
  // Left out of the index by the run, not failed (the worker's skip reasons):
  // the librarian did not confirm the paid OCR; the ingestion was cancelled; the
  // quota ran out.
  paid_ocr_not_confirmed: "paidOcrNotConfirmed",
  cancelled: "cancelled",
  quota: "quota",
}

/**
 * The i18n key suffix for a raw `indexError` string, or null when the reason is
 * one we have no copy for — the caller then shows the raw string, which is the
 * honest fallback.
 */
export function indexationReasonKey(reason: string): string | null {
  const token = reason.split(/[\s:]/, 1)[0]
  return INDEXATION_REASON_KEY[token] ?? null
}

// ---------------------------------------------------------------------------
// Script eligibility for paid fallback OCR
// ---------------------------------------------------------------------------
// Mistral OCR transcribes Latin-script historical print well, but mangles
// non-Latin scripts (verified: 16th-c. Greek came back as garbled Greek letters
// — wrong words, broken accents). We don't offer (or charge for) paid OCR on
// scripts we can't faithfully transcribe. The decision keys on Document.lang,
// which BnF populates with ISO 639 codes; the non-Latin ones present in the
// corpus are grc / ar / he, plus the broader set below for completeness.
//
// A null/unknown lang is treated as ELIGIBLE (presumed Latin): the BnF print
// corpus is French/Latin-dominant and null means "not yet resolved", not
// "non-Latin" — the genuinely non-Latin docs carry an explicit code. The
// per-ingestion confirmation still gives the librarian the final say.

/**
 * ISO 639-1/2/3 codes whose primary script is NOT Latin. Lowercased.
 *
 * Exported as an array so models/corpus/queries.ts can build the equivalent SQL
 * predicate for the paid-OCR carve-out — same reason INGESTION_IMAGE_LIKE_TYPES
 * is. Keep the two in step.
 */
export const NON_LATIN_SCRIPT_LANG_CODES = [
  // Greek
  "el", "ell", "gre", "grc",
  // Hebrew / Yiddish
  "he", "heb", "iw", "yi", "yid",
  // Arabic / Persian / Urdu / Syriac
  "ar", "ara", "fa", "fas", "per", "ur", "urd", "syr", "syc",
  // CJK
  "zh", "zho", "chi", "ja", "jpn", "ko", "kor",
  // Cyrillic
  "ru", "rus", "uk", "ukr", "be", "bel", "bg", "bul", "mk", "mkd",
  "sr", "srp",
  // Caucasian / South & SE Asian / others
  "hy", "hye", "arm", "ka", "kat", "geo", "th", "tha",
  "hi", "hin", "bn", "ben", "ta", "tam", "am", "amh",
  "sa", "san", "cop",
] as const

const NON_LATIN_SCRIPT_LANGS = new Set<string>(NON_LATIN_SCRIPT_LANG_CODES)

/**
 * Whether a document's language is written in Latin script — i.e. whether paid
 * fallback OCR can faithfully transcribe it. Non-Latin codes return false;
 * null/unknown returns true (presumed Latin — see the note above).
 */
export function isLatinScriptLang(lang: string | null | undefined): boolean {
  if (!lang) return true
  return !NON_LATIN_SCRIPT_LANGS.has(lang.trim().toLowerCase())
}

// ---------------------------------------------------------------------------
// OCR quality — DocumentOcr / DocumentFolio (feedback 2026-09-29 #7, Track B)
//
// Per ARK, global across projects (plan D8): the OCR quality is a property of
// the BnF content, not of a project. Every read takes the reader's corpus
// project and returns nothing for an ARK outside it (DocumentQueries).
// Values mirror worker-v2/src/domain/types.ts (OCR_SOURCE, DocOcrQuality); the
// wire schema in lib/cluster/ocr-quality.ts validates them. Change both sides
// together. The "low" decision and the views are pure functions in
// lib/ocr/quality.ts (they need the app-wide threshold constant, which this
// foundation file may not import).
// ---------------------------------------------------------------------------

/**
 * What produced a prepared folio's text. Only `alto` carries a measured quality
 * (the mean ALTO word confidence); a Mistral page's own confidence does not
 * flag hallucinations and a vision page is a description, so both are recorded
 * with a null quality and are never "low" (plan D2/D3).
 */
export const OCR_SOURCE = {
  ALTO: "alto",
  MISTRAL: "mistral",
  VISION: "vision",
} as const
export type OcrSource = (typeof OCR_SOURCE)[keyof typeof OCR_SOURCE]

/**
 * DocumentOcr.status (plan D18, plus the app-side quarantine):
 *   pending      — asked, never answered (a transport failure);
 *   available    — the folios are stored; only a new `available` or an
 *                  `incompatible` answer moves it;
 *   building     — the worker is building the artifact (backfill), recheck later;
 *   incompatible — the artifact is another version than the app reads (a
 *                  deploy mismatch), recheck in 24 h or at the fixing deploy;
 *   unavailable  — the worker cannot build it, or the app could not sync it
 *                  (`reason` says which), recheck in 24 h;
 *   quarantined  — OCR_SYNC_MAX_ATTEMPTS rejections or outage strikes in a
 *                  row; a LONG backoff, never terminal (24 h doubling to 7
 *                  days, at once on a re-ingest's resync), healed by any answer.
 */
export const OCR_SYNC_STATUS = {
  /** Asked, never answered yet (a transport failure stored its backoff). */
  PENDING: "pending",
  AVAILABLE: "available",
  BUILDING: "building",
  /** The worker's artifact is another version (`v`) than the app reads: a deploy problem, retried. */
  INCOMPATIBLE: "incompatible",
  UNAVAILABLE: "unavailable",
  QUARANTINED: "quarantined",
} as const
export type OcrSyncStatus = (typeof OCR_SYNC_STATUS)[keyof typeof OCR_SYNC_STATUS]

/** The app-side reason prefixes stored in DocumentOcr.reason (the worker's own reasons are stored as sent). */
export const OCR_SYNC_REASON = {
  /** The worker's answer for this ARK broke the contract (backoff, then quarantine). */
  REJECTED: "sync_rejected",
  /**
   * The worker fails on this ARK ALONE: asked by itself it failed on the
   * transport twice per drain, bracketed by answered controls, in
   * OCR_SYNC_MAX_ATTEMPTS drains (lib/documents/ocr-sync.ts).
   */
  WORKER_FAILS_ALONE: "worker_fails_alone",
  /** The worker's artifact for this ARK is another version than the app reads. */
  INCOMPATIBLE: "artifact_version",
} as const

/**
 * The status a READER sees for a document: the stored statuses plus `pending`
 * — an ARK with NO DocumentOcr row yet (never stored: the absence of the row
 * is the state). Distinct from "not low".
 */
export const DOCUMENT_OCR_STATUS = OCR_SYNC_STATUS
export type DocumentOcrStatus = (typeof DOCUMENT_OCR_STATUS)[keyof typeof DOCUMENT_OCR_STATUS]

/**
 * What a reader knows of ONE cited (or retrieved) folio's OCR quality. Every
 * reader — tools, pills, banner, side panel, exports — uses this vocabulary,
 * and the model-facing descriptions and prompt are built from it.
 *   recorded       — the stored quality (low, not low, or unscored);
 *   pending        — the document's quality is not synced YET (no row, building);
 *   unavailable    — the document's quality cannot be obtained (unavailable,
 *                    quarantined) — not "yet";
 *   not_recorded   — the document is synced but this folio has no stored row:
 *                    it was not a prepared page — permanent;
 *   no_folio       — the reference carries no folio;
 *   corpus_revoked — the reader's grant on the corpus was revoked: its
 *                    Document and OCR rows are no longer read;
 *   check_failed   — reading the quality failed (it is not known, not "good").
 */
export const FOLIO_OCR_STATE = {
  RECORDED: "recorded",
  PENDING: "pending",
  UNAVAILABLE: "unavailable",
  NOT_RECORDED: "not_recorded",
  NO_FOLIO: "no_folio",
  CORPUS_REVOKED: "corpus_revoked",
  CHECK_FAILED: "check_failed",
} as const
export type FolioOcrStateKind = (typeof FOLIO_OCR_STATE)[keyof typeof FOLIO_OCR_STATE]

/** Whether a reader may read OCR rows at all, or why not. */
export const OCR_ACCESS = {
  OK: "ok",
  CORPUS_REVOKED: "corpus_revoked",
  CHECK_FAILED: "check_failed",
} as const
export type OcrAccess = (typeof OCR_ACCESS)[keyof typeof OCR_ACCESS]

/** One (ark, folio) whose stored quality a reader wants. */
export type FolioRef = { ark: string; folio: number }

/** Query shape: the columns the ingest submit classifier reads per ARK. */
export const documentIngestClassificationRow = {
  select: {
    ark: true,
    docType: true,
    ocrAvailable: true,
    iiifManifestUrl: true,
    resolveStatus: true,
    lang: true,
  },
} satisfies Prisma.DocumentDefaultArgs
export type DocumentIngestClassificationRow = Prisma.DocumentGetPayload<
  typeof documentIngestClassificationRow
>

/** Query shape: a document's stored page count (the paid-OCR estimate input). */
export const documentPagesRow = {
  select: { ark: true, pages: true },
} satisfies Prisma.DocumentDefaultArgs
export type DocumentPagesRow = Prisma.DocumentGetPayload<typeof documentPagesRow>

/** Query shape: a document's index outcome (the failed-ARK retry input). */
export const documentIndexOutcomeRow = {
  select: { ark: true, indexedAt: true, indexError: true },
} satisfies Prisma.DocumentDefaultArgs
export type DocumentIndexOutcomeRow = Prisma.DocumentGetPayload<typeof documentIndexOutcomeRow>

/** Query shape: the columns a ClusterDoc is built from. */
export const documentClusterRow = {
  select: {
    ark: true,
    title: true,
    year: true,
    docType: true,
    subtype: true,
    lang: true,
    source: true,
    iiifManifestUrl: true,
  },
} satisfies Prisma.DocumentDefaultArgs
export type DocumentClusterRow = Prisma.DocumentGetPayload<typeof documentClusterRow>

/** Query shape: one folio's stored quality (every scalar column of DocumentFolio). */
export const documentFolioRow = {
  select: {
    ark: true,
    folio: true,
    ocrSource: true,
    ocrQuality: true,
    wordCount: true,
  },
} satisfies Prisma.DocumentFolioDefaultArgs
export type DocumentFolioRow = Prisma.DocumentFolioGetPayload<typeof documentFolioRow>

/** Query shape: a document's sync status only (no folios). */
export const documentOcrStatusRow = {
  select: { ark: true, status: true },
} satisfies Prisma.DocumentOcrDefaultArgs
export type DocumentOcrStatusRow = Prisma.DocumentOcrGetPayload<typeof documentOcrStatusRow>

/** Query shape: a document's OCR summary with every stored folio. */
export const documentOcrWithFolios = {
  select: {
    ark: true,
    status: true,
    ocrRate: true,
    reason: true,
    folios: documentFolioRow,
  },
} satisfies Prisma.DocumentOcrDefaultArgs
export type DocumentOcrWithFolios = Prisma.DocumentOcrGetPayload<typeof documentOcrWithFolios>

/** One folio's OCR quality as every reader (tools, pills, sheet, export) sees it. */
export type FolioOcrView = {
  ark: string
  folio: number
  ocrSource: OcrSource
  /** Mean ALTO word confidence in [0, 1]; null when unscored. */
  ocrQuality: number | null
  /** ALTO word count; null for non-ALTO sources. */
  wordCount: number | null
  /** isLowOcr(ocrQuality) — lib/ocr/quality.ts. */
  low: boolean
}

/**
 * A note's OCR rows as the note views receive them (NoteDetail.ocr): the
 * stored quality of its cited folios and the sync status of the cited
 * documents — or why they are not given (a revoked grant, a failed read).
 */
export type NoteOcrRows =
  | { access: typeof OCR_ACCESS.OK; folioOcr: DocumentFolioRow[]; documentOcr: DocumentOcrStatusRow[] }
  | { access: typeof OCR_ACCESS.CORPUS_REVOKED }
  | { access: typeof OCR_ACCESS.CHECK_FAILED }

/** A document's OCR summary — GET /api/projects/[id]/documents/ocr and doc_get. */
export type DocumentOcrView = {
  ark: string
  status: DocumentOcrStatus
  /** The manifest "Taux OCR" / 100; null when BnF publishes none or not synced. */
  ocrRate: number | null
  /** Why the document's quality is not available (unavailable / quarantined). */
  reason: string | null
  /** Every stored folio, folio-ascending. Empty while pending. */
  folios: FolioOcrView[]
}

/**
 * What one worker sync answer writes, per ARK (DocumentService.recordOcrSync):
 *   available   → replace the ARK's folios and mark it available;
 *   building    → status only (folios left as they are);
 *   unavailable → status + reason only (folios left as they are).
 * `checkedAt` is the time of the answer, stamped on every row.
 */
export type OcrSyncWritePlan = {
  checkedAt: Date
  available: Array<{
    ark: string
    ocrRate: number | null
    folios: Array<{
      folio: number
      ocrSource: OcrSource
      ocrQuality: number | null
      wordCount: number | null
    }>
  }>
  building: string[]
  unavailable: Array<{ ark: string; reason: string }>
  /** Artifacts of another version than the app reads: `v` is the worker's. */
  incompatible: Array<{ ark: string; v: number }>
}

/** One sync batch as written: the plan, and the ARKs whose artifact is broken (for the drainer to reject). */
export type OcrSyncBatchResult = {
  plan: OcrSyncWritePlan
  broken: Array<{ ark: string; message: string }>
}
