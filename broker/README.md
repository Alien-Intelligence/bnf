# BnF Broker

The single egress chokepoint for the BnF traffic of the bnf demo (app metadata resolver + ingest worker). It exists because the BnF partner API meters one credential with per-minute quotas that two independent processes cannot honour without one coordination point. It holds the **ingestion** subscription's key; the agent's MCP path (mcp-bnf, through the platform External-API connectors) is a separate egress on the separate **interface** key and never goes through here.

## What it owns

- **OAuth token** — single-flight client_credentials mint, ~1h bearer, re-minted at expiry − skew. The BnF `KEY`/`SECRET` live ONLY here.
- **Rate governance** — one token bucket per quota of the ingestion subscription (`src/plan.ts`):
  - `global` — our ceiling over every partner API together (the ingestion subscription states per-API quotas and no overall cap);
  - one bucket per partner API, classified by path prefix on the partner host (the version segment is excluded, so `…/1.0.1/…` classifies the same):

    | Bucket | Path prefix | BnF API |
    |---|---|---|
    | `presentation` | `/presentation/iiif/gallica/` | PRESENTATION_IIIF_GALLICA (manifest, ALTO, toc, …) |
    | `image` | `/image/iiif/gallica/` | IMAGE_IIIF_GALLICA |
    | `iiifLegacy` | `/iiif/` | Gallica-IIIF (the legacy combined API) |
    | `catalogue` | `/catalogueservice-cons/` | CATALOGUESERVICE-CONS (catalogue SRU) |
    | `gallicaSru` | `/recherche/sru/gallica/` | SRU_GALLICA |
    | `grapheData` | `/graphe/data/` | GRAPHE_DATA (data.bnf SPARQL) |
    | `datePeriodique` | `/date/periodique/gallica/` | DATE_PERIODIQUE |
    | `documentTdm` | `/document/tdm/gallica/` | DOCUMENT_TDM |

  - `manifest` — our ceiling on IIIF manifests (`…/presentation/vN/…/manifest.json`, on the new and the legacy API alike). On the Presentation API, manifests count against the presentation quota; the per-IP 40/min was the legacy API's. The manifest is the one Presentation resource BnF computes per call, so we cap it;
  - `external` — politeness for the ungated `oai`/`catalogue`/`data` hosts; not a BnF quota.
- **Acquire** — a request takes `[manifest?] + api + global`, most specific first, under ONE wait budget (`BNF_ACQUIRE_MAX_WAIT_MS`, measured from its arrival). If any bucket cannot grant within it, the request is shed with a 429 and the tokens it already took are refunded (nothing was sent for them).
- **Unknown partner paths are refused** — a partner-host path outside the eight prefixes gets 403 `unclassified partner-API path: <path>`, logged with note `unclassified`. It is never charged to a guessed bucket, and never sent on `global` alone (it could breach a quota we do not model). A new BnF API is a new row in `PARTNER_API_PREFIXES` plus its rates.
- **429 backoff** — parses `Retry-After` (else the next clock-minute boundary), freezes the request's most specific bucket (`manifest`, else the API bucket) — **never `global`**: BnF does not say which quota tripped, and a global freeze on one API's 429 would stall all of them — and mirrors the 429 to the caller.

## Contract

```
POST /fetch     {"url": "https://openapiproext.bnf.fr/presentation/iiif/gallica/1.0.0/...", "accept": "application/xml"}
                -> upstream status + body, verbatim (content-type preserved)
                   403 for a non-*.bnf.fr host or an unclassified partner path; 429 when shed
GET  /health    -> {"ok": true}
GET  /calls.csv -> one row per /fetch outcome; ?reset=1 clears the buffer after returning it
```

Only `*.bnf.fr` upstreams are accepted (SSRF guard). Partner-API hosts get a Bearer token; ungated hosts use the politeness bucket and no auth.

`calls.csv` columns: `timestamp_iso,epoch_ms,host,path,status,bucket,authed,wait_ms,fetch_ms,retry_after,note,acquired,shed_by`. `bucket` is the most specific bucket of the request (`manifest`, else the API bucket, else `external`; empty for `unclassified`). `acquired` is the plan joined with `+` (`manifest+presentation+global`). `shed_by` names the bucket that shed a `shed` row. `note` is one of `ok`, `shed`, `freeze` (a real BnF 429), `freeze_403`, `remint`, `upstream_error`, `truncated_upstream`, `unclassified`. The last two columns were appended, so every earlier column keeps its index.

## Configuration

Every bucket's rate is **required**, carried by ONE variable, `BNF_RATES`: a JSON object `{"<bucket>": {"rpm": n, "burst": n}, …}` with exactly the buckets `global`, `manifest`, `external`, `presentation`, `image`, `iiifLegacy`, `catalogue`, `gallicaSru`, `grapheData`, `datePeriodique`, `documentTdm` (see `.env.example`). A missing, unknown or non-integer bucket or field stops the broker at boot, naming every problem: a rate is a BnF quota decision, never a code default, and a new image booted with an old ConfigMap fails loudly instead of running on guesses. The chart renders it from `broker.config.rates`, and the worker derives its gates from the same object (worker-v2 `config.ts` `gateRates`). `BNF_CLIENT_KEY` / `BNF_CLIENT_SECRET` are required too. Timeouts and sizes keep documented defaults (`src/config.ts`).

In the chart the rates live in ONE place, `broker.config.rates.<bucket>.{quota,rpm,burst}` in `helm/bnf-demo-chart/values.yaml`; the worker's own gates render from the same keys.

**The margin rule.** BnF counts fixed clock-minute windows, and a token bucket can emit `rpm + burst` inside one, so the invariant is `rpm + burst ≤ quota`; the chart fails the render when it does not hold. The values follow `rpm = floor(0.95 × quota)`, `burst = max(1, floor(0.02 × quota))`, which absorbs the traffic the buckets share between the worker and the app resolver.

## Security posture

`POST /fetch` and `GET /calls.csv` have **no authentication of their own** — the broker trusts the cluster network (any pod that can reach `:8792` can fetch through it or read the call log). This is accepted for the demo deployment: the broker is not exposed outside the cluster, and the real secret it protects (the BnF `KEY`/`SECRET`) never leaves it. Flagged for ISO 27001 work (F22, `ai-memories/tech/repos/bnf/ingest-hardening`) — a production posture would put a shared bearer token or mTLS between the worker/app and the broker instead of relying on network placement alone.

## Run

```bash
cp .env.example .env   # fill BNF_CLIENT_KEY / BNF_CLIENT_SECRET; the rates are pre-filled
npm install
npm start              # tsx src/server.ts  ->  :8792; the startup line lists every bucket's rpm/burst
```

Clients (app `lib/bnf/broker-client.ts`, worker `worker-v2/src/bnf/broker-client.ts`) point at it via `BNF_BROKER_URL`.

## Feeding the buckets (worker side)

The broker is the rate **authority**; worker-v2 mirrors its rates with in-process gates so it does not offer far more than the broker grants (every shed is a wasted round trip). Its ALTO fetch stage is gated by `presentation ∧ bulk ∧ global`, its image fetch stage by `image ∧ bulk ∧ global`, its manifest fetches by its manifest share `∧ presentation ∧ global`. Bulk is global minus the manifest, catalogue and graphe rpm, so a large ingest's fetches always leave global room for its own metadata lookups; the worker's manifest share is 75 % of the manifest bucket, the rest being the app's (0.19.1, after the 2026-10-06 starvation). The app's 25 % now serves only the manifest fetches of corpus add's hybrid resolver (rule 4: text-like documents OAI does not mark "mode texte"); all other corpus-add metadata goes through OAI on the `external` bucket. Each fetch stage's concurrency is sized `permits ≈ rpm × latency_s / 60` with headroom (`BNF_ALTO_FETCH_CONCURRENCY`, `BNF_IMAGE_FETCH_CONCURRENCY`); see `worker-v2/RUN.md`.

## Retry-After

The broker tells callers how long to back off.

- An upstream `Retry-After` is forwarded verbatim on the response, whatever its status (delta-seconds, an HTTP-date, or BnF's French-localized date). Parsing it is the client's job.
- When the broker sheds a request itself (a bucket of the plan cannot grant a token within `BNF_ACQUIRE_MAX_WAIT_MS`, or is frozen by an earlier 429/403), the 429 carries `Retry-After` in whole seconds: the time until that bucket can serve a token (refill deficit or remaining freeze), rounded up, never below 1.
- No header when the upstream sent none and the request was not shed.

## Logs

Every non-2xx upstream outcome of `POST /fetch` emits exactly one `upstream_error` JSON line on stdout (the same `{level, event, ...}` shape as worker-v2); a 2xx emits none. A SigNoz alert counts `event=upstream_error AND upstream_status=429` for the BnF 429 rate.

```json
{"level":"error","event":"upstream_error","ts":"2026-12-17T14:53:31.167Z","outcome":"http_status","upstream_status":429,"bucket":"external","upstream_host":"gallica.bnf.fr","latency_ms":45,"retried":false}
```

- `outcome`: `http_status` (non-2xx answer), `timeout` (no answer within `BNF_UPSTREAM_TIMEOUT_MS`), `network_error` (no HTTP response), `token_error` (OAuth mint failed, nothing sent), `truncated_body` (body shorter than the declared content-length), `body_error` (body read failed).
- `upstream_status`: the HTTP status, or `0` when no response arrived. `error_kind` (error class or network code, never the message) is added on transport failures.
- `bucket`: the route's most specific bucket; `retried`: true after a 401 → fresh token → one retry (the line describes the retry's outcome); `latency_ms`: upstream time, excluding the bucket wait.
- `level` is `error` for 429, 5xx and transport failures, `warn` for other non-2xx statuses.
- A request the broker sheds itself (a bucket is empty or frozen; nothing is sent upstream) emits one `shed` line, a separate event so the upstream-429 alert stays upstream-only. It also stays in `/calls.csv` as note `shed`.

```json
{"level":"warn","event":"shed","ts":"2026-12-17T15:15:06.857Z","bucket":"external","shed_by":"external","retry_after_ms":120000}
```

  `bucket`: the route's most specific bucket; `shed_by`: the bucket of the plan that refused (can be `global`); `retry_after_ms`: the `Retry-After` the broker answered with (whole seconds, at least 1 s, in ms).
- Operational events, all JSON on stdout, no plain-text console output: `listening` (port, `api_host`, `caps_rpm_burst`), `token_remint` (a 401 triggered a fresh token and one retry; `bucket`, `upstream_host`), `bucket_frozen` (`reason` `upstream_429` or `upstream_403`, `bucket`, `upstream_host`, `frozen_until` ISO-8601), `unclassified_path` (a partner-API path outside every known API was rejected with 403; `upstream_host`, `path`), `broker_error` (an unexpected failure answered 500; `error_kind` only).
- What is never logged: a query string, userinfo, credential or error message, on any line. Only the host appears, with one exception: `unclassified_path` carries the request's path (no query), because the path is the diagnosis of a client that grew a new endpoint.
- Response bodies of the 5xx the broker generates are fixed strings, never error text: `upstream_unavailable` (502, token or network failure or timeout), `upstream_body_truncated` (502), `broker_error` (500). The cause is in the log line.

## Raising a quota

When BnF raises a quota, it is a values change and a `helm upgrade` — no code change:

1. Edit `broker.config.rates.<bucket>` in `helm/bnf-demo-chart/values.yaml`: set `quota` to the new allowance and `rpm`/`burst` by the margin rule above. The render fails if `rpm + burst > quota`.
2. If the throughput target moves a lot, re-size the worker fetch concurrency (`worker.config.altoFetchConcurrency` / `imageFetchConcurrency`) by the sizing rule.
3. `helm upgrade --install bnf-demo-prod helm/bnf-demo-chart --kube-context platform-prod -n bnf` (broker + worker pods recreate; clients absorb the broker's seconds of `Recreate` downtime as transient retries).
4. **Verify** via the call log (`kubectl exec deploy/bnf-demo-prod-broker -- wget -qO- localhost:8792/calls.csv`): per minute, `ok` on the raised bucket ≈ its rpm while work is pending, `freeze` ≈ 0, and `shed` explained by `shed_by`. Real 429s (`freeze`) mean the new value is above what BnF enforces — lower it.
