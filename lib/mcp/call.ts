// lib/mcp/call.ts
// App-side MCP `tools/call` against the (stateless) BnF MCP.
//
// The agent reaches BnF MCP tools through the chat-sdk registry (mcpServers).
// This is the OTHER path: an app-owned tool handler (corpus_search) that calls
// a BnF search tool itself, so it can funnel the hits into the research buffer
// instead of pouring a raw result list into the model's context. It mirrors the
// chat-sdk's internal `rpc` transport (JSON *or* SSE-framed JSON-RPC response)
// and the handshake discipline in lib/mcp/session.ts.
//
// The BnF MCP runs stateless (see session.ts) so no `initialize`/Mcp-Session-Id
// is threaded here — each `tools/call` is self-contained. Bounded by
// BNF_MCP_TIMEOUT_MS (CLAUDE_ERROR_PATTERNS §14).

import "server-only"

import {
  BNF_MCP_TIMEOUT_MS,
  HTTP_CONTENT_TYPE_HEADER,
  JSON_RPC_VERSION,
  MCP_ACCEPT_HEADER,
  MCP_DIAGNOSTIC_EXCERPT_CHARS,
  MCP_HTTP_METHOD,
  MCP_RPC_METHOD,
  MEDIA_TYPE_EVENT_STREAM,
  MEDIA_TYPE_JSON,
  SSE_DATA_PREFIX,
} from "@/lib/constants"
import { withTimeout } from "./abort"
import {
  BnfMcpAuthError,
  BnfMcpError,
  BnfMcpQueryRefusedError,
  BnfMcpQuotaSaturatedError,
  BnfMcpRateLimitError,
} from "./errors"
import { acquireBnfMcp, reportBnfUpstreamRateLimit } from "./rate-limit"
import type { BnfMcpToolName } from "./tools"
import { readMcpToolResult, type McpResultShape, type McpToolOutcome } from "./tool-result"

interface JsonRpcOk<T> {
  jsonrpc: typeof JSON_RPC_VERSION
  id: number | string
  result: T
}
interface JsonRpcErr {
  jsonrpc: typeof JSON_RPC_VERSION
  id: number | string
  error: { code: number; message: string; data?: unknown }
}

/** Minimal MCP `tools/call` result shape (content blocks, error flag, structured copy). */
interface McpToolCallResult {
  content?: Array<{ type?: string; text?: string }>
  isError?: boolean
  structuredContent?: unknown
}

/**
 * A successful BnF tool result, both wire shapes read alike (lib/mcp/tool-result.ts):
 * `shape` names the one that answered, `data` is the payload (envelope `data` member, or the contract result object) and
 * `root` the whole body, whose siblings (`pagination`, `executed_cql`, …) stay at the
 * root in both shapes. Untyped on purpose: every caller parses what it reads.
 */
export interface BnfToolResult {
  shape: McpResultShape
  data: unknown
  root: Readonly<Record<string, unknown>>
}

/** `Retry-After` (delta-seconds form) → milliseconds, or undefined. */
function retryAfterMs(header: string | null): number | undefined {
  if (header === null) return undefined
  const seconds = Number(header)
  return Number.isFinite(seconds) && seconds >= 0 ? seconds * 1000 : undefined
}

/**
 * Build the error for a failed tool outcome, mapping the upstream status onto the
 * same taxonomy a transport-level failure produces. Both shapes arrive here: the
 * old soft envelope (`isError` unset) and the contract's `isError` + `error` object
 * carry the same `status_code` / `problems`.
 *
 * The status is the ONLY signal that an upstream 401/429 happened — the transport
 * returned 200 — so a bare `BnfMcpError` would make a terminal auth failure
 * indistinguishable from a transient one to any `instanceof` check. The contract's
 * 429 message ("Rate limited") no longer contains "HTTP 429", so the status code is
 * what is read, never the text.
 *
 * 404 is deliberately NOT mapped: `BnfMcpNotFoundError` means "ARK not found on
 * resolve" everywhere else in the codebase, and `retry.ts` treats it as
 * terminal. A 404 from a SEARCH tool is a different thing (routing / upstream
 * fault), so it stays a generic error rather than borrowing resolve semantics.
 */
function failureError(outcome: Extract<McpToolOutcome, { kind: "failed" }>, toolName: BnfMcpToolName): BnfMcpError {
  const status = outcome.statusCode ?? undefined
  const detail =
    outcome.shape === "text"
      ? outcome.message.slice(0, MCP_DIAGNOSTIC_EXCERPT_CHARS)
      : outcome.message.length > 0
        ? outcome.message
        : status !== undefined
          ? `HTTP ${status}`
          : "tool reported failure"
  const message = `MCP ${toolName}: ${detail}`

  // A refusal carries `problems` and no status: the query never left the MCP.
  // Surfaced as its own type so the caller can hand the agent something it can
  // act on, rather than a generic "search failed".
  if (outcome.problems.length > 0) return new BnfMcpQueryRefusedError(message, [...outcome.problems])

  if (status === 401 || status === 403) return new BnfMcpAuthError(message)
  if (status === 429) return new BnfMcpRateLimitError(message)
  return new BnfMcpError(message)
}

/**
 * The body of a failed response, for the error message. A body that cannot be
 * read is named as such in the message — the call is failing either way, and
 * the status is what the caller acts on.
 */
async function failureBody(res: Response): Promise<string> {
  try {
    return (await res.text()).slice(0, MCP_DIAGNOSTIC_EXCERPT_CHARS)
  } catch (err) {
    return `<body unreadable: ${err instanceof Error ? err.message : String(err)}>`
  }
}

/** Parse JSON, or throw the contract's BnfMcpError (never a raw SyntaxError). */
function parseJson(text: string, what: string): unknown {
  try {
    return JSON.parse(text)
  } catch (err) {
    throw new BnfMcpError(`${what} is not JSON: ${text.slice(0, 120)}`, err)
  }
}

/**
 * Call one BnF MCP tool and return its payload, whichever wire shape the server
 * answers (old `{success, data}` envelope or the SDS-1244 contract object).
 *
 * The BnF search tools return their payload as a single `{type:"text"}` content
 * block whose text is a `json.dumps` string (response_format defaults to
 * "json"). Throws BnfMcpAuthError on 401/403 and BnfMcpError on any transport /
 * tool-level error, so the caller can coerce it into a structured tool result
 * the agent can react to.
 *
 * "Tool-level error" includes both failure forms — the `isError` result and the
 * `{ success: false }` soft failure — so a resolved result is always one the
 * tool itself considers successful. Its shape is not asserted here: callers
 * parse `data` / `root` with their own schema.
 */
export async function callBnfTool(
  url: string,
  token: string,
  toolName: BnfMcpToolName,
  args: Record<string, unknown>,
  signal?: AbortSignal,
): Promise<BnfToolResult> {
  // Enforcement point (a) of the app-side BnF rate limiter (lib/mcp/rate-limit.ts):
  // take this call's grant BEFORE anything leaves the process. A shed call is a
  // typed, non-retryable-right-now failure the caller coerces into a structured
  // tool result; it never reached BnF. An abort during the wait rejects exactly
  // like an aborted fetch would.
  const grant = await acquireBnfMcp(toolName, args, signal)
  if (!grant.ok) {
    if (grant.kind === "invalid_input") {
      throw new BnfMcpQueryRefusedError(`MCP ${toolName}: ${grant.error}`, [grant.error])
    }
    throw new BnfMcpQuotaSaturatedError(grant.api, grant.waitedMs)
  }
  if (signal?.aborted) {
    // Cancelled as the grant landed: nothing is sent, so its capacity goes back.
    grant.release()
    throw signal.reason
  }

  const res = await fetch(url, {
    method: MCP_HTTP_METHOD,
    headers: {
      [HTTP_CONTENT_TYPE_HEADER]: MEDIA_TYPE_JSON,
      Accept: MCP_ACCEPT_HEADER,
      Authorization: `Bearer ${token}`,
    },
    body: JSON.stringify({
      jsonrpc: JSON_RPC_VERSION,
      id: crypto.randomUUID(),
      method: MCP_RPC_METHOD.TOOLS_CALL,
      params: { name: toolName, arguments: args },
    }),
    // Bound the call: abort on turn cancel OR a stalled transport.
    signal: withTimeout(signal, BNF_MCP_TIMEOUT_MS),
  })

  if (res.status === 401 || res.status === 403) {
    throw new BnfMcpAuthError(`MCP ${MCP_RPC_METHOD.TOOLS_CALL} auth failed (HTTP ${res.status})`)
  }
  if (res.status === 429) {
    // No caller wraps `callBnfTool` in `withRetry` today, so this does not (yet)
    // change retry behaviour — what it does change is what the AGENT is told:
    // the wait goes into the message, which rides out as the tool result, so the
    // model can pace itself instead of reading a generic failure. The typed
    // class also means a future `withRetry` wrap honours Retry-After for free.
    const waitMs = retryAfterMs(res.headers.get("retry-after"))
    reportBnfUpstreamRateLimit(toolName, waitMs)
    throw new BnfMcpRateLimitError(
      waitMs === undefined
        ? `MCP ${MCP_RPC_METHOD.TOOLS_CALL} rate limited (HTTP 429)`
        : `MCP ${MCP_RPC_METHOD.TOOLS_CALL} rate limited (HTTP 429) — retry in ${Math.ceil(waitMs / 1000)}s`,
      waitMs,
    )
  }
  if (!res.ok) {
    throw new BnfMcpError(`MCP ${MCP_RPC_METHOD.TOOLS_CALL} failed (HTTP ${res.status}): ${await failureBody(res)}`)
  }

  const ctype = res.headers.get(HTTP_CONTENT_TYPE_HEADER) ?? ""
  let envelope: JsonRpcOk<McpToolCallResult> | JsonRpcErr
  if (ctype.includes(MEDIA_TYPE_EVENT_STREAM)) {
    const body = await res.text()
    const dataLine = body.split("\n").find((line) => line.startsWith(SSE_DATA_PREFIX))
    if (!dataLine) throw new BnfMcpError(`MCP ${MCP_RPC_METHOD.TOOLS_CALL}: SSE response had no data line`)
    envelope = parseJson(dataLine.slice(SSE_DATA_PREFIX.length), `MCP ${toolName} SSE frame`) as JsonRpcOk<McpToolCallResult> | JsonRpcErr
  } else {
    envelope = parseJson(await res.text(), `MCP ${toolName} response`) as JsonRpcOk<McpToolCallResult> | JsonRpcErr
  }

  if ("error" in envelope) {
    throw new BnfMcpError(`MCP ${toolName}: ${envelope.error.message}`)
  }

  const result = envelope.result
  const outcome = readMcpToolResult({
    isError: result.isError,
    text: result.content?.find((c) => c.type === "text" && typeof c.text === "string")?.text,
    structuredContent: result.structuredContent,
  })

  if (outcome.kind === "malformed") throw new BnfMcpError(`MCP ${toolName}: ${outcome.reason}`)

  // Surface the failure as the tool failure it is, in both forms. Without this
  // the caller reaches for `results` on a payload that has none, and the agent is
  // handed an opaque "TypeError: Cannot read properties of undefined" instead of
  // the upstream status.
  if (outcome.kind === "failed") {
    const failure = failureError(outcome, toolName)
    // BnF's quota is already blown even though our limiters granted the call:
    // pause the API's limiter so no other agent re-sends into it.
    if (failure instanceof BnfMcpRateLimitError) reportBnfUpstreamRateLimit(toolName, undefined)
    throw failure
  }

  return { shape: outcome.shape, data: outcome.data, root: outcome.root }
}
