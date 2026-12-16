// lib/mcp/tool-result.ts
// One reading of an MCP `tools/call` result, for both wire shapes (SDS-1244).
//
//   envelope (every MCP before the result contract): the text block is
//     { success: true, data, <siblings> }  or  { success: false, error, status_code?, problems? }
//     (a soft failure: `isError` unset).
//   contract (mcp-bnf / mcp-datacluster after SDS-1244): the text block IS the result object,
//     and a failure is `isError` + { error: { message, code?, status_code?, problems? } }.
//
// Shape detection is on the parsed body, never on a server version: a boolean
// `success` at the root is the envelope; anything else is the contract object.
// A plain-text `isError` is expected, not malformed: protocol-level refusals
// (argument validation, profile rejection) stay plain text on the new servers.
//
// REMOVAL CONDITION (plan 02-consumers-dual-shape §4): drop the envelope branch
// only when every MCP this app calls (mcp-bnf, the operator-managed corpus
// mcp-datacluster server) answers the contract shape in prod. The dual-period
// rate-limit weights of lib/mcp/rate-limit.ts drop in the same change.
//
// Pure: no I/O, no throw. Each caller maps the outcome to its own error taxonomy.

import "server-only"

import { MCP_DIAGNOSTIC_EXCERPT_CHARS, MCP_RESULT_KEY } from "@/lib/constants"

export type McpResultShape = "envelope" | "contract"

export type McpToolOutcome =
  | {
      kind: "ok"
      shape: McpResultShape
      /** Envelope: the `data` member. Contract: the result object itself (same as `root`). */
      data: unknown
      /** The whole parsed body: siblings of `data` (pagination, executed_cql, …) live here. */
      root: Readonly<Record<string, unknown>>
      notices: readonly string[]
    }
  | {
      kind: "failed"
      shape: McpResultShape | "text"
      message: string
      /** `error.code` of the contract (01 K3); null on the envelope and on plain text. */
      code: string | null
      statusCode: number | null
      problems: readonly string[]
    }
  | { kind: "malformed"; reason: string }

export interface McpToolResultInput {
  isError?: boolean
  text: string | undefined
  structuredContent?: unknown
}

const NO_MESSAGE = "failed without an error message"

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value)
}

/** The parsed JSON text when it is a JSON object, else undefined (a non-JSON text is not an error here). */
function parseObject(text: string | undefined): Record<string, unknown> | undefined {
  if (text === undefined) return undefined
  try {
    const parsed: unknown = JSON.parse(text)
    return isRecord(parsed) ? parsed : undefined
  } catch {
    // Plain text (a protocol-level refusal, or an SDK transport message): the caller classifies it.
    return undefined
  }
}

function integerOf(value: unknown): number | null {
  return typeof value === "number" && Number.isInteger(value) ? value : null
}

function stringsOf(value: unknown): readonly string[] {
  return Array.isArray(value) ? value.filter((v): v is string => typeof v === "string") : []
}

function noticesOf(root: Readonly<Record<string, unknown>>): readonly string[] {
  return stringsOf(root[MCP_RESULT_KEY.NOTICES])
}

/** A failure carried by `error`: the contract's object, or the envelope's string. */
function failureOf(
  body: Record<string, unknown>,
  shape: McpResultShape,
): Extract<McpToolOutcome, { kind: "failed" }> {
  const error = body[MCP_RESULT_KEY.ERROR]
  if (isRecord(error)) {
    const message = error[MCP_RESULT_KEY.MESSAGE]
    const code = error[MCP_RESULT_KEY.CODE]
    return {
      kind: "failed",
      shape,
      message: typeof message === "string" && message.length > 0 ? message : NO_MESSAGE,
      code: typeof code === "string" && code.length > 0 ? code : null,
      statusCode: integerOf(error[MCP_RESULT_KEY.STATUS_CODE]),
      problems: stringsOf(error[MCP_RESULT_KEY.PROBLEMS]),
    }
  }
  return {
    kind: "failed",
    shape,
    message: typeof error === "string" && error.length > 0 ? error : NO_MESSAGE,
    code: null,
    statusCode: integerOf(body[MCP_RESULT_KEY.STATUS_CODE]),
    problems: stringsOf(body[MCP_RESULT_KEY.PROBLEMS]),
  }
}

/** One reading of a tools/call result, both shapes. Pure: no I/O, no throw. */
export function readMcpToolResult(result: McpToolResultInput): McpToolOutcome {
  const body = parseObject(result.text) ?? (isRecord(result.structuredContent) ? result.structuredContent : undefined)

  if (result.isError === true) {
    if (body !== undefined) {
      if (isRecord(body[MCP_RESULT_KEY.ERROR])) return failureOf(body, "contract")
      if (body[MCP_RESULT_KEY.SUCCESS] === false) return failureOf(body, "envelope")
    }
    return {
      kind: "failed",
      shape: "text",
      message: result.text !== undefined && result.text.length > 0 ? result.text : NO_MESSAGE,
      code: null,
      statusCode: null,
      problems: [],
    }
  }

  if (body === undefined) {
    return {
      kind: "malformed",
      reason:
        result.text === undefined
          ? "no text content in result"
          : `result text is not JSON (an object was expected): ${result.text.slice(0, MCP_DIAGNOSTIC_EXCERPT_CHARS)}`,
    }
  }

  const success = body[MCP_RESULT_KEY.SUCCESS]
  if (typeof success === "boolean") {
    if (!success) return failureOf(body, "envelope")
    return { kind: "ok", shape: "envelope", data: body[MCP_RESULT_KEY.DATA], root: body, notices: noticesOf(body) }
  }

  // A root `error` object on a success result is still a failure, never data.
  if (isRecord(body[MCP_RESULT_KEY.ERROR])) return failureOf(body, "contract")

  return { kind: "ok", shape: "contract", data: body, root: body, notices: noticesOf(body) }
}
