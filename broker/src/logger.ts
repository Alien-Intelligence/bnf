/**
 * Structured logger for the broker — one JSON object per line on stdout, the
 * same shape as worker-v2's logger (`{level, event, ...fields}`) so SigNoz
 * parses broker and worker lines identically. `upstream_error` is the line a
 * SigNoz alert counts for the BnF 429 / failure rate; `shed` is the broker's
 * own refusal (kept a separate event so that alert stays upstream-only); the
 * rest are operational events (`logEvent`). No line carries a URL query,
 * userinfo, credential or error message.
 *
 * The sink is swappable so tests capture lines instead of writing stdout.
 */

/** How a /fetch ended when it did not end in an upstream 2xx. */
export type UpstreamOutcome =
  /** The upstream answered with a non-2xx HTTP status. */
  | "http_status"
  /** The upstream did not answer within BNF_UPSTREAM_TIMEOUT_MS. */
  | "timeout"
  /** Connection-level failure (DNS, reset, refused, TLS…); no HTTP response. */
  | "network_error"
  /** The OAuth token could not be minted, so nothing was sent. */
  | "token_error"
  /** The body ended short of the declared content-length. */
  | "truncated_body"
  /** The response headers arrived but the body read failed. */
  | "body_error";

/** The fields of one `upstream_error` line. Never carries a URL path, query or credential. */
export interface UpstreamErrorFields {
  outcome: UpstreamOutcome;
  /** The upstream HTTP status; 0 when no response was received (timeout, network, token). */
  upstream_status: number;
  /** The plan's most specific bucket (`plan.label`) — the route the request was charged to. */
  bucket: string;
  /** Upstream `host[:port]` only. */
  upstream_host: string;
  /** ms spent on the upstream attempt(s), excluding the rate-bucket wait. */
  latency_ms: number;
  /** True when the broker re-sent the request (401 → fresh token → one retry). */
  retried: boolean;
  /** Error class / network code for transport failures (never the message: it can echo a URL). */
  error_kind?: string;
}

type Sink = (line: string) => void;

const stdoutSink: Sink = (line) => {
  process.stdout.write(`${line}\n`);
};

let sink: Sink = stdoutSink;

/** Replace the line sink (tests). Returns a function restoring the previous one. */
export function useSink(next: Sink): () => void {
  const previous = sink;
  sink = next;
  return () => {
    sink = previous;
  };
}

/** Level: 429 and 5xx-class/transport failures are `error`; other non-2xx are `warn`. */
function levelFor(f: UpstreamErrorFields): "warn" | "error" {
  return f.outcome === "http_status" && f.upstream_status < 500 && f.upstream_status !== 429 ? "warn" : "error";
}

/** The fields of one `shed` line: a request the broker refused itself, nothing sent upstream. */
export interface ShedFields {
  /** The plan's most specific bucket (`plan.label`) — the route the request was charged to. */
  bucket: string;
  /** The bucket that could not grant a token within the wait budget (may be `global`). */
  shed_by: string;
  /** The `Retry-After` the broker answered with, in ms (whole seconds, at least 1 s). */
  retry_after_ms: number;
}

/** Emit exactly one `shed` line (the broker's own 429). */
export function logShed(fields: ShedFields): void {
  sink(JSON.stringify({ level: "warn", event: "shed", ts: new Date().toISOString(), ...fields }));
}

/** A free-form operational event; `fields` must hold no URL query, credential or error text. */
export function logEvent(level: "info" | "warn" | "error", event: string, fields: Record<string, string | number | boolean>): void {
  sink(JSON.stringify({ level, event, ts: new Date().toISOString(), ...fields }));
}

/** Emit exactly one `upstream_error` line. */
export function logUpstreamError(fields: UpstreamErrorFields): void {
  sink(JSON.stringify({ level: levelFor(fields), event: "upstream_error", ts: new Date().toISOString(), ...fields }));
}
