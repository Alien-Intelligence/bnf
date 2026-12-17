/**
 * The `upstream_error` line on the authenticated (partner-API) paths: a failed
 * OAuth mint, and the 401 → fresh token → one retry. Own process (token cache
 * is module state); OAuth endpoint and partner API are undici MockAgent stubs.
 * Order matters: the mint failure runs first, while no token is cached.
 */
import { after, before, beforeEach, test } from "node:test";
import assert from "node:assert/strict";
import { setTimeout as sleep } from "node:timers/promises";
import { createServer as createProbe } from "node:net";
import type { Server } from "node:http";

import { MockAgent, setGlobalDispatcher } from "undici";

const API_ORIGIN = "https://openapiproext.bnf.fr";
const OAUTH_ORIGIN = "https://apimauthproext.bnf.fr";
const API_PATH = "/graphe/data/thing";
const CLIENT_KEY = "client-key-do-not-log";
const CLIENT_SECRET = "client-secret-do-not-log";
const BASIC = Buffer.from(`${CLIENT_KEY}:${CLIENT_SECRET}`).toString("base64");
const MINT_BODY_LEAK = "oauth-error-body-do-not-log";

let mock: MockAgent;
let server: Server;
let baseUrl: string;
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
  process.env.BNF_CLIENT_KEY = CLIENT_KEY;
  process.env.BNF_CLIENT_SECRET = CLIENT_SECRET;
  process.env.BNF_RATES = JSON.stringify(Object.fromEntries(buckets.map((b) => [b, bucket])));
  process.env.BNF_ACQUIRE_MAX_WAIT_MS = "50";
  process.env.BNF_TOKEN_FAIL_COOLDOWN_MS = "1";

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

function mockMint(token: string): void {
  mock
    .get(OAUTH_ORIGIN)
    .intercept({ path: "/oauth2/token", method: "POST" })
    .reply(200, JSON.stringify({ access_token: token, token_type: "Bearer", expires_in: 3600 }), { headers: { "content-type": "application/json" } });
}

function mockApi(status: number, expectBearer?: string): void {
  mock
    .get(API_ORIGIN)
    .intercept({ path: API_PATH, method: "GET", ...(expectBearer === undefined ? {} : { headers: { authorization: `Bearer ${expectBearer}` } }) })
    .reply(status, "body");
}

async function fetchViaBroker(): Promise<Response> {
  return fetch(`${baseUrl}/fetch`, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ url: `${API_ORIGIN}${API_PATH}` }),
  });
}

test("a failed OAuth mint emits one token_error line and leaks no secret", async () => {
  mock.get(OAUTH_ORIGIN).intercept({ path: "/oauth2/token", method: "POST" }).reply(500, MINT_BODY_LEAK);

  const res = await fetchViaBroker();

  assert.equal(res.status, 502);
  const responseBody = await res.text();
  assert.equal(responseBody, "upstream_unavailable");
  for (const secret of [CLIENT_KEY, CLIENT_SECRET, BASIC, MINT_BODY_LEAK]) assert.ok(!responseBody.includes(secret), `response body must not contain ${secret}`);
  assert.equal(upstreamErrors().length, 1, `expected exactly one upstream_error line, got ${JSON.stringify(lines)}`);
  const line = upstreamErrors()[0];
  assert.ok(line);
  assert.equal(line.event, "upstream_error");
  assert.equal(line.outcome, "token_error");
  assert.equal(line.upstream_status, 0);
  assert.equal(line.error_kind, "TokenError");
  assert.deepEqual(Object.keys(line).sort(), ["bucket", "error_kind", "event", "latency_ms", "level", "outcome", "retried", "ts", "upstream_host", "upstream_status"]);
  assert.match(String(line.ts), /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}\.\d{3}Z$/);
  assert.equal(new Date(String(line.ts)).toISOString(), line.ts);
  assert.equal(line.bucket, "grapheData");
  assert.equal(line.upstream_host, "openapiproext.bnf.fr");
  const raw = JSON.stringify(line);
  for (const secret of [CLIENT_KEY, CLIENT_SECRET, BASIC, MINT_BODY_LEAK]) assert.ok(!raw.includes(secret), `line must not contain ${secret}`);
  await sleep(10); // outlast the 1 ms mint-failure cooldown before the next test
});

test("401 → fresh token → retry still failing: exactly one line, retried true", async () => {
  mockMint("token-1");
  mockApi(401, "token-1");
  mockMint("token-2");
  mockApi(500, "token-2");

  const res = await fetchViaBroker();

  assert.equal(res.status, 500);
  assert.equal(upstreamErrors().length, 1, `expected exactly one upstream_error line, got ${JSON.stringify(lines)}`);
  const line = upstreamErrors()[0];
  assert.ok(line);
  assert.equal(line.outcome, "http_status");
  assert.equal(line.upstream_status, 500);
  assert.equal(line.retried, true);
  assert.equal(line.bucket, "grapheData");
});

test("401 → fresh token → retry succeeds: no line", async () => {
  mockApi(401, "token-2"); // token-2 is still cached from the previous test
  mockMint("token-3");
  mockApi(200, "token-3");

  const res = await fetchViaBroker();

  assert.equal(res.status, 200);
  assert.deepEqual(upstreamErrors(), []);
  assert.equal(lines.length, 1);
  const remint = lines[0];
  assert.ok(remint);
  assert.deepEqual(Object.keys(remint).sort(), ["bucket", "event", "level", "ts", "upstream_host"]);
  assert.equal(remint.event, "token_remint");
  assert.equal(remint.level, "warn");
  assert.equal(remint.bucket, "grapheData");
  assert.equal(remint.upstream_host, "openapiproext.bnf.fr");
  assert.match(String(remint.ts), /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}\.\d{3}Z$/);
  assert.ok(!JSON.stringify(remint).includes(API_PATH), "no path in the line");
});

test("a partner-API path outside every known API: 403 and one unclassified_path line carrying the path only", async () => {
  const res = await fetch(`${baseUrl}/fetch`, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ url: `${API_ORIGIN}/nothing/known?token=query-secret-do-not-log` }),
  });

  assert.equal(res.status, 403);
  assert.equal(lines.length, 1, `expected exactly one line, got ${JSON.stringify(lines)}`);
  const line = lines[0];
  assert.ok(line);
  assert.deepEqual(Object.keys(line).sort(), ["event", "level", "path", "ts", "upstream_host"]);
  assert.equal(line.event, "unclassified_path");
  assert.equal(line.level, "error");
  assert.equal(line.path, "/nothing/known");
  assert.equal(line.upstream_host, "openapiproext.bnf.fr");
  assert.ok(!JSON.stringify(line).includes("query-secret-do-not-log"), "no query in the line");
});
