/**
 * GET /calls.csv: exactly ONE row per POST /fetch, recording the status the
 * caller actually received and the outcome note, whatever path the request
 * took. Own process (the 429 freezes the `external` bucket, so shed is last).
 */
import { after, before, beforeEach, mock as testMock, test } from "node:test";
import assert from "node:assert/strict";
import { setTimeout as sleep } from "node:timers/promises";

import { Response as UndiciResponse } from "undici";

import { startBroker, type Harness } from "./test-support.js";

const UPSTREAM_ORIGIN = "https://gallica.bnf.fr";
const API_ORIGIN = "https://openapiproext.bnf.fr";
const OAUTH_ORIGIN = "https://apimauthproext.bnf.fr";

let h: Harness;

before(async () => {
  h = await startBroker({ BNF_UPSTREAM_TIMEOUT_MS: "100", BNF_TOKEN_FAIL_COOLDOWN_MS: "1" });
});
after(async () => {
  await h.close();
});
beforeEach(async () => {
  await fetch(`${h.baseUrl}/calls.csv?reset=1`);
});

function post(origin: string, path: string): Promise<Response> {
  return fetch(`${h.baseUrl}/fetch`, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ url: `${origin}${path}` }),
  });
}

interface Row {
  status: number;
  note: string;
  bucket: string;
  path: string;
}

/** The data rows of /calls.csv (none of the fields these tests read is quoted). */
async function rows(): Promise<Row[]> {
  const csv = await (await fetch(`${h.baseUrl}/calls.csv?reset=1`)).text();
  return csv
    .trim()
    .split("\n")
    .slice(1)
    .map((l) => {
      const f = l.split(",");
      return { path: String(f[3]), status: Number(f[4]), bucket: String(f[5]), note: String(f[10]) };
    });
}

async function assertOneRow(callerStatus: number, note: string): Promise<void> {
  const got = await rows();
  assert.equal(got.length, 1, `expected exactly one /calls.csv row, got ${JSON.stringify(got)}`);
  assert.equal(got[0]?.status, callerStatus, "the row records the status the caller received");
  assert.equal(got[0]?.note, note);
}

test("2xx: one row, status 200, note ok", async () => {
  h.mock.get(UPSTREAM_ORIGIN).intercept({ path: /^\/ok/, method: "GET" }).reply(200, "fine");
  assert.equal((await post(UPSTREAM_ORIGIN, "/ok")).status, 200);
  await assertOneRow(200, "ok");
});

test("upstream non-2xx: one row with the mirrored status", async () => {
  h.mock.get(UPSTREAM_ORIGIN).intercept({ path: /^\/x500/, method: "GET" }).reply(500, "boom");
  assert.equal((await post(UPSTREAM_ORIGIN, "/x500")).status, 500);
  await assertOneRow(500, "ok");
});

test("timeout: one row, 502 upstream_error", async () => {
  h.mock.get(UPSTREAM_ORIGIN).intercept({ path: /^\/xslow/, method: "GET" }).reply(200, "late").delay(500);
  assert.equal((await post(UPSTREAM_ORIGIN, "/xslow")).status, 502);
  await assertOneRow(502, "upstream_error");
});

test("unclassified partner path: one row, 403 unclassified", async () => {
  assert.equal((await post(API_ORIGIN, "/nothing/known")).status, 403);
  await assertOneRow(403, "unclassified");
});

test("OAuth mint failure: one row, 502 upstream_error", async () => {
  h.mock.get(OAUTH_ORIGIN).intercept({ path: "/oauth2/token", method: "POST" }).reply(500, "no");
  assert.equal((await post(API_ORIGIN, "/graphe/data/thing")).status, 502);
  await assertOneRow(502, "upstream_error");
  await sleep(10); // outlast the mint-failure cooldown
});

test("a truncated upstream body: ONE row, 502 truncated_upstream (not a 200 row plus a 502 row)", async () => {
  h.mock.get(UPSTREAM_ORIGIN).intercept({ path: /^\/xtrunc/, method: "GET" }).reply(200, "short", { headers: { "content-length": "999" } });
  assert.equal((await post(UPSTREAM_ORIGIN, "/xtrunc")).status, 502);
  await assertOneRow(502, "truncated_upstream");
});

test("a body-read failure: ONE row recording the 500 the caller got, not `200 ok`", async () => {
  const failRead = testMock.method(UndiciResponse.prototype, "arrayBuffer", () => Promise.reject(new Error("read failed")));
  try {
    h.mock.get(UPSTREAM_ORIGIN).intercept({ path: /^\/xbody/, method: "GET" }).reply(200, "body");
    assert.equal((await post(UPSTREAM_ORIGIN, "/xbody")).status, 500);
  } finally {
    failRead.mock.restore();
  }
  await assertOneRow(500, "body_error");
});

test("an upstream 429 then a broker shed: one row each, 429 freeze then 429 shed", async () => {
  h.mock.get(UPSTREAM_ORIGIN).intercept({ path: /^\/x429/, method: "GET" }).reply(429, "slow", { headers: { "retry-after": "120" } });
  assert.equal((await post(UPSTREAM_ORIGIN, "/x429")).status, 429);
  await assertOneRow(429, "freeze");

  assert.equal((await post(UPSTREAM_ORIGIN, "/xshed")).status, 429);
  await assertOneRow(429, "shed");
});
