// lib/mcp/search-payload.test.ts
// The search page of bnf_search_gallica / bnf_search_catalogue, read from both
// wire shapes. Fixtures: contract-fixtures/contract/* are the frozen examples of
// mcp-bnf's plan (06 §5); contract-fixtures/envelope/* are the same records in
// the old `{success, data}` shape (nulls present).
import "server-only"

import { test } from "node:test"
import assert from "node:assert/strict"
import { readFileSync } from "node:fs"
import type { BnfToolResult } from "./call"
import { BnfMcpError } from "./errors"
import { readCataloguePage, readGallicaPage, searchTotal } from "./search-payload"
import { readMcpToolResult } from "./tool-result"

function fixtureText(shape: "envelope" | "contract", name: string): string {
  return readFileSync(new URL(`./contract-fixtures/${shape}/${name}.json`, import.meta.url), "utf8")
}

/** The same reading callBnfTool does, over a captured body. */
function toolResult(text: string): BnfToolResult {
  const outcome = readMcpToolResult({ text })
  if (outcome.kind !== "ok") throw new Error(`fixture is not a success: ${outcome.kind}`)
  return { shape: outcome.shape, data: outcome.data, root: outcome.root }
}

for (const shape of ["envelope", "contract"] as const) {
  test(`gallica page (${shape}): hits, pagination and provenance siblings`, () => {
    const result = toolResult(fixtureText(shape, "search_gallica"))
    assert.equal(result.shape, shape)
    const page = readGallicaPage("bnf_search_gallica", result)
    assert.equal(page.hits.length, 1)
    assert.equal(page.hits[0].ark, "bpt6k5738219s")
    assert.equal(page.hits[0].doc_type, "monographie")
    assert.equal(page.pagination.total, 1234)
    assert.equal(page.pagination.next_start_record, 16)
    assert.equal(page.executedCql, 'gallica all "etretat"')
    assert.equal(page.endpoint, "gallica")
    assert.equal(page.collapsing, true)
    assert.deepEqual(page.diagnostics, [])
    assert.equal(searchTotal(result), 1234)
  })

  test(`catalogue page (${shape}): absent and null fields both read as null`, () => {
    const page = readCataloguePage("bnf_search_catalogue", toolResult(fixtureText(shape, "search_catalogue")))
    assert.equal(page.hits.length, 1)
    const [hit] = page.hits
    assert.equal(hit.ark, "cb34355551z")
    assert.equal(hit.issn, "0182-5852")
    assert.equal(hit.isbn, null, "isbn is null on the envelope and absent on the contract")
    assert.equal(hit.gallica_url, null)
    assert.equal(page.pagination.total, 1)
  })
}

test("a contract catalogue answer that still keys its hits `records` is a contract breach", () => {
  const body = JSON.parse(fixtureText("contract", "search_catalogue")) as { results: unknown }
  const { results, ...rest } = body
  const result = toolResult(JSON.stringify({ ...rest, records: results }))
  assert.throws(
    () => readCataloguePage("bnf_search_catalogue", result),
    (err: unknown) => err instanceof BnfMcpError && /payload carried no results array/.test(err.message),
  )
})

test("an envelope catalogue answer without `data.records` is a contract breach", () => {
  const result = toolResult(JSON.stringify({ success: true, data: {}, pagination: { total: 0, count: 0, has_more: false, start_record: 1 } }))
  assert.throws(() => readCataloguePage("bnf_search_catalogue", result), /payload carried no records array/)
})

test("a page without usable pagination is malformed, and searchTotal says undefined", () => {
  const result = toolResult(JSON.stringify({ results: [] }))
  assert.throws(() => readGallicaPage("bnf_search_gallica", result), BnfMcpError)
  assert.equal(searchTotal(result), undefined)
})

test("diagnostics ride along on a zero-result page, both shapes", () => {
  const diag = [{ uri: "info:srw/diagnostic/1/82", message: "Séquence de tri non supportée", details: "bib.date" }]
  const pagination = { total: 0, count: 0, has_more: false, start_record: 1 }
  const envelope = toolResult(JSON.stringify({ success: true, data: { results: [] }, pagination, diagnostics: diag }))
  const contract = toolResult(JSON.stringify({ results: [], pagination, diagnostics: diag }))
  assert.deepEqual(readGallicaPage("bnf_search_gallica", envelope).diagnostics, diag)
  assert.deepEqual(readGallicaPage("bnf_search_gallica", contract).diagnostics, diag)
})
