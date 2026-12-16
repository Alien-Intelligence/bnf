import "server-only"
// lib/cluster/fake-rag.ts
// In-process RAG implementation for CLUSTER_MODE=fake.
//
// Scoring is purely lexical — no embedding model needed (weights named below):
//   - each topic keyword that appears in the query adds TOPIC_MATCH_WEIGHT;
//   - each query word of MIN_MATCH_WORD_LENGTH or more found in the snippet
//     adds WORD_MATCH_WEIGHT;
//   - the score is clamped to MAX_SCORE.
//
// Passages with a raw score of 0 are excluded from results (nothing matched).
// Remaining passages are sorted descending by score, then sliced to k.
//
// Parity with the real data-cluster MCP — what the fake writes and returns
// goes through the same code as the real path:
//   - each ARK's fixtures (one whole page each) are written ONCE into a body in
//     the worker's exact format by `assembleEntryText` (folio-text.ts), which
//     also yields each page's code-point `char_start` / `char_end`;
//   - passages are shaped by `chunkToPassage` from chunks built like the
//     cluster's (trimmed page text, ark / folio / offsets metadata, the
//     composite entry_id / dataset_id at the top level);
//   - entry slices are cut like mcp-datacluster's get_entry_content (by code
//     point, per mode) and mapped by `toEntryContent`;
//   - the ARK lookup goes through `arkLookup` / `pickLiveEntryId`, and the
//     folio map through `foliosForEntry` from the entry's chunks, exactly as
//     the real runner; rag_get_text reads only the ARK's live entry;
//   - a failing entry read is a DataclusterMcpToolError, as on the wire.
// Since fixtures have no entry ids, a stable synthetic composite id
// ("<FAKE_DATASET_ID>:<n>", n 1-based in first-seen ARK order) is derived from
// each unique ARK and shared across all operations.

import { FAKE_RAG_MODEL_VERSION } from "@/lib/constants"
import { datasetIdSchema, entryIdSchema } from "./composite-ids"
import type { EntryId } from "./composite-ids"
import type { ArkEntry } from "./rag-wire"
import { DataclusterMcpToolError } from "./datacluster-mcp-client"
import type { DataclusterChunk, DataclusterEntryContent } from "./datacluster-mcp-client"
import { assembleEntryText, codePointLength, escapeFolioHeadings, sliceCodePoints } from "./folio-text"
import { chunkToPassage, folioChunksOf, foliosForEntry, arkLookup, pickLiveEntryId, toEntryContent } from "./rag-wire"
import { RAG_LOOKUP_STATUS } from "./rag"
import type {
  DocumentFoliosRequest,
  DocumentFoliosResult,
  RagEntryContentRequest,
  RagEntryContentResult,
  RagKeywordHit,
  RagKeywordRequest,
  RagKeywordResponse,
  RagPassage,
  RagQueryRequest,
  RagQueryResponse,
} from "./rag"
import { RAG_FIXTURES } from "./rag-fixtures"
import type { RagFixture } from "./rag-fixtures"

// --- Stable synthetic entry ids (ARK ↔ id), in first-seen fixture order. -----
const ARK_ORDER: string[] = [...new Set(RAG_FIXTURES.map((f) => f.ark))]

/** The fake cluster's one dataset, in the MCP's "cluster:dataset" form. */
const FAKE_DATASET_ID = datasetIdSchema.parse("1:1")

const syntheticEntryId = (n: number): EntryId => entryIdSchema.parse(`${FAKE_DATASET_ID}:${n}`)
const ARK_TO_ENTRY_ID = new Map(ARK_ORDER.map((ark, i) => [ark, syntheticEntryId(i + 1)]))
const ENTRY_ID_TO_ARK = new Map(ARK_ORDER.map((ark, i) => [syntheticEntryId(i + 1), ark]))

/** The synthetic entry id of a fixture ARK. Every caller holds a fixture's ARK. */
function entryIdForArk(ark: string): EntryId {
  const id = ARK_TO_ENTRY_ID.get(ark)
  if (id === undefined) throw new Error(`fake cluster: ${ark} is not a fixture ARK`)
  return id
}

// --- Fake document bodies, worker-v2 format --------------------------------

/** Fixtures for one ARK, in folio order (the worker writes pages by `ordre`). */
function fixturesForArk(ark: string): RagFixture[] {
  return RAG_FIXTURES.filter((f) => f.ark === ark).sort((a, b) => a.folio - b.folio)
}

type EntryBody = { text: string; ranges: Map<RagFixture, [number, number]> }

function assembleEntryBody(ark: string): EntryBody {
  const pages = fixturesForArk(ark)
  const { text, ranges } = assembleEntryText(pages.map((f) => ({ folio: f.folio, text: f.snippet })))
  return { text, ranges: new Map(pages.map((f, i) => [f, ranges[i]])) }
}

const ENTRY_BODIES = new Map(ARK_ORDER.map((ark) => [ark, assembleEntryBody(ark)]))

function bodyOf(ark: string): EntryBody {
  const body = ENTRY_BODIES.get(ark)
  if (body === undefined) throw new Error(`fake cluster: no body for ${ark}`)
  return body
}

/** The chunk the worker would have indexed for this fixture's page. */
function chunkOf(f: RagFixture, score: number): DataclusterChunk {
  const range = bodyOf(f.ark).ranges.get(f)
  if (range === undefined) throw new Error(`fake cluster: no range for ${f.ark} f${f.folio}`)
  const entryId = entryIdForArk(f.ark)
  return {
    entry_id: entryId,
    dataset_id: FAKE_DATASET_ID,
    score,
    // Exactly the stored page text, as the worker writes chunk_text.
    chunk_text: escapeFolioHeadings(f.snippet.trim()),
    metadata: { ark: f.ark, folio: f.folio, char_start: range[0], char_end: range[1] },
  }
}

/**
 * What mcp-datacluster's get_entry_content returns for this text and request,
 * mode by mode (MCPs/mcp-datacluster/src/tools/get_entry_content.py), with
 * Python's code-point slicing.
 */
function entryContentPayload(
  text: string,
  entryId: EntryId,
  charOffset: number,
  charLimit: number,
): DataclusterEntryContent {
  const total = codePointLength(text)
  if (charLimit > 0) {
    const slice = sliceCodePoints(text, charOffset, charOffset + charLimit)
    const end = charOffset + codePointLength(slice)
    return {
      entry_id: entryId,
      text: slice,
      char_offset: charOffset,
      char_limit: charLimit,
      total_length: total,
      has_more: end < total,
      next_offset: end < total ? end : null,
    }
  }
  if (charOffset > 0) {
    return { text: sliceCodePoints(text, charOffset), char_offset: charOffset, total_length: total, has_more: false }
  }
  return { text }
}

// --- Facet filters (keyword search) -------------------------------------------

/**
 * Exact-match facet filters, as the real keyword search applies them through
 * `metadata_filters` (real-rag.ts toMetadataFilters): every given facet must
 * equal the fixture's.
 */
function matchesFacets(f: RagFixture, filters: RagKeywordRequest["filters"]): boolean {
  if (filters === undefined) return true
  return (
    (filters.type === undefined || filters.type === f.docType) &&
    (filters.subtype === undefined || filters.subtype === f.subtype) &&
    (filters.lang === undefined || filters.lang === f.lang) &&
    (filters.source === undefined || filters.source === f.source)
  )
}

// --- Lexical scoring ---------------------------------------------------------

/** Added per fixture topic that appears in the query. */
const TOPIC_MATCH_WEIGHT = 0.3
/** Added per query word found in the snippet. */
const WORD_MATCH_WEIGHT = 0.1
/** Query words this short ("le", "des", "the") are ignored by the word match. */
const MIN_MATCH_WORD_LENGTH = 4
/** Scores are similarities: never above this. */
const MAX_SCORE = 1
/** Snippets a keyword hit carries, at most (one per matching page). */
const MAX_SNIPPETS_PER_HIT = 3

function scoreAgainstQuery(
  query: string,
  topics: string[],
  snippet: string,
): number {
  const q = query.toLowerCase()
  let score = 0

  for (const t of topics) {
    if (q.includes(t.toLowerCase())) score += TOPIC_MATCH_WEIGHT
  }

  const snippetLower = snippet.toLowerCase()
  const qWords = q.split(/\s+/).filter((w) => w.length >= MIN_MATCH_WORD_LENGTH)
  for (const w of qWords) {
    if (snippetLower.includes(w)) score += WORD_MATCH_WEIGHT
  }

  return Math.min(MAX_SCORE, score)
}

export const FakeRagRunner = {
  async query(req: RagQueryRequest): Promise<RagQueryResponse> {
    req.signal.throwIfAborted()
    const k = req.k

    const scored = RAG_FIXTURES
      .map((p) => ({
        p,
        s: scoreAgainstQuery(req.query, p.topics, p.snippet),
      }))
      .filter((x) => x.s > 0)
      .sort((a, b) => b.s - a.s)

    const passages = scored
      .slice(0, k)
      .map((x) => chunkToPassage(chunkOf(x.p, x.s)))
      .filter((p): p is RagPassage => p !== null)

    return {
      passages,
      returned: passages.length,
      modelVersion: FAKE_RAG_MODEL_VERSION,
    }
  },

  async keywordSearch(req: RagKeywordRequest): Promise<RagKeywordResponse> {
    req.signal.throwIfAborted()
    const limit = req.limit

    // Score per fixture, then collapse to the best-scoring chunk per ARK so the
    // result is entry-level (mirrors the real keyword search granularity).
    const bestByArk = new Map<string, { score: number; snippets: string[] }>()
    for (const f of RAG_FIXTURES) {
      if (!matchesFacets(f, req.filters)) continue
      const s = scoreAgainstQuery(req.query, f.topics, f.snippet)
      if (s <= 0) continue
      const cur = bestByArk.get(f.ark)
      if (!cur) {
        bestByArk.set(f.ark, { score: s, snippets: [f.snippet] })
      } else {
        cur.score = Math.max(cur.score, s)
        if (cur.snippets.length < MAX_SNIPPETS_PER_HIT) cur.snippets.push(f.snippet)
      }
    }

    const hits: RagKeywordHit[] = [...bestByArk.entries()]
      .sort((a, b) => b[1].score - a[1].score)
      .slice(0, limit)
      .map(([ark, v]) => {
        const first = fixturesForArk(ark)[0]
        if (first === undefined) throw new Error(`fake cluster: no fixture for ${ark}`)
        return {
          ark,
          entryId: entryIdForArk(ark),
          title: first.title,
          date: String(first.year),
          score: v.score,
          snippets: v.snippets,
        }
      })

    return { hits, total: bestByArk.size }
  },

  async getEntryContent(req: RagEntryContentRequest): Promise<RagEntryContentResult> {
    req.signal.throwIfAborted()
    const liveEntryId = pickLiveEntryId(arkEntriesFor(req.ark))
    if (liveEntryId !== req.entryId) {
      return { status: RAG_LOOKUP_STATUS.ENTRY_NOT_IN_CORPUS, liveEntryId }
    }
    const ark = ENTRY_ID_TO_ARK.get(req.entryId)
    if (ark === undefined) {
      // What the wire returns when get_entry_content fails on an id: the
      // MCP's RuntimeError, surfaced as a tool-level error.
      throw new DataclusterMcpToolError(`fake cluster: no entry ${req.entryId}`)
    }
    const payload = entryContentPayload(bodyOf(ark).text, req.entryId, req.charOffset, req.charLimit)
    return { status: RAG_LOOKUP_STATUS.FOUND, content: toEntryContent(payload, req) }
  },

  async getDocumentFolios(req: DocumentFoliosRequest): Promise<DocumentFoliosResult> {
    req.signal.throwIfAborted()
    const entryId = pickLiveEntryId(arkEntriesFor(req.ark))
    if (entryId === null) return { status: RAG_LOOKUP_STATUS.ENTRY_NOT_FOUND }
    const chunks = folioChunksOf(fixturesForArk(req.ark).map((f) => chunkOf(f, 1)))
    return {
      status: RAG_LOOKUP_STATUS.FOUND,
      entryId,
      folios: foliosForEntry(entryId, req.ark, bodyOf(req.ark).text, chunks),
    }
  },
}

/** When the fake cluster created every entry: one fixed instant, so the lookup has a valid `created_at`. */
const FAKE_CREATED_AT = "2026-01-01T00:00:00.000000+00:00"

/** The ARK lookup, as the real runner does it: the dataset's entries for `ark`. The fake is never mid-re-ingest. */
function arkEntriesFor(ark: string): ArkEntry[] {
  const hits = ARK_TO_ENTRY_ID.has(ark)
    ? [{ entry_id: entryIdForArk(ark), dataset_id: FAKE_DATASET_ID, metadata: { ark, created_at: FAKE_CREATED_AT } }]
    : []
  const lookup = arkLookup(hits, { total: hits.length, unaddressable: 0 }, ark, FAKE_DATASET_ID)
  if (lookup.status !== RAG_LOOKUP_STATUS.FOUND) throw new Error(`fake cluster: ${lookup.reason}`)
  return lookup.entries
}
