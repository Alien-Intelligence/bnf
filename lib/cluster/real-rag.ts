import "server-only"
// lib/cluster/real-rag.ts
// Real RAG implementation for CLUSTER_MODE=real.
//
// Queries the data-cluster MCP (datacluster_vector_search_chunks) over the
// project's dataset and maps chunk hits to the app's RagPassage shape (ARK +
// folio + snippet + score), so the research agent can cite by ARK + folio.
//
// Dataset resolution: each project owns one cluster dataset, slug `bnf-<id>`.
// The composite dataset id ("cluster:dataset") is remembered through the request's
// ClusterDatasetIdCache (the app backs it with `Project.clusterDatasetId`); the first query
// resolves it by listing datasets and matching the slug, then writes it back.
//
// Consumed only via ClusterRagClient (lib/cluster/rag.ts) — never directly.

import {
  DATACLUSTER_DATASET_SLUG_PREFIX,
  DATACLUSTER_LIST_PAGE_SIZE,
} from "@/lib/constants"
import { raceAbort } from "@/lib/mcp/abort"
import { datasetIdSchema } from "./composite-ids"
import { DATACLUSTER_MCP_TOOL } from "@/lib/mcp/tools"
import type { DatasetId, EntryId } from "./composite-ids"
import type { ArkLookup } from "./rag-wire"
import { countFolioHeadings, pageChunkChecker, type FolioChunk } from "./folio-text"
import {
  DataclusterMcpClient,
  DataclusterMcpError,
  DataclusterMcpNotFoundError,
  DataclusterMcpProtocolError,
  DataclusterMcpToolError,
} from "./datacluster-mcp-client"
import type { DataclusterChunk, DataclusterKeywordHit } from "./datacluster-mcp-client"
import { arkLookup, assertInDataset, chunkToPassage, folioChunksOf, foliosForEntry, pickLiveEntryId, toEntryContent } from "./rag-wire"
import { RAG_LOOKUP_STATUS } from "./rag"
import type {
  ClusterDatasetIdCache,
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

/** Hard cap on dataset-list pages walked while resolving a slug (anti-runaway). */
const MAX_DATASET_PAGES = 50

const MODEL_VERSION = "datacluster-mcp"

/**
 * Keyword hits requested per page when resolving an ARK to its entries. One
 * entry is the steady state; more than a page only after many lagging
 * re-ingests, which the lookup pages through.
 */
const ARK_LOOKUP_PAGE_SIZE = 20

/** Chunks per page when listing an entry's chunks (the MCP's maximum). */
const CHUNK_LIST_PAGE_SIZE = 100
/** Pages of chunks one entry may need: one chunk per page, 10 000 pages. */
const CHUNK_LIST_MAX_PAGES = 100
/** Chunk pages fetched in parallel (each is a vector search, ~1–3 s on the dev cluster). */
const CHUNK_LIST_CONCURRENCY = 4

/**
 * Resolve the project's composite cluster dataset id, persisting it on first use.
 *
 * Reads the cached id first and checks it still names dataset
 * `bnf-<projectId>`; on a miss (or a stale id), pages through the cluster's
 * dataset list matching that slug, writes the id back to the cache, and
 * returns it.
 *
 * Throws DataclusterMcpNotFoundError when the walk completed and no dataset
 * has the slug — an inconsistency, since the rag tools only call us after an
 * ingestion has been committed — and a plain DataclusterMcpError when it gave
 * up after MAX_DATASET_PAGES without reaching the end (the dataset may exist).
 * The cache awaits are raced against the caller's signal.
 */
async function resolveDatasetId(
  projectId: string,
  client: DataclusterMcpClient,
  cache: ClusterDatasetIdCache,
  signal: AbortSignal,
): Promise<DatasetId> {
  const cachedValue = await raceAbort(cache.read(projectId), signal)
  const slug = `${DATACLUSTER_DATASET_SLUG_PREFIX}${projectId}`

  // A cached id is checked before use: when the dataset was recreated (the
  // worker re-registers after `register_receipt_stale`), the old id names a
  // dead or foreign dataset, and every read would look like an empty corpus.
  // The column is plain text. A value that is not a composite id (a leftover
  // of the integer contract, should the migration have missed one) is never
  // sent to the MCP: it is a stale cache like any other and falls through to
  // the slug resolution below, which overwrites it.
  if (cachedValue !== null) {
    const cachedId = datasetIdSchema.safeParse(cachedValue)
    if (!cachedId.success) {
      console.warn(
        `[rag] project ${projectId}: cached cluster dataset ${JSON.stringify(cachedValue)} ` +
          `is not a composite id; re-resolving "${slug}"`,
      )
    } else if (await cachedDatasetStillLive(client, cachedId.data, slug)) {
      return cachedId.data
    } else {
      console.warn(
        `[rag] project ${projectId}: cached cluster dataset ${cachedId.data} is no longer "${slug}"; re-resolving`,
      )
    }
  }

  for (let page = 0; page < MAX_DATASET_PAGES; page++) {
    const offset = page * DATACLUSTER_LIST_PAGE_SIZE
    const datasets = await client.listDatasets(DATACLUSTER_LIST_PAGE_SIZE, offset)
    const match = datasets.find((d) => d.slug === slug)
    if (match) {
      await raceAbort(cache.write(projectId, match.dataset_id), signal)
      return match.dataset_id
    }
    // Short page → the walk reached the end: the dataset does not exist.
    if (datasets.length < DATACLUSTER_LIST_PAGE_SIZE) {
      throw new DataclusterMcpNotFoundError(
        `No data-cluster dataset found for project ${projectId} (slug "${slug}"). ` +
          `The corpus may not have finished ingesting into the cluster.`,
      )
    }
  }

  throw new DataclusterMcpError(
    `Gave up resolving the data-cluster dataset of project ${projectId} (slug "${slug}") after ` +
      `${MAX_DATASET_PAGES} pages of ${DATACLUSTER_LIST_PAGE_SIZE} datasets without reaching the end of the list`,
  )
}

/**
 * Is the cached dataset id still this project's dataset? A tool error from
 * `datacluster_get_dataset` (the dataset is gone) or another slug means no.
 * Any other failure (transport, auth, protocol) propagates.
 */
async function cachedDatasetStillLive(client: DataclusterMcpClient, datasetId: DatasetId, slug: string): Promise<boolean> {
  try {
    return (await client.getDataset(datasetId)).slug === slug
  } catch (err) {
    if (err instanceof DataclusterMcpToolError) return false
    throw err
  }
}

/**
 * Translate the app's facet filters to keyword_search `metadata_filters`
 * (exact match on the dataset schema fields docType / lang / source).
 */
function toMetadataFilters(
  filters: RagKeywordRequest["filters"],
): Record<string, string> | undefined {
  if (!filters) return undefined
  const out: Record<string, string> = {}
  if (filters.type !== undefined) out.docType = filters.type
  if (filters.subtype !== undefined) out.subtype = filters.subtype
  if (filters.lang !== undefined) out.lang = filters.lang
  if (filters.source !== undefined) out.source = filters.source
  return Object.keys(out).length > 0 ? out : undefined
}

/** Map a keyword hit to the app shape; drop hits with no ARK (uncitable). */
function keywordHitToRag(hit: DataclusterKeywordHit): RagKeywordHit | null {
  const ark = hit.metadata?.ark
  if (typeof ark !== "string" || ark.length === 0) return null
  return {
    ark,
    entryId: hit.entry_id,
    title: typeof hit.metadata?.title === "string" ? hit.metadata.title : null,
    date: typeof hit.metadata?.date === "string" ? hit.metadata.date : null,
    score: hit.score,
    snippets: (hit.snippets ?? []).map((s) => s.text),
  }
}

export const RealRagRunner = {
  async query(req: RagQueryRequest): Promise<RagQueryResponse> {
    const client = new DataclusterMcpClient({ signal: req.signal })
    const datasetId = await resolveDatasetId(req.projectId, client, req.datasetIdCache, req.signal)

    // The cluster's vector search filters by dataset_ids / entry_ids /
    // score_threshold only, so the request carries no facet filters (the
    // rag_query tool reports any it was given as ignored).
    const data = await client.vectorSearchChunks({
      query: req.query,
      limit: req.k,
      datasetIds: [datasetId],
    })

    // Scoped to this project's dataset above; checked, not trusted.
    assertInDataset(data.results, datasetId, DATACLUSTER_MCP_TOOL.VECTOR_SEARCH_CHUNKS)

    const passages = data.results
      .map(chunkToPassage)
      .filter((p): p is RagPassage => p !== null)

    return {
      passages,
      returned: data.returned,
      modelVersion: MODEL_VERSION,
    }
  },

  async keywordSearch(req: RagKeywordRequest): Promise<RagKeywordResponse> {
    const client = new DataclusterMcpClient({ signal: req.signal })
    const datasetId = await resolveDatasetId(req.projectId, client, req.datasetIdCache, req.signal)

    const data = await client.keywordSearch({
      query: req.query,
      limit: req.limit,
      datasetIds: [datasetId],
      metadataFilters: toMetadataFilters(req.filters),
    })

    assertInDataset(data.results, datasetId, DATACLUSTER_MCP_TOOL.KEYWORD_SEARCH)

    const hits = data.results
      .map(keywordHitToRag)
      .filter((h): h is RagKeywordHit => h !== null)

    // `total` is the cluster's count of matching entries, which mcp-datacluster
    // always reports (keyword_search.py). Without it the response is not one
    // the contract allows; `hits.length` would understate any paged search.
    const total = data.pagination?.total
    if (total === undefined) {
      throw new DataclusterMcpProtocolError(`${DATACLUSTER_MCP_TOOL.KEYWORD_SEARCH} returned no pagination.total`)
    }
    return { hits, total }
  },

  async getEntryContent(req: RagEntryContentRequest): Promise<RagEntryContentResult> {
    // get_entry_content is keyed by entry_id only, and an entry id can name any
    // dataset of the cluster: the id is read only if it is the live entry the ARK lookup
    // in THIS corpus project's dataset returns for the stated ARK. Offset and limit are
    // explicit on the request: the tool handler owns the defaults.
    const client = new DataclusterMcpClient({ signal: req.signal })
    const datasetId = await resolveDatasetId(req.projectId, client, req.datasetIdCache, req.signal)
    // Only the LIVE entry: a lagging tombstone's id would serve stale text
    // that the quote check (which reads the live entry) would then contradict.
    const lookup = await lookupArkEntries(client, datasetId, req.ark)
    if (lookup.status === RAG_LOOKUP_STATUS.ENTRY_REINDEXING) {
      console.warn(`[rag] ${lookup.reason}`)
      return { status: RAG_LOOKUP_STATUS.ENTRY_REINDEXING }
    }
    const liveEntryId = pickLiveEntryId(lookup.entries)
    if (liveEntryId !== req.entryId) {
      return { status: RAG_LOOKUP_STATUS.ENTRY_NOT_IN_CORPUS, liveEntryId }
    }
    const data = await client.getEntryContent({
      entryId: req.entryId,
      charOffset: req.charOffset,
      charLimit: req.charLimit,
    })
    return { status: RAG_LOOKUP_STATUS.FOUND, content: toEntryContent(data, req) }
  },

  /**
   * ARK → entry → whole processed text → per-folio map, scoped to the corpus
   * project's dataset (see lookupArkEntries).
   */
  async getDocumentFolios(req: DocumentFoliosRequest): Promise<DocumentFoliosResult> {
    const client = new DataclusterMcpClient({ signal: req.signal })
    const datasetId = await resolveDatasetId(req.projectId, client, req.datasetIdCache, req.signal)
    const lookup = await lookupArkEntries(client, datasetId, req.ark)
    if (lookup.status === RAG_LOOKUP_STATUS.ENTRY_REINDEXING) {
      console.warn(`[rag] ${lookup.reason}`)
      return { status: RAG_LOOKUP_STATUS.ENTRY_REINDEXING }
    }
    const entryId = pickLiveEntryId(lookup.entries)
    if (entryId === null) return { status: RAG_LOOKUP_STATUS.ENTRY_NOT_FOUND }

    const content = await client.getEntryContent({ entryId, charOffset: 0, charLimit: 0 })
    const chunks = await listEntryChunks(client, datasetId, entryId, req.ark, content.text)
    return {
      status: RAG_LOOKUP_STATUS.FOUND,
      entryId,
      folios: foliosForEntry(entryId, req.ark, content.text, chunks),
    }
  },
}

/**
 * Every chunk of one entry — the worker writes one per page, with its folio
 * and code-point range — through vector search restricted to the entry (the
 * MCP has no chunk listing; the query only orders the results, and no score
 * threshold drops any).
 *
 * Returns [] as soon as the first page shows chunks that are not worker-v2
 * pages (no offsets, or ranges that do not sit under their own heading — the
 * pre-worker-v2 windows): the caller then falls back to the headings without
 * paying for the rest. Otherwise the remaining pages, sized from the text's
 * heading count, are fetched CHUNK_LIST_CONCURRENCY at a time, then any
 * further full page in sequence. A cluster that keeps returning full pages
 * past CHUNK_LIST_MAX_PAGES is a protocol error, not a loop.
 */
async function listEntryChunks(
  client: DataclusterMcpClient,
  datasetId: DatasetId,
  entryId: EntryId,
  ark: string,
  text: string,
): Promise<FolioChunk[]> {
  const page = (offset: number) =>
    client.vectorSearchChunks({
      query: ark,
      datasetIds: [datasetId],
      entryIds: [entryId],
      limit: CHUNK_LIST_PAGE_SIZE,
      offset,
    })
  const fitsText = pageChunkChecker(text)
  const asPages = (results: readonly DataclusterChunk[]) => {
    const chunks = folioChunksOf(results)
    return chunks.length === results.length && chunks.every(fitsText) ? chunks : null
  }

  const first = await page(0)
  assertInDataset(first.results, datasetId, DATACLUSTER_MCP_TOOL.VECTOR_SEARCH_CHUNKS)
  const firstChunks = asPages(first.results)
  if (firstChunks === null) return []
  if (first.results.length < CHUNK_LIST_PAGE_SIZE) return firstChunks

  const expectedPages = Math.min(
    CHUNK_LIST_MAX_PAGES,
    Math.max(1, Math.ceil(countFolioHeadings(text) / CHUNK_LIST_PAGE_SIZE)),
  )
  const offsets = Array.from({ length: expectedPages - 1 }, (_, i) => (i + 1) * CHUNK_LIST_PAGE_SIZE)
  const pages: Array<readonly DataclusterChunk[]> = [first.results]
  for (let i = 0; i < offsets.length; i += CHUNK_LIST_CONCURRENCY) {
    const batch = await Promise.all(offsets.slice(i, i + CHUNK_LIST_CONCURRENCY).map((o) => page(o)))
    for (const b of batch) assertInDataset(b.results, datasetId, DATACLUSTER_MCP_TOOL.VECTOR_SEARCH_CHUNKS)
    pages.push(...batch.map((b) => b.results))
  }
  // More chunks than headings would be odd, but the cluster is the authority:
  // keep reading while pages come back full.
  let offset = expectedPages * CHUNK_LIST_PAGE_SIZE
  while (pages[pages.length - 1].length === CHUNK_LIST_PAGE_SIZE) {
    if (pages.length >= CHUNK_LIST_MAX_PAGES) {
      throw new DataclusterMcpProtocolError(
        `entry ${entryId} (${ark}) returned more than ${CHUNK_LIST_MAX_PAGES} full pages of chunks`,
      )
    }
    const next = await page(offset)
    assertInDataset(next.results, datasetId, DATACLUSTER_MCP_TOOL.VECTOR_SEARCH_CHUNKS)
    pages.push(next.results)
    offset += CHUNK_LIST_PAGE_SIZE
  }
  const all = asPages(pages.flat())
  return all ?? []
}

/**
 * The entries of `ark` in the dataset, as the cluster lists them. The ARK is a
 * string field of the entry metadata schema, which data-cluster registers as
 * Meili-filterable, so an empty keyword query with `metadata_filters: {ark}` is
 * the lookup. It pages until it holds every match the cluster counted: an ARK
 * may have several entries (re-ingests whose tombstones lag), and the live one
 * can only be told from the complete set. A set that cannot be completed is
 * ENTRY_REINDEXING, not an error (rag-wire.ts arkLookup).
 */
async function lookupArkEntries(
  client: DataclusterMcpClient,
  datasetId: DatasetId,
  ark: string,
): Promise<ArkLookup> {
  const hits: DataclusterKeywordHit[] = []
  let total: number | undefined
  let unaddressable: number | undefined
  do {
    const page = await client.keywordSearch({
      query: "",
      datasetIds: [datasetId],
      metadataFilters: { ark },
      limit: ARK_LOOKUP_PAGE_SIZE,
      offset: hits.length,
    })
    total = page.pagination?.total
    const pageUnaddressable = page.pagination?.unaddressable
    if (pageUnaddressable !== undefined) {
      unaddressable = unaddressable === undefined ? pageUnaddressable : Math.max(unaddressable, pageUnaddressable)
    }
    if (page.results.length === 0) break
    hits.push(...page.results)
  } while (total !== undefined && hits.length < total)
  return arkLookup(hits, { total, unaddressable }, ark, datasetId)
}
