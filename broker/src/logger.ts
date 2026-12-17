/**
 * Structured logger for the broker — one JSON object per line on stdout, the
 * same shape as worker-v2's logger (`{level, event, ...fields}`) so SigNoz
 * parses broker and worker lines identically. Only `upstreamError` exists
 * today: the line a SigNoz alert counts for the BnF 429 / failure rate.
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

/** Emit exactly one `upstream_error` line. */
export function logUpstreamError(fields: UpstreamErrorFields): void {
  sink(JSON.stringify({ level: levelFor(fields), event: "upstream_error", ts: new Date().toISOString(), ...fields }));
}
