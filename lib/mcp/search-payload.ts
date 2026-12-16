// lib/mcp/search-payload.ts
// The page a BnF search tool answers (bnf_search_gallica / bnf_search_catalogue),
// parsed from either wire shape (SDS-1244; plan 02 §2.4, mcp-bnf plan 06 §5).
//
//   envelope: the hits are `data.results` (gallica) / `data.records` (catalogue)
//   contract: the hits are the root `results` for BOTH tools (records → results)
//
// The siblings (`pagination`, `executed_cql`, `endpoint`, `collapsing`,
// `diagnostics`) stay at the root in both shapes. A hit field that was `null`
// is ABSENT on the contract shape (mcp-base drops None), so every nullable hit
// field reads `.nullish()` and is normalised back to `null`: the rest of the
// app sees one hit type whichever server answered.
//
// REMOVAL CONDITION: the `envelope` branch goes with the one in tool-result.ts.

import "server-only"

import { z } from "zod"
import type { BnfToolResult } from "./call"
import { BnfMcpError } from "./errors"
import type { BnfMcpToolName } from "./tools"

/** A hit's nullable text field: absent (contract) and `null` (envelope) both read as `null`. */
const nullableText = z
  .string()
  .nullish()
  .transform((v) => v ?? null)

const gallicaHitSchema = z.object({
  ark: z.string(),
  title: nullableText,
  creator: nullableText,
  date: nullableText,
  subject: z
    .array(z.string())
    .nullish()
    .transform((v) => v ?? null),
  description: nullableText,
  doc_type: nullableText,
  language: nullableText,
  gallica_url: nullableText,
})
/** One Gallica hit (bnf_search_gallica). */
export type GallicaHit = z.infer<typeof gallicaHitSchema>

const catalogueHitSchema = z.object({
  ark: z.string(),
  title: nullableText,
  author: nullableText,
  date: nullableText,
  publisher: nullableText,
  language: nullableText,
  isbn: nullableText,
  issn: nullableText,
  catalogue_url: nullableText,
  gallica_url: nullableText,
})
/** One catalogue hit (bnf_search_catalogue). No doc_type. `isbn` / `issn` are read but not stored. */
export type CatalogueHit = z.infer<typeof catalogueHitSchema>

/** MCP search pagination block; the contract adds `limit` / `offset` / `next_offset`, which are not read. */
const searchPaginationSchema = z.object({
  total: z.number(),
  count: z.number(),
  has_more: z.boolean(),
  next_start_record: z.number().optional(),
  start_record: z.number(),
})
export type BnfSearchPagination = z.infer<typeof searchPaginationSchema>

/** One thing the BnF refused, in its own words (mcp-bnf >= 0.4.0). */
const diagnosticSchema = z.object({ uri: z.string(), message: z.string(), details: z.string() })
export type BnfDiagnostic = z.infer<typeof diagnosticSchema>

/** The root siblings every search payload carries, whatever the source and the shape. */
const searchSiblingsSchema = z.object({
  pagination: searchPaginationSchema,
  /** The CQL actually sent — provenance for the buffer and the UI. */
  executed_cql: z.string().optional(),
  endpoint: z.string().optional(),
  collapsing: z.boolean().optional(),
  /** Present when the endpoint refused part of the query; explains a zero. */
  diagnostics: z.array(diagnosticSchema).optional(),
})

/** What a search tool answered, shape-independent. */
export interface BnfSearchPage<H> {
  hits: H[]
  pagination: BnfSearchPagination
  executedCql: string | undefined
  endpoint: string | undefined
  collapsing: boolean | undefined
  diagnostics: BnfDiagnostic[]
}

/** The `total` of a search page, or undefined when the root carries no usable `pagination.total`. */
export function searchTotal(result: BnfToolResult): number | undefined {
  const parsed = z.object({ pagination: z.object({ total: z.number() }) }).safeParse(result.root)
  return parsed.success ? parsed.data.pagination.total : undefined
}

function readSearchPage<H>(
  tool: BnfMcpToolName,
  result: BnfToolResult,
  hit: z.ZodType<H>,
  envelopeListKey: "results" | "records",
): BnfSearchPage<H> {
  const listKey = result.shape === "envelope" ? envelopeListKey : "results"
  const holder = result.shape === "envelope" ? result.data : result.root
  const list: unknown = typeof holder === "object" && holder !== null ? Reflect.get(holder, listKey) : undefined
  // A successful payload without its hit list is a contract breach, not an empty
  // search — say so rather than staging nothing.
  if (!Array.isArray(list)) throw new BnfMcpError(`${tool}: payload carried no ${listKey} array`)

  const hits = z.array(hit).safeParse(list)
  if (!hits.success) throw new BnfMcpError(`${tool}: malformed hit in ${listKey}: ${hits.error.message}`, hits.error)
  const siblings = searchSiblingsSchema.safeParse(result.root)
  if (!siblings.success) throw new BnfMcpError(`${tool}: malformed search payload: ${siblings.error.message}`, siblings.error)

  return {
    hits: hits.data,
    pagination: siblings.data.pagination,
    executedCql: siblings.data.executed_cql,
    endpoint: siblings.data.endpoint,
    collapsing: siblings.data.collapsing,
    diagnostics: siblings.data.diagnostics ?? [],
  }
}

export function readGallicaPage(tool: BnfMcpToolName, result: BnfToolResult): BnfSearchPage<GallicaHit> {
  return readSearchPage(tool, result, gallicaHitSchema, "results")
}

export function readCataloguePage(tool: BnfMcpToolName, result: BnfToolResult): BnfSearchPage<CatalogueHit> {
  return readSearchPage(tool, result, catalogueHitSchema, "records")
}
