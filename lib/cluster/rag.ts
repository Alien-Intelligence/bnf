import "server-only"
// lib/cluster/rag.ts
// Facade that routes RAG queries to the real cluster or the fake in-process
// implementation based on the CLUSTER_MODE environment variable.
//
// CLUSTER_MODE=fake            → FakeRagRunner (no network, no ML)
// CLUSTER_MODE=real             → RealRagRunner (data-cluster MCP, real Qdrant)
// unset or any other value      → throws (lib/cluster/mode.ts)
//
// All application code that needs RAG results imports ClusterRagClient from
// this module — never FakeRagRunner / RealRagRunner directly.
//
// Corpus versions: the cluster index has NO notion of a corpus version. Chunks
// and entries carry no version field, and no MCP tool filters by one, so every
// read sees the project dataset's current entries — including entries an
// in-flight ingest has already written. The agent tools gate on the project
// HAVING a committed ingested version (ingestion-guard.ts); they cannot scope a
// read to it, and these requests do not pretend to.
//
// Every request carries the caller's AbortSignal (the turn's `ctx.signal`), and
// every offset and length is in Unicode code points (folio-text.ts).

import type { DatasetId, EntryId } from "./composite-ids"
import type { DocumentFolios } from "./folio-text"
import { CLUSTER_MODE, clusterMode } from "./mode"

// ---------------------------------------------------------------------------
// Public types (shared by fake and real implementations)
// ---------------------------------------------------------------------------

/**
 * Where a project's resolved cluster dataset id is remembered between calls.
 * lib/cluster never imports models/: the caller (an agent tool, an entry
 * point) hands the real runner a cache backed by `Project.clusterDatasetId`
 * (lib/agent/tools/cluster-dataset-cache.ts). The fake runner ignores it.
 *
 * `read` returns the stored value as written — plain text, not yet trusted as
 * a composite id; the runner validates it before use. Both calls may fail
 * (a database error); the failure propagates.
 */
export interface ClusterDatasetIdCache {
  read(projectId: string): Promise<string | null>
  write(projectId: string, datasetId: DatasetId): Promise<void>
}

/** The cache every request carries, on the field every runner reads it from. */
interface DatasetIdCached {
  /** Remembers the project's resolved dataset id (the fake runner ignores it). */
  datasetIdCache: ClusterDatasetIdCache
}

export interface RagPassage {
  /** BnF ARK identifier — opaque, verbatim from the cluster index. */
  ark: string
  /**
   * Physical folio (1-based page number within the document), or null when the
   * source chunk has no folio (e.g. single-image documents). A citation
   * requires a folio — the agent cites in prose, not `[[ark|label|folio]]`,
   * when this is null (see playbook/citations.md). Never invented.
   */
  folio: number | null
  /** Plain-text extract returned by the cluster. */
  snippet: string
  /** Cosine similarity score in [0, 1]. */
  score: number
  /**
   * Code-point range of the snippet within the entry's processed text (start
   * inclusive, end exclusive). Feed these to `rag_get_text` to pull the
   * surrounding context selectively.
   *
   * `null` when the chunk was indexed before worker-v2 wrote offsets
   * (`char_start` / `char_end` in the chunk metadata); a re-ingest fills it.
   * Never `[0, 0]` as a stand-in — the agent is told to treat the range as
   * optional, not to read from offset 0.
   */
  charRange: [number, number] | null
  /**
   * Composite id ("cluster:dataset:entry") of the entry this chunk belongs to,
   * from the chunk's top-level `entry_id` — the cluster always sends it. The
   * handle for `rag_get_text` — chain search → full text with it.
   */
  entryId: EntryId
}

export interface RagQueryRequest extends DatasetIdCached {
  /** The CORPUS project id — scopes the search to its dataset. */
  projectId: string
  /** Free-text query issued by the research agent. */
  query: string
  /** Passages to return (the rag_query handler applies RAG_DEFAULT_K). */
  k: number
  // No filters: the cluster's vector search filters by dataset / entry / score
  // only. Facet filtering is keyword search's (RagKeywordRequest.filters).
  /** Bounds every cluster await (the turn's signal). */
  signal: AbortSignal
}

export interface RagQueryResponse {
  passages: RagPassage[]
  /** Number of passages this page of the search returned (a page size, not a count of matches: 03 DC3). */
  returned: number
  /** Version tag of the embedding model used (FAKE_RAG_MODEL_VERSION in fake mode). */
  modelVersion: string
}

// --- Keyword search (entry-level, faceted) ---------------------------------

export interface RagKeywordRequest extends DatasetIdCached {
  /** The CORPUS project id — scopes the search to its dataset. */
  projectId: string
  /** Free-text query — typo-tolerant. May be empty when filtering only. */
  query: string
  /** Entry hits to return (the handler applies RAG_KEYWORD_DEFAULT_LIMIT). */
  limit: number
  /** Exact-match facet filters on the corpus metadata. */
  filters?: {
    type?: string
    /** Gallica typedoc subcategory ("fascicules", "titres", "plan", …). */
    subtype?: string
    lang?: string
    source?: string
  }
  /** Bounds every cluster await (the turn's signal). */
  signal: AbortSignal
}

export interface RagKeywordHit {
  /** BnF ARK — the citation/document key. */
  ark: string
  /** Composite entry id — the handle for `rag_get_text`. */
  entryId: EntryId
  /** Document title, when known. */
  title: string | null
  /** Raw BnF date string (may be a range), when known. */
  date: string | null
  /** Relevance score (MeiliSearch ranking, not a cosine similarity). */
  score: number
  /** Contextual snippets around the matched terms. */
  snippets: string[]
}

export interface RagKeywordResponse {
  hits: RagKeywordHit[]
  /** Entries the search matched in all (may exceed `hits.length` when limited). */
  total: number
}

// --- Full-text retrieval (selective, paginated) ----------------------------

export interface RagEntryContentRequest extends DatasetIdCached {
  /** The CORPUS project id — the dataset the entry must belong to. */
  projectId: string
  /**
   * The ARK of the search result the entry id came from. The runner reads the
   * entry only if the ARK lookup in the corpus project's dataset returns this
   * id for it: an entry id can name any dataset of the cluster, so a model-supplied id alone could
   * name another project's (another client's) document.
   */
  ark: string
  /** Composite entry id, obtained from a search result. */
  entryId: EntryId
  /** Start offset into the processed text, in code points. */
  charOffset: number
  /**
   * Code points to return; 0 = the rest of the document. Always explicit: the
   * default is applied once, by the rag_get_text tool handler.
   */
  charLimit: number
  /** Bounds every cluster await (the turn's signal). */
  signal: AbortSignal
}

/** Outcomes of a facade read that resolves an ARK to its entry. */
export const RAG_LOOKUP_STATUS = {
  FOUND: "found",
  /** No entry of the corpus project's dataset carries this ARK. */
  ENTRY_NOT_FOUND: "entry_not_found",
  /** The requested entry id is not the ARK's live entry in the dataset. */
  ENTRY_NOT_IN_CORPUS: "entry_not_in_corpus",
  /**
   * The ARK's entries cannot be listed completely right now — the cluster
   * counted matches it did not return or could not address, as while a
   * re-ingest replaces the stale entry with the new one. The live entry cannot
   * be told, so nothing is read; the same request succeeds once the cluster
   * settles. Transient, unlike a protocol error.
   */
  ENTRY_REINDEXING: "entry_reindexing",
} as const

export type RagEntryContentResult =
  | { status: typeof RAG_LOOKUP_STATUS.FOUND; content: RagEntryContent }
  /** The requested id is not the ARK's live entry; `liveEntryId` is (null: the ARK has none). */
  | { status: typeof RAG_LOOKUP_STATUS.ENTRY_NOT_IN_CORPUS; liveEntryId: EntryId | null }
  /** The ARK's entries cannot be told apart right now (see RAG_LOOKUP_STATUS.ENTRY_REINDEXING). */
  | { status: typeof RAG_LOOKUP_STATUS.ENTRY_REINDEXING }

export interface RagEntryContent {
  entryId: EntryId
  text: string
  charOffset: number
  charLimit: number
  totalLength: number
  hasMore: boolean
  nextOffset: number
}

// --- Whole-document folio text --------------------------------------------

export interface DocumentFoliosRequest extends DatasetIdCached {
  /**
   * The CORPUS project id (`ctx.corpusProjectId`, resolved through
   * lib/authz/corpus-source.ts) — the dataset a derived workspace's citations
   * point into is its source's. Never `ctx.projectId`.
   */
  projectId: string
  /** The cited document's ARK, verbatim. */
  ark: string
  /** Bounds every cluster await; the caller composes its own budget into it. */
  signal: AbortSignal
}

export type DocumentFoliosResult =
  | { status: typeof RAG_LOOKUP_STATUS.FOUND; entryId: EntryId; folios: DocumentFolios }
  /** No cluster entry carries this ARK — not ingested, or dropped since. */
  | { status: typeof RAG_LOOKUP_STATUS.ENTRY_NOT_FOUND }
  /** The ARK's entries cannot be told apart right now (see RAG_LOOKUP_STATUS.ENTRY_REINDEXING). */
  | { status: typeof RAG_LOOKUP_STATUS.ENTRY_REINDEXING }

// ---------------------------------------------------------------------------
// Facade
// ---------------------------------------------------------------------------


export const ClusterRagClient = {
  /** Semantic similarity search → ARK + folio + char-range passages. */
  async query(req: RagQueryRequest): Promise<RagQueryResponse> {
    if (clusterMode() === CLUSTER_MODE.REAL) {
      const { RealRagRunner } = await import("./real-rag")
      return RealRagRunner.query(req)
    }
    const { FakeRagRunner } = await import("./fake-rag")
    return FakeRagRunner.query(req)
  },

  /** Keyword search → entry-level hits with snippets and facet filters. */
  async keywordSearch(req: RagKeywordRequest): Promise<RagKeywordResponse> {
    if (clusterMode() === CLUSTER_MODE.REAL) {
      const { RealRagRunner } = await import("./real-rag")
      return RealRagRunner.keywordSearch(req)
    }
    const { FakeRagRunner } = await import("./fake-rag")
    return FakeRagRunner.keywordSearch(req)
  },

  /**
   * Selective full-text retrieval by entry id and character range — only for
   * an entry the ARK lookup in the corpus project's dataset vouches for.
   */
  async getEntryContent(req: RagEntryContentRequest): Promise<RagEntryContentResult> {
    if (clusterMode() === CLUSTER_MODE.REAL) {
      const { RealRagRunner } = await import("./real-rag")
      return RealRagRunner.getEntryContent(req)
    }
    const { FakeRagRunner } = await import("./fake-rag")
    return FakeRagRunner.getEntryContent(req)
  },

  /**
   * The whole processed text of a cited document, split per folio — what the
   * quote check compares a note's quotations against. One ARK → entry lookup
   * plus one full-content fetch. Failures propagate as the cluster client's
   * typed `DataclusterMcp*Error`s — a malformed lookup or text that is not in
   * the worker's folio format is a `DataclusterMcpProtocolError` — or as the
   * request signal's abort; the caller decides. (A failure to resolve the
   * project's dataset id through the database propagates as that error.)
   */
  async getDocumentFolios(req: DocumentFoliosRequest): Promise<DocumentFoliosResult> {
    if (clusterMode() === CLUSTER_MODE.REAL) {
      const { RealRagRunner } = await import("./real-rag")
      return RealRagRunner.getDocumentFolios(req)
    }
    const { FakeRagRunner } = await import("./fake-rag")
    return FakeRagRunner.getDocumentFolios(req)
  },
}
