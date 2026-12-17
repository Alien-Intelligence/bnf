/**
 * An ungated host answering 403 (the Cloudflare/captcha IP throttle): the
 * broker freezes the politeness bucket and logs exactly one `bucket_frozen`
 * (reason `upstream_403`) plus the `upstream_error` line; the next request is
 * then shed. Own process: the freeze outlives the test that causes it.
 */
import { after, before, beforeEach, test } from "node:test";
import assert from "node:assert/strict";

import { startBroker, type Harness } from "./test-support.js";

const UPSTREAM_ORIGIN = "https://gallica.bnf.fr";
const ISO_TS = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}\.\d{3}Z$/;
const FORBIDDEN_BACKOFF_MS = 60_000;

let h: Harness;

before(async () => {
  h = await startBroker({ BNF_FORBIDDEN_BACKOFF_MS: String(FORBIDDEN_BACKOFF_MS) });
});
after(async () => {
  await h.close();
});
beforeEach(() => {
  h.clearLines();
});

function post(path: string): Promise<Response> {
  return fetch(`${h.baseUrl}/fetch`, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ url: `${UPSTREAM_ORIGIN}${path}?ark=secret-identifier` }),
  });
}

function assertIsoTs(line: Record<string, unknown>): void {
  assert.match(String(line.ts), ISO_TS);
  assert.equal(new Date(String(line.ts)).toISOString(), line.ts);
}

test("an ungated 403 freezes the bucket: one bucket_frozen + one upstream_error, then the next request is shed", async () => {
  h.mock.get(UPSTREAM_ORIGIN).intercept({ path: /^\/x403/, method: "GET" }).reply(403, "captcha");
  const before = Date.now();
  const res = await post("/x403");

  assert.equal(res.status, 403);
  assert.deepEqual(h.lines.map((l) => l.event), ["bucket_frozen", "upstream_error"]);
  const [freeze, failure] = h.lines;
  assert.ok(freeze && failure);

  assert.deepEqual(Object.keys(freeze).sort(), ["bucket", "event", "frozen_until", "level", "reason", "ts", "upstream_host"]);
  assertIsoTs(freeze);
  assert.equal(freeze.level, "warn");
  assert.equal(freeze.reason, "upstream_403");
  assert.equal(freeze.bucket, "external");
  assert.equal(freeze.upstream_host, "gallica.bnf.fr");
  assert.match(String(freeze.frozen_until), ISO_TS);
  const frozenUntil = Date.parse(String(freeze.frozen_until));
  assert.ok(frozenUntil >= before + FORBIDDEN_BACKOFF_MS && frozenUntil <= Date.now() + FORBIDDEN_BACKOFF_MS, "frozen for the configured window");

  assert.deepEqual(Object.keys(failure).sort(), ["bucket", "event", "latency_ms", "level", "outcome", "retried", "ts", "upstream_host", "upstream_status"]);
  assertIsoTs(failure);
  assert.equal(failure.level, "warn"); // a non-429 4xx is warn, 5xx and 429 are error
  assert.equal(failure.outcome, "http_status");
  assert.equal(failure.upstream_status, 403);
  assert.equal(failure.bucket, "external");
  assert.equal(failure.retried, false);
  for (const line of h.lines) assert.ok(!JSON.stringify(line).includes("secret-identifier") && !JSON.stringify(line).includes("x403"), "no path/query in the line");

  // The bucket is frozen: the next request never reaches the (empty) mock.
  h.clearLines();
  const next = await post("/xafter");
  assert.equal(next.status, 429);
  assert.deepEqual(h.lines.map((l) => l.event), ["shed"]);
  assert.equal(h.lines[0]?.shed_by, "external");
  assert.ok(Number(next.headers.get("retry-after")) >= 59);
});
