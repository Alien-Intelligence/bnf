// lib/mcp/tool-result.test.ts
// readMcpToolResult: every branch, both wire shapes (SDS-1244). The contract
// bodies are the frozen ones of mcp-bnf's plan (06 §4/§5).
import "server-only"

import { test } from "node:test"
import assert from "node:assert/strict"
import { readMcpToolResult } from "./tool-result"

const json = (v: unknown) => JSON.stringify(v)

test("envelope success: data is the `data` member, root keeps the siblings, notices are read", () => {
  const out = readMcpToolResult({
    text: json({ success: true, data: { results: [1] }, pagination: { total: 4 }, notices: ["quota", 7] }),
  })
  assert.equal(out.kind, "ok")
  if (out.kind !== "ok") return
  assert.equal(out.shape, "envelope")
  assert.deepEqual(out.data, { results: [1] })
  assert.deepEqual(out.root.pagination, { total: 4 })
  assert.deepEqual(out.notices, ["quota"])
})

test("contract success: data and root are the result object itself", () => {
  const body = { results: [{ ark: "a", id: "a" }], pagination: { total: 4, limit: 1, offset: 0, has_more: true } }
  const out = readMcpToolResult({ text: json(body) })
  assert.equal(out.kind, "ok")
  if (out.kind !== "ok") return
  assert.equal(out.shape, "contract")
  assert.deepEqual(out.data, body)
  assert.equal(out.root, out.data)
  assert.deepEqual(out.notices, [])
})

test("contract success read from structuredContent when the text block is missing", () => {
  const out = readMcpToolResult({ text: undefined, structuredContent: { results: [] } })
  assert.equal(out.kind, "ok")
})

test("envelope soft failure (isError unset): status_code and problems are read", () => {
  const rate = readMcpToolResult({ text: json({ success: false, error: "HTTP 429", status_code: 429, context: "bnf_search_catalogue" }) })
  assert.deepEqual(rate, { kind: "failed", shape: "envelope", message: "HTTP 429", code: null, statusCode: 429, problems: [] })
  const refused = readMcpToolResult({ text: json({ success: false, error: "not sent", problems: ["'OR' must be lowercase", 3] }) })
  assert.equal(refused.kind, "failed")
  if (refused.kind === "failed") assert.deepEqual(refused.problems, ["'OR' must be lowercase"])
})

test("envelope failure with isError and a success:false JSON text", () => {
  const out = readMcpToolResult({ isError: true, text: json({ success: false, error: "Not found" }) })
  assert.deepEqual(out, { kind: "failed", shape: "envelope", message: "Not found", code: null, statusCode: null, problems: [] })
})

test("contract 429 (06 B8): status_code and code live inside error", () => {
  const out = readMcpToolResult({
    isError: true,
    text: json({ error: { message: "Rate limited", code: "upstream_unavailable", status_code: 429 } }),
  })
  assert.deepEqual(out, {
    kind: "failed",
    shape: "contract",
    message: "Rate limited",
    code: "upstream_unavailable",
    statusCode: 429,
    problems: [],
  })
})

test("contract CQL refusal (06 B8): problems inside error, no status", () => {
  const out = readMcpToolResult({
    isError: true,
    text: json({ error: { message: "query not sent.", code: "invalid_argument", problems: ["'OR' must be lowercase"] } }),
  })
  assert.equal(out.kind, "failed")
  if (out.kind !== "failed") return
  assert.equal(out.code, "invalid_argument")
  assert.equal(out.statusCode, null)
  assert.deepEqual(out.problems, ["'OR' must be lowercase"])
})

test("a non-integer status_code is ignored", () => {
  const out = readMcpToolResult({ isError: true, text: json({ error: { message: "m", status_code: "429" } }) })
  assert.equal(out.kind === "failed" && out.statusCode, null)
})

test("a root `error` object on a non-error result is a failure, never data", () => {
  const out = readMcpToolResult({ text: json({ error: { message: "boom", code: "internal" } }) })
  assert.equal(out.kind, "failed")
  if (out.kind === "failed") assert.equal(out.shape, "contract")
})

test("plain-text isError (a protocol-level refusal) is a failed/text outcome, not malformed", () => {
  const out = readMcpToolResult({ isError: true, text: "Input validation error: 'ark' is a required property" })
  assert.deepEqual(out, {
    kind: "failed",
    shape: "text",
    message: "Input validation error: 'ark' is a required property",
    code: null,
    statusCode: null,
    problems: [],
  })
})

test("isError without any text names the failure rather than returning an empty message", () => {
  const out = readMcpToolResult({ isError: true, text: undefined })
  assert.equal(out.kind === "failed" && out.message.length > 0, true)
})

test("no JSON object anywhere on a success is malformed", () => {
  const html = readMcpToolResult({ text: "<html>gateway</html>" })
  assert.equal(html.kind === "malformed" && /not JSON/.test(html.reason), true)
  const none = readMcpToolResult({ text: undefined })
  assert.equal(none.kind === "malformed" && /no text content/.test(none.reason), true)
  assert.equal(readMcpToolResult({ text: "[1,2]" }).kind, "malformed")
})
