import "server-only"
// lib/cluster/datacluster-mcp-client.ts
// Direct HTTP client for the data-cluster MCP (mcp-datacluster, mcp-base).
//
// Streamable-HTTP / JSON-RPC 2.0, identical transport shape to the BnF MCP:
//   - stateful server → `initialize` returns an `Mcp-Session-Id` header that
//     every subsequent request must echo (a bare call → `400 Missing session ID`);
//   - tool results arrive as a JSON string inside `result.content[0].text`;
//   - the response may be `application/json` or `text/event-stream` (SSE).
//
// It powers REAL RAG for the research agent (CLUSTER_MODE=real). The tools the
// app needs are exposed here:
//   - listDatasets()          → resolve a project's dataset (slug `bnf-<id>`);
//   - vectorSearchChunks(...)  → semantic search returning ARK+folio chunks;
//   - keywordSearch(...)       → entry-level hits with metadata filters;
//   - getEntryContent(...)     → an entry's processed text, paginated or whole.
//
// Auth: opaque service Bearer token (CLUSTER_BEARER_TOKEN). The mcp-base layer
// relays it upstream as the OAuth access token.
//
// It reuses the *generic* MCP transport helpers (withTimeout, withRetry) but
// keeps its own error taxonomy so the BnF and data-cluster boundaries stay
// crisp. See ai_docs/plans/datacluster-mcp-rag.md.

import {
  DATACLUSTER_MCP_RETRY_ATTEMPTS,
  DATACLUSTER_MCP_RETRY_BASE_MS,
  DATACLUSTER_MCP_RETRY_CAP_MS,
  DATACLUSTER_MCP_TIMEOUT_MS,
  DATACLUSTER_RESPONSE_FORMAT,
  HTTP_CONTENT_TYPE_HEADER,
  JSON_RPC_VERSION,
  MCP_ACCEPT_HEADER,
  MCP_CLIENT_NAME,
  MCP_CLIENT_VERSION,
  MCP_DIAGNOSTIC_EXCERPT_CHARS,
  MCP_HTTP_METHOD,
  MCP_PROTOCOL_VERSION,
  MCP_RPC_METHOD,
  MCP_SESSION_HEADER,
  MEDIA_TYPE_JSON,
  MEDIA_TYPE_EVENT_STREAM,
  SSE_DATA_PREFIX,
} from "@/lib/constants"
import { z } from "zod"
import { requireClusterEnv } from "@/lib/env"
import { datasetIdSchema, entryIdSchema } from "./composite-ids"
import { DATACLUSTER_MCP_TOOL } from "@/lib/mcp/tools"
import type { DataclusterMcpTool } from "@/lib/mcp/tools"
import type { DatasetId, EntryId } from "./composite-ids"
import { withTimeout } from "@/lib/mcp/abort"
import { withRetry } from "@/lib/mcp/retry"
import { readMcpToolResult, type McpToolOutcome } from "@/lib/mcp/tool-result"

/** A tool outcome that was read: the `malformed` ones are thrown as protocol errors where they are read. */
type ReadableToolOutcome = Exclude<McpToolOutcome, { kind: "malformed" }>

// ---------------------------------------------------------------------------
// Error taxonomy (own — not the BnF MCP's)
// ---------------------------------------------------------------------------

/** Base class for all data-cluster MCP failures. */
export class DataclusterMcpError extends Error {
  constructor(
    message: string,
    public override cause?: unknown,
  ) {
    super(message)
    this.name = "DataclusterMcpError"
  }
}

/** HTTP 401 / 403 — bearer token missing, expired, or rejected. Terminal. */
export class DataclusterMcpAuthError extends DataclusterMcpError {
  constructor(m = "data-cluster MCP auth failed") {
    super(m)
    this.name = "DataclusterMcpAuthError"
  }
}

/** HTTP 404 / unknown id — terminal: retrying cannot help. */
export class DataclusterMcpNotFoundError extends DataclusterMcpError {
  constructor(m = "data-cluster MCP resource not found") {
    super(m)
    this.name = "DataclusterMcpNotFoundError"
  }
}

/**
 * The tool ran but returned a tool-level error (`result.isError`), e.g. an
 * invalid filter. Terminal: the input is deterministic, so retrying is futile —
 * and unlike a transport blip, the message is the cluster's own and must reach
 * the caller verbatim (not be masked as a JSON parse error).
 */
export class DataclusterMcpToolError extends DataclusterMcpError {
  constructor(m: string) {
    super(m)
    this.name = "DataclusterMcpToolError"
  }
}

/**
 * The cluster answered, but not with what its contract promises: a payload
 * missing a field its mode requires, an ARK lookup returning another ARK,
 * entry text that is not in the worker's folio format. Terminal: the same
 * request returns the same bytes, so retrying is futile.
 */
export class DataclusterMcpProtocolError extends DataclusterMcpError {
  constructor(m: string, cause?: unknown) {
    super(m, cause)
    this.name = "DataclusterMcpProtocolError"
  }
}

/**
 * The request itself is wrong — HTTP 400 that is not a stale session, or a
 * JSON-RPC "method not found" / "invalid params". Terminal: resending the same
 * request gets the same answer.
 */
export class DataclusterMcpRequestError extends DataclusterMcpError {
  constructor(m: string) {
    super(m)
    this.name = "DataclusterMcpRequestError"
  }
}

/** JSON-RPC error codes that describe the request, not a transient fault. */
const JSON_RPC_PARSE_ERROR = -32700
const JSON_RPC_INVALID_REQUEST = -32600
const JSON_RPC_METHOD_NOT_FOUND = -32601
const JSON_RPC_INVALID_PARAMS = -32602
const JSON_RPC_TERMINAL_CODES: ReadonlySet<number> = new Set([
  JSON_RPC_PARSE_ERROR,
  JSON_RPC_INVALID_REQUEST,
  JSON_RPC_METHOD_NOT_FOUND,
  JSON_RPC_INVALID_PARAMS,
])

/**
 * An HTTP 400 body that says the MCP session is missing, invalid or expired —
 * the MCP SDK's own wording, not any body that happens to say "session".
 */
const STALE_SESSION_BODY = /\b(?:no valid session id|missing session id|invalid session id|session (?:id )?(?:not found|expired|terminated))\b/i

/** Auth, not-found, tool-level, request and protocol errors are terminal;
 *  everything else (429/5xx/transport/stale session) retries. */
function isTerminal(err: unknown): boolean {
  return (
    err instanceof DataclusterMcpAuthError ||
    err instanceof DataclusterMcpNotFoundError ||
    err instanceof DataclusterMcpToolError ||
    err instanceof DataclusterMcpRequestError ||
    err instanceof DataclusterMcpProtocolError
  )
}

// ---------------------------------------------------------------------------
// Wire shapes
// ---------------------------------------------------------------------------

/**
 * One dataset as returned by `datacluster_list_datasets` / `get_dataset`. Its
 * handle is the composite `dataset_id`; the MCP no longer carries an integer
 * `id` (see composite-ids.ts).
 */
const dataclusterDatasetSchema = z
  .object({ dataset_id: datasetIdSchema, name: z.string(), slug: z.string(), entry_count: z.number().int() })
  .loose()
export type DataclusterDataset = z.infer<typeof dataclusterDatasetSchema>

const listDatasetsDataSchema = z.object({ datasets: z.array(dataclusterDatasetSchema) }).loose()

/**
 * One chunk hit from `datacluster_vector_search_chunks`. The entry and dataset
 * the chunk belongs to are TOP-LEVEL composite ids (the chunk metadata no
 * longer carries them), and a hit without them breaks the contract. The
 * metadata keys are snake_case, as the worker writes the chunk payload;
 * chunkToPassage (rag-wire.ts) decides what a chunk without an ARK or offsets
 * means.
 */
const dataclusterChunkSchema = z
  .object({
    entry_id: entryIdSchema,
    dataset_id: datasetIdSchema,
    score: z.number(),
    chunk_text: z.string(),
    metadata: z
      .object({
        ark: z.string().optional(),
        ark_slug: z.string().optional(),
        folio: z.number().int().optional(),
        char_start: z.number().optional(),
        char_end: z.number().optional(),
        chunk_index: z.number().int().optional(),
        doc_type: z.string().nullable().optional(),
        sub_type: z.string().nullable().optional(),
      })
      .loose(),
  })
  .loose()
export type DataclusterChunk = z.infer<typeof dataclusterChunkSchema>

/**
 * `datacluster_vector_search_chunks`, read from either wire shape into one
 * `{ results, returned }`. `returned` is the PAGE size, never a corpus count
 * (03 DC3): the old envelope called it `data.total` (`total = len(results)`),
 * the contract has no `total` and says `pagination.returned`. A contract answer
 * without `pagination.returned` is malformed, never read as an envelope.
 */
const vectorSearchSchemas = {
  envelope: z
    .object({ results: z.array(dataclusterChunkSchema), total: z.number().int().nonnegative() })
    .loose()
    .transform(({ results, total }) => ({ results, returned: total })),
  contract: z
    .object({
      results: z.array(dataclusterChunkSchema),
      pagination: z
        .object({
          returned: z.number().int().nonnegative(),
          /** Matches the MCP could not give a composite id: absent from `results`. */
          unaddressable: z.number().int().nonnegative().optional(),
        })
        .loose(),
    })
    .loose()
    .transform(({ results, pagination }) => ({ results, returned: pagination.returned })),
}
type VectorSearchData = z.output<typeof vectorSearchSchemas.contract>

export interface VectorSearchChunksInput {
  query: string
  limit?: number
  offset?: number
  scoreThreshold?: number
  datasetIds?: DatasetId[]
  entryIds?: EntryId[]
}

/** One snippet inside a keyword-search hit. */
const dataclusterSnippetSchema = z.object({ field: z.string(), text: z.string() }).loose()
export type DataclusterSnippet = z.infer<typeof dataclusterSnippetSchema>

/** One entry-level hit from `datacluster_keyword_search`. */
const dataclusterKeywordHitSchema = z
  .object({
    entry_id: entryIdSchema,
    dataset_id: datasetIdSchema,
    score: z.number(),
    snippets: z.array(dataclusterSnippetSchema).optional(),
    metadata: z
      .object({
        ark: z.string().optional(),
        /** When the cluster created the entry (ISO 8601); validated where it decides the live entry (rag-wire.ts arkLookup). */
        created_at: z.string().optional(),
        title: z.string().nullable().optional(),
        date: z.string().nullable().optional(),
        docType: z.string().nullable().optional(),
        subtype: z.string().nullable().optional(),
        lang: z.string().nullable().optional(),
        source: z.string().nullable().optional(),
      })
      .loose()
      .optional(),
  })
  .loose()
export type DataclusterKeywordHit = z.infer<typeof dataclusterKeywordHitSchema>

const keywordSearchDataSchema = z
  .object({
    results: z.array(dataclusterKeywordHitSchema),
    pagination: z
      .object({
        total: z.number().int().nonnegative().optional(),
        /** Matches the MCP could not give a composite id: counted in `total`, absent from `results`. */
        unaddressable: z.number().int().nonnegative().optional(),
      })
      .loose()
      .optional(),
  })
  .loose()
type KeywordSearchData = z.infer<typeof keywordSearchDataSchema>

export interface KeywordSearchInput {
  query: string
  limit?: number
  offset?: number
  datasetIds?: DatasetId[]
  /** Exact-match filters on the dataset metadata schema (docType/lang/source/…). */
  metadataFilters?: Record<string, string | number | string[]>
}

/**
 * Slice of an entry's processed text from `datacluster_get_entry_content`.
 * Every offset and length is in Unicode code points (the MCP slices a Python
 * `str`; see lib/cluster/folio-text.ts).
 *
 * Only `text` is always present. In paginated mode (`char_limit > 0`) the MCP
 * adds every pagination field, with `next_offset` null on the last page. In
 * offset-only mode (`char_offset > 0`, `char_limit` 0) it adds `char_offset`,
 * `total_length` and `has_more` but no `char_limit` / `next_offset`. In full
 * mode (both 0) it returns the raw stored payload: `text`, plus whatever else
 * the storage layer kept. See MCPs/mcp-datacluster/src/tools/get_entry_content.py.
 * `toEntryContent` (rag-wire.ts) checks that each mode carries its fields.
 */
export const dataclusterEntryContentSchema = z
  .object({
    entry_id: entryIdSchema.optional(),
    text: z.string(),
    char_offset: z.number().int().nonnegative().optional(),
    char_limit: z.number().int().nonnegative().optional(),
    total_length: z.number().int().nonnegative().optional(),
    has_more: z.boolean().optional(),
    next_offset: z.number().int().nonnegative().nullable().optional(),
  })
  .loose()
export type DataclusterEntryContent = z.infer<typeof dataclusterEntryContentSchema>

/** Offset and limit are explicit: the caller owns the default, not the MCP. */
export interface GetEntryContentInput {
  entryId: EntryId
  charOffset: number
  charLimit: number
}

// ---------------------------------------------------------------------------
// JSON-RPC envelope (internal)
// ---------------------------------------------------------------------------

/** A JSON-RPC error response. */
const jsonRpcErrorSchema = z
  .object({ jsonrpc: z.literal(JSON_RPC_VERSION), error: z.object({ code: z.number(), message: z.string() }).loose() })
  .loose()

/** A JSON-RPC result response to `tools/call`. */
const jsonRpcResultSchema = z
  .object({
    jsonrpc: z.literal(JSON_RPC_VERSION),
    result: z
      .object({
        content: z.array(z.object({ type: z.string(), text: z.string() }).loose()).optional(),
        isError: z.boolean().optional(),
        /** The contract servers send the result object here too (same JSON as the text block). */
        structuredContent: z.record(z.string(), z.unknown()).optional(),
      })
      .loose(),
  })
  .loose()

// ---------------------------------------------------------------------------
// DataclusterMcpClient
// ---------------------------------------------------------------------------

export class DataclusterMcpClient {
  private readonly baseUrl: string
  private readonly token: string
  private readonly signal: AbortSignal

  /** Shared `initialize` handshake; reset to null on a session error to re-init. */
  private sessionPromise: Promise<string> | null = null

  /** `signal` is required: every call this client makes is bound to its caller's lifetime. */
  constructor(opts: { signal: AbortSignal }) {
    const env = requireClusterEnv()
    this.baseUrl = env.DATACLUSTER_MCP_URL
    this.token = env.CLUSTER_BEARER_TOKEN
    this.signal = opts.signal
  }

  // -------------------------------------------------------------------------
  // Public API
  // -------------------------------------------------------------------------

  /**
   * List datasets (one page). Pass `limit`/`offset` to paginate. Used to
   * resolve a project's dataset id by slug — see RealRagRunner.
   */
  async listDatasets(limit: number, offset: number): Promise<DataclusterDataset[]> {
    const data = await this.callData(
      DATACLUSTER_MCP_TOOL.LIST_DATASETS,
      { limit, offset, include_schema: false, response_format: DATACLUSTER_RESPONSE_FORMAT.JSON },
      listDatasetsDataSchema,
    )
    return data.datasets
  }

  /** One dataset by id (`datacluster_get_dataset`); a missing id is a tool error. */
  async getDataset(datasetId: DatasetId): Promise<DataclusterDataset> {
    return this.callData(
      DATACLUSTER_MCP_TOOL.GET_DATASET,
      { dataset_id: datasetId, response_format: DATACLUSTER_RESPONSE_FORMAT.JSON },
      dataclusterDatasetSchema,
    )
  }

  /**
   * Semantic similarity search over chunks. Returns chunk-level hits with
   * the composite `entry_id` / `dataset_id` at the top level and ARK/folio in
   * `metadata`. Filters: datasetIds, entryIds, scoreThreshold.
   */
  async vectorSearchChunks(input: VectorSearchChunksInput): Promise<VectorSearchData> {
    const args: Record<string, unknown> = { query: input.query }
    if (input.limit !== undefined) args.limit = input.limit
    if (input.offset !== undefined) args.offset = input.offset
    if (input.scoreThreshold !== undefined) args.score_threshold = input.scoreThreshold
    if (input.datasetIds !== undefined) args.dataset_ids = input.datasetIds
    if (input.entryIds !== undefined) args.entry_ids = input.entryIds
    return this.callData(DATACLUSTER_MCP_TOOL.VECTOR_SEARCH_CHUNKS, args, vectorSearchSchemas)
  }

  /**
   * Full-text keyword search (MeiliSearch). Returns entry-level hits with
   * snippets and per-entry metadata (ARK, title, …). Supports exact-match
   * `metadataFilters` on the dataset schema (docType / lang / source / …).
   */
  async keywordSearch(input: KeywordSearchInput): Promise<KeywordSearchData> {
    const args: Record<string, unknown> = {
      query: input.query,
      response_format: DATACLUSTER_RESPONSE_FORMAT.JSON,
    }
    if (input.limit !== undefined) args.limit = input.limit
    if (input.offset !== undefined) args.offset = input.offset
    if (input.datasetIds !== undefined) args.dataset_ids = input.datasetIds
    if (input.metadataFilters && Object.keys(input.metadataFilters).length > 0) {
      args.metadata_filters = input.metadataFilters
    }
    return this.callData(DATACLUSTER_MCP_TOOL.KEYWORD_SEARCH, args, keywordSearchDataSchema)
  }

  /**
   * Retrieve a slice of an entry's processed text. `charLimit: 0` returns the
   * full remaining text from `charOffset`; a positive limit paginates.
   */
  async getEntryContent(input: GetEntryContentInput): Promise<DataclusterEntryContent> {
    return this.callData(
      DATACLUSTER_MCP_TOOL.GET_ENTRY_CONTENT,
      { entry_id: input.entryId, char_offset: input.charOffset, char_limit: input.charLimit },
      dataclusterEntryContentSchema,
    )
  }

  // -------------------------------------------------------------------------
  // Private
  // -------------------------------------------------------------------------

  /**
   * Call a tool, read its result in either wire shape (lib/mcp/tool-result.ts), and
   * parse the payload with its schema: the old envelope's `data` member, or the
   * contract's result object (one schema when both read the same names, a pair
   * when they differ). A logical failure in the old envelope (`success: false`) is
   * a DataclusterMcpError carrying the cluster's own message (retryable, as
   * before); a contract failure arrives with `isError` and is already terminal in
   * `callTool`. A result or payload that breaks its contract is a
   * DataclusterMcpProtocolError.
   */
  private async callData<T>(
    tool: DataclusterMcpTool,
    args: unknown,
    schema: z.ZodType<T> | { envelope: z.ZodType<T>; contract: z.ZodType<T> },
  ): Promise<T> {
    const outcome = await this.callTool(tool, args)
    if (outcome.kind === "failed") {
      if (outcome.shape === "contract") {
        // A root `error` object on a result without isError: still a failure, never data.
        throw new DataclusterMcpToolError(`data-cluster MCP tool ${tool} failed: ${outcome.message}`)
      }
      throw new DataclusterMcpError(`${tool} failed: ${outcome.message}`)
    }
    if (outcome.data === undefined) {
      throw new DataclusterMcpProtocolError(`${tool} returned success but no data`)
    }
    const shapeSchema = schema instanceof z.ZodType ? schema : schema[outcome.shape]
    const payload = shapeSchema.safeParse(outcome.data)
    if (!payload.success) {
      throw new DataclusterMcpProtocolError(`${tool} returned a malformed payload: ${payload.error.message}`, payload.error)
    }
    return payload.data
  }

  /**
   * Open (or reuse) the MCP session. Concurrent callers share one handshake;
   * a FAILED handshake is dropped, so the next attempt opens a new one rather
   * than re-awaiting the same rejection forever.
   */
  private ensureSession(): Promise<string> {
    if (!this.sessionPromise) {
      this.sessionPromise = this.openSession().catch((err: unknown) => {
        this.sessionPromise = null
        throw err
      })
    }
    return this.sessionPromise
  }

  /** The body of a failed response, for the error message; a body that cannot be read is itself reported. */
  private async failureBody(res: Response, what: string): Promise<string> {
    try {
      return (await res.text()).slice(0, MCP_DIAGNOSTIC_EXCERPT_CHARS)
    } catch (err) {
      throw new DataclusterMcpError(`${what} (HTTP ${res.status}); its body could not be read`, err)
    }
  }

  /** Perform the `initialize` handshake; return the assigned session id. */
  private async openSession(): Promise<string> {
    const res = await fetch(this.baseUrl, {
      method: MCP_HTTP_METHOD,
      headers: {
        [HTTP_CONTENT_TYPE_HEADER]: MEDIA_TYPE_JSON,
        Accept: MCP_ACCEPT_HEADER,
        Authorization: `Bearer ${this.token}`,
      },
      body: JSON.stringify({
        jsonrpc: JSON_RPC_VERSION,
        id: crypto.randomUUID(),
        method: MCP_RPC_METHOD.INITIALIZE,
        params: {
          protocolVersion: MCP_PROTOCOL_VERSION,
          capabilities: {},
          clientInfo: { name: MCP_CLIENT_NAME, version: MCP_CLIENT_VERSION },
        },
      }),
      signal: withTimeout(this.signal, DATACLUSTER_MCP_TIMEOUT_MS),
    })

    if (res.status === 401 || res.status === 403) {
      throw new DataclusterMcpAuthError(
        `data-cluster MCP ${MCP_RPC_METHOD.INITIALIZE} auth failed (HTTP ${res.status})`,
      )
    }
    if (!res.ok) {
      const body = await this.failureBody(res, `data-cluster MCP ${MCP_RPC_METHOD.INITIALIZE} failed`)
      const message = `data-cluster MCP ${MCP_RPC_METHOD.INITIALIZE} failed (HTTP ${res.status}): ${body}`
      // A 400 to `initialize` is our request, not a transient fault.
      if (res.status === 400) throw new DataclusterMcpRequestError(message)
      throw new DataclusterMcpError(message)
    }

    const sessionId = res.headers.get(MCP_SESSION_HEADER)
    if (!sessionId) {
      throw new DataclusterMcpError(
        `data-cluster MCP ${MCP_RPC_METHOD.INITIALIZE} returned no ${MCP_SESSION_HEADER} header`,
      )
    }
    return sessionId
  }

  /**
   * POST a JSON-RPC `tools/call`, with retry/backoff, and return the outcome of
   * reading its result (`ok` / soft `failed` / `malformed`; an `isError` result is
   * thrown here as a terminal tool error). Handles SSE and plain-JSON transports.
   * An abort of the caller's signal is terminal: no retry, no backoff wait.
   */
  private async callTool(name: DataclusterMcpTool, args: unknown): Promise<ReadableToolOutcome> {
    // A stale session is recovered from ONCE per call: drop it, re-initialize
    // on the retry. A second rejection is not staleness.
    let sessionRenewed = false
    const staleSession = (reason: string): DataclusterMcpError => {
      sessionRenewed = true
      this.sessionPromise = null
      return new DataclusterMcpError(`data-cluster MCP session rejected calling ${name}: ${reason}`)
    }
    return withRetry(
      async () => {
        const id = crypto.randomUUID()
        const sessionId = await this.ensureSession()

        const res = await fetch(this.baseUrl, {
          method: MCP_HTTP_METHOD,
          headers: {
            [HTTP_CONTENT_TYPE_HEADER]: MEDIA_TYPE_JSON,
            Accept: MCP_ACCEPT_HEADER,
            Authorization: `Bearer ${this.token}`,
            [MCP_SESSION_HEADER]: sessionId,
          },
          body: JSON.stringify({
            jsonrpc: JSON_RPC_VERSION,
            id,
            method: MCP_RPC_METHOD.TOOLS_CALL,
            params: { name, arguments: args },
          }),
          signal: withTimeout(this.signal, DATACLUSTER_MCP_TIMEOUT_MS),
        })

        if (res.status === 401 || res.status === 403) {
          throw new DataclusterMcpAuthError(
            `data-cluster MCP auth failed (HTTP ${res.status}) calling ${name}`,
          )
        }
        if (res.status === 404) {
          // The MCP spec (and the server's SDK) answers an unknown or expired
          // session id with 404: re-initialize once before calling it a
          // missing endpoint.
          const body = await this.failureBody(res, `data-cluster MCP HTTP 404 calling ${name}`)
          if (!sessionRenewed) throw staleSession(`HTTP 404 for session ${sessionId}: ${body}`)
          throw new DataclusterMcpNotFoundError(`data-cluster MCP returned 404 for tool ${name}: ${body}`)
        }
        if (res.status === 400) {
          const body = await this.failureBody(res, `data-cluster MCP HTTP 400 calling ${name}`)
          if (STALE_SESSION_BODY.test(body) && !sessionRenewed) throw staleSession(body)
          throw new DataclusterMcpRequestError(`data-cluster MCP HTTP 400 calling ${name}: ${body}`)
        }
        if (!res.ok) {
          // 429 / 5xx / other — retryable, with the body for the diagnosis.
          const body = await this.failureBody(res, `data-cluster MCP HTTP ${res.status} calling ${name}`)
          throw new DataclusterMcpError(`data-cluster MCP HTTP ${res.status} calling ${name}: ${body}`)
        }

        const ct = res.headers.get(HTTP_CONTENT_TYPE_HEADER)
        if (ct === null) {
          throw new DataclusterMcpProtocolError(`data-cluster MCP response for ${name} has no ${HTTP_CONTENT_TYPE_HEADER}`)
        }
        const raw = ct.includes(MEDIA_TYPE_EVENT_STREAM) ? sseData(await res.text(), name) : await res.text()
        const json = parseJson(raw, `JSON-RPC envelope for ${name}`)
        const rpcError = jsonRpcErrorSchema.safeParse(json)
        if (rpcError.success) {
          const { code, message } = rpcError.data.error
          const text = `data-cluster MCP JSON-RPC error ${code} for ${name}: ${message}`
          if (JSON_RPC_TERMINAL_CODES.has(code)) {
            throw new DataclusterMcpRequestError(text)
          }
          throw new DataclusterMcpError(text)
        }
        const parsed = jsonRpcResultSchema.safeParse(json)
        if (!parsed.success) {
          throw new DataclusterMcpProtocolError(
            `data-cluster MCP returned a malformed JSON-RPC envelope for ${name}: ${parsed.error.message}`,
            parsed.error,
          )
        }
        const envelope = parsed.data

        const outcome = readMcpToolResult({
          isError: envelope.result.isError,
          text: envelope.result.content?.[0]?.text,
          structuredContent: envelope.result.structuredContent,
        })
        // A tool-level error (`isError`) is terminal and surfaces the server's own
        // message: the contract's `error.message`, or the plain text of a
        // protocol-level refusal. JSON.parsing it would mask it.
        if (envelope.result.isError === true && outcome.kind === "failed") {
          throw new DataclusterMcpToolError(`data-cluster MCP tool ${name} failed: ${outcome.message}`)
        }
        if (outcome.kind === "malformed") {
          throw new DataclusterMcpProtocolError(`data-cluster MCP returned a malformed result for ${name}: ${outcome.reason}`)
        }
        return outcome
      },
      {
        attempts: DATACLUSTER_MCP_RETRY_ATTEMPTS,
        baseMs: DATACLUSTER_MCP_RETRY_BASE_MS,
        capMs: DATACLUSTER_MCP_RETRY_CAP_MS,
        isTerminal,
        signal: this.signal,
      },
    )
  }
}

/** The `data:` line of a single-event SSE response. */
function sseData(text: string, tool: string): string {
  const dataLine = text.split("\n").find((l) => l.startsWith(SSE_DATA_PREFIX))
  if (!dataLine) {
    throw new DataclusterMcpProtocolError(`data-cluster MCP SSE response had no data line for ${tool}`)
  }
  return dataLine.slice(SSE_DATA_PREFIX.length)
}

/** JSON.parse that reports what it was parsing; a non-JSON reply is a protocol error. */
function parseJson(text: string, what: string): unknown {
  try {
    return JSON.parse(text)
  } catch (err) {
    throw new DataclusterMcpProtocolError(`${what} is not JSON: ${text.slice(0, MCP_DIAGNOSTIC_EXCERPT_CHARS)}`, err)
  }
}
