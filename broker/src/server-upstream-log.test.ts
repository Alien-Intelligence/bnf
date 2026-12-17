/**
 * The `upstream_error` log line: exactly one JSON line per non-2xx upstream
 * outcome on POST /fetch, none on a 2xx. Same harness as server.test.ts (own
 * process, upstream replaced by an undici MockAgent). The 429 test is last: it
 * freezes the `external` bucket, so the shed test follows it.
 */
import { after, before, beforeEach, mock as testMock, test } from "node:test";
import assert from "node:assert/strict";
import { createServer as createProbe } from "node:net";
import type { Server } from "node:http";

import { MockAgent, Response as UndiciResponse, setGlobalDispatcher } from "undici";

const UPSTREAM_ORIGIN = "https://gallica.bnf.fr";
const SECRET_QUERY = "ark=secret-identifier&token=abc123";

let mock: MockAgent;
let server: Server;
let baseUrl: string;
const ISO_TS = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}\.\d{3}Z$/;
const UPSTREAM_ERROR_KEYS = ["bucket", "event", "latency_ms", "level", "outcome", "retried", "ts", "upstream_host", "upstream_status"];

/** `ts` is an ISO-8601 UTC instant that round-trips through Date unchanged. */
function assertIsoTs(line: Record<string, unknown>): void {
  assert.equal(typeof line.ts, "string");
  const ts = String(line.ts);
  assert.match(ts, ISO_TS);
  assert.equal(new Date(ts).toISOString(), ts);
}

let lines: Array<Record<string, unknown>> = [];

/** The `upstream_error` lines only: other events (`bucket_frozen`, `token_remint`…) ride alongside. */
function upstreamErrors(): Array<Record<string, unknown>> {
  return lines.filter((l) => l.event === "upstream_error");
}

function freePort(): Promise<number> {
  return new Promise((resolve, reject) => {
    const probe = createProbe();
    probe.once("error", reject);
    probe.listen(0, () => {
      const address = probe.address();
      if (address === null || typeof address === "string") {
        reject(new Error("probe has no TCP address"));
        return;
      }
      probe.close(() => resolve(address.port));
    });
  });
}

before(async () => {
  const port = await freePort();
  const bucket = { rpm: 600, burst: 20 };
  const buckets = ["global", "manifest", "external", "presentation", "image", "iiifLegacy", "catalogue", "gallicaSru", "grapheData", "datePeriodique", "documentTdm"];
  process.env.PORT = String(port);
  process.env.BNF_CLIENT_KEY = "test-key";
  process.env.BNF_CLIENT_SECRET = "test-secret";
  process.env.BNF_RATES = JSON.stringify(Object.fromEntries(buckets.map((b) => [b, bucket])));
  process.env.BNF_ACQUIRE_MAX_WAIT_MS = "50";
  process.env.BNF_UPSTREAM_TIMEOUT_MS = "100";

  mock = new MockAgent();
  mock.disableNetConnect();
  mock.enableNetConnect(/^127\.0\.0\.1(:\d+)?$/);
  setGlobalDispatcher(mock);

  const { useSink } = await import("./logger.js");
  useSink((line) => lines.push(JSON.parse(line) as Record<string, unknown>));
  ({ server } = await import("./server.js"));
  if (!server.listening) await new Promise<void>((resolve) => server.once("listening", resolve));
  await new Promise<void>((resolve) => setImmediate(resolve)); // let the broker's own `listening` line land before the first reset
  baseUrl = `http://127.0.0.1:${port}`;
});

after(async () => {
  await new Promise<void>((resolve, reject) => server.close((e) => (e ? reject(e) : resolve())));
  await mock.close();
});

beforeEach(() => {
  lines = [];
});

async function fetchViaBroker(path: string): Promise<Response> {
  return fetch(`${baseUrl}/fetch`, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ url: `${UPSTREAM_ORIGIN}${path}?${SECRET_QUERY}` }),
  });
}

function only(): Record<string, unknown> {
  assert.equal(upstreamErrors().length, 1, `expected exactly one upstream_error line, got ${JSON.stringify(lines)}`);
  const line = upstreamErrors()[0];
  assert.ok(line);
  assert.equal(line.event, "upstream_error");
  assert.equal(line.upstream_host, "gallica.bnf.fr");
  assert.equal(line.bucket, "external");
  assert.equal(line.retried, false);
  assert.equal(typeof line.latency_ms, "number");
  assertIsoTs(line);
  const expectedKeys = line.error_kind === undefined ? UPSTREAM_ERROR_KEYS : [...UPSTREAM_ERROR_KEYS, "error_kind"].sort();
  assert.deepEqual(Object.keys(line).sort(), expectedKeys);
  const raw = JSON.stringify(line);
  assert.ok(!raw.includes("secret-identifier") && !raw.includes("abc123") && !raw.includes("/x"), "no path/query in the line");
  return line;
}

test("a 2xx emits no line", async () => {
  mock.get(UPSTREAM_ORIGIN).intercept({ path: /^\/ok/, method: "GET" }).reply(200, "fine");
  const res = await fetchViaBroker("/ok");
  assert.equal(res.status, 200);
  assert.deepEqual(lines, []);
});

test("an upstream 500 emits exactly one line carrying the status", async () => {
  mock.get(UPSTREAM_ORIGIN).intercept({ path: /^\/x500/, method: "GET" }).reply(500, "boom");
  const res = await fetchViaBroker("/x500");
  assert.equal(res.status, 500);
  const line = only();
  assert.equal(line.level, "error");
  assert.equal(line.outcome, "http_status");
  assert.equal(line.upstream_status, 500);
});

test("an upstream timeout emits one line with its distinct outcome", async () => {
  mock.get(UPSTREAM_ORIGIN).intercept({ path: /^\/xslow/, method: "GET" }).reply(200, "late").delay(500);
  const res = await fetchViaBroker("/xslow");
  assert.equal(res.status, 502);
  const line = only();
  assert.equal(line.outcome, "timeout");
  assert.equal(line.upstream_status, 0);
  assert.equal(line.error_kind, "TimeoutError");
});

test("a network error emits one line with its distinct outcome", async () => {
  mock.get(UPSTREAM_ORIGIN).intercept({ path: /^\/xnet/, method: "GET" }).replyWithError(new Error("socket hang up"));
  const res = await fetchViaBroker("/xnet");
  assert.equal(res.status, 502);
  const line = only();
  assert.equal(line.outcome, "network_error");
  assert.equal(line.upstream_status, 0);
  assert.ok(!JSON.stringify(line).includes("socket hang up"), "error message is not logged");
});

const LEAKS = ["hunter2", "abc123", "secret-identifier", "xleak", "gallica.bnf.fr/"];

function assertNoLeak(body: string): void {
  for (const leak of LEAKS) assert.ok(!body.includes(leak), `response body must not contain ${leak}: ${body}`);
}

test("a network error whose message holds credentials: 502 body is fixed text", async () => {
  mock
    .get(UPSTREAM_ORIGIN)
    .intercept({ path: /^\/xleak/, method: "GET" })
    .replyWithError(new Error(`connect failed https://user:hunter2@gallica.bnf.fr/xleak?${SECRET_QUERY}`));
  const res = await fetchViaBroker("/xleak");
  assert.equal(res.status, 502);
  assert.equal(await res.text(), "upstream_unavailable");
});

test("a body-read failure whose message holds credentials: 500 body is fixed text, the cause is logged by kind only", async () => {
  // The mock cannot fail a body mid-read, so the read itself is made to throw.
  const failRead = testMock.method(UndiciResponse.prototype, "arrayBuffer", () =>
    Promise.reject(new Error(`read failed https://user:hunter2@gallica.bnf.fr/xleak?${SECRET_QUERY}`)),
  );
  try {
    mock.get(UPSTREAM_ORIGIN).intercept({ path: /^\/xleak2/, method: "GET" }).reply(200, "body");
    const res = await fetchViaBroker("/xleak2");
    assert.equal(res.status, 500);
    assert.equal(await res.text(), "broker_error");
  } finally {
    failRead.mock.restore();
  }
  assert.deepEqual(lines.map((l) => l.event), ["upstream_error", "broker_error"]);
  const line = only();
  assert.equal(line.outcome, "body_error");
  assert.equal(line.upstream_status, 200);
  assert.equal(line.error_kind, "Error");
  assert.deepEqual(Object.keys(line).sort(), ["bucket", "error_kind", "event", "latency_ms", "level", "outcome", "retried", "ts", "upstream_host", "upstream_status"]);
  assertIsoTs(line);
  const brokerError = lines[1];
  assert.ok(brokerError);
  assert.deepEqual(Object.keys(brokerError).sort(), ["error_kind", "event", "level", "ts"]);
  assertIsoTs(brokerError);
  assertNoLeak(JSON.stringify(lines));
});

test("a truncated upstream body: 502 body is fixed text", async () => {
  mock
    .get(UPSTREAM_ORIGIN)
    .intercept({ path: /^\/xtrunc/, method: "GET" })
    .reply(200, "short", { headers: { "content-length": "999" } });
  const res = await fetchViaBroker("/xtrunc");
  assert.equal(res.status, 502);
  assert.equal(await res.text(), "upstream_body_truncated");
  const line = only();
  assert.equal(line.outcome, "truncated_body");
  assert.equal(line.upstream_status, 200);
  assert.equal(line.error_kind, undefined);
});

test("an upstream 429 emits exactly one line, identifiable by status", async () => {
  const consoleWarn = testMock.method(console, "warn");
  const consoleError = testMock.method(console, "error");
  mock.get(UPSTREAM_ORIGIN).intercept({ path: /^\/x429/, method: "GET" }).reply(429, "slow down", { headers: { "retry-after": "120" } });
  const res = await fetchViaBroker("/x429");
  assert.equal(res.status, 429);
  const line = only();
  assert.equal(line.level, "error");
  assert.equal(line.outcome, "http_status");
  assert.equal(line.upstream_status, 429);
  assert.equal(consoleWarn.mock.callCount() + consoleError.mock.callCount(), 0, "no plain-text console line");
  consoleWarn.mock.restore();
  consoleError.mock.restore();

  const frozen = lines.filter((l) => l.event === "bucket_frozen");
  assert.equal(frozen.length, 1);
  const freeze = frozen[0];
  assert.ok(freeze);
  assert.deepEqual(Object.keys(freeze).sort(), ["bucket", "event", "frozen_until", "level", "reason", "ts", "upstream_host"]);
  assertIsoTs(freeze);
  assert.equal(freeze.level, "warn");
  assert.equal(freeze.reason, "upstream_429");
  assert.equal(freeze.bucket, "external");
  assert.equal(freeze.upstream_host, "gallica.bnf.fr");
  assert.match(String(freeze.frozen_until), ISO_TS);
  assert.ok(!JSON.stringify(freeze).includes("x429"), "no path in the line");
});

test("a request the broker sheds itself emits one `shed` line, not an upstream_error", async () => {
  // The 429 above froze `external` for 120 s, beyond the 50 ms acquire budget:
  // this request is refused by the broker and never reaches the (empty) mock.
  const res = await fetchViaBroker("/xshed");

  assert.equal(res.status, 429);
  assert.equal(lines.length, 1, `expected exactly one line, got ${JSON.stringify(lines)}`);
  const line = lines[0];
  assert.ok(line);
  assert.deepEqual(Object.keys(line).sort(), ["bucket", "event", "level", "retry_after_ms", "shed_by", "ts"]);
  assertIsoTs(line);
  assert.equal(line.event, "shed");
  assert.equal(line.level, "warn");
  assert.equal(line.bucket, "external");
  assert.equal(line.shed_by, "external");
  assert.equal(line.retry_after_ms, Number(res.headers.get("retry-after")) * 1000);
  assert.ok(Number(line.retry_after_ms) >= 119_000 && Number(line.retry_after_ms) <= 120_000);
  const raw = JSON.stringify(line);
  assert.ok(!raw.includes("secret-identifier") && !raw.includes("abc123") && !raw.includes("/xshed"), "no path/query in the line");
});
