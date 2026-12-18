/**
 * HTTP ingress — the app↔worker inbound seam (`POST /ingest`). Validates the
 * app's ClusterIngestRequest, opens an ingest_run (callback coords + target
 * version + app job id), and seeds the run's ARKs into the metadata bucket. The
 * returned runId IS the clusterJobId the app stores and polls.
 *
 * Self-contained on purpose (the dual-undici lesson): v2 re-resolves each doc's
 * metadata itself in the metadata stage, and lane routing, page count and OCR
 * rate stay manifest-authoritative. From the app's `added[]` it takes the ARK
 * plus `subtype` and `docType` (derived app-side from the OAI typedoc), which
 * are trusted for the INDEXED metadata only: they ride on the DocRef into the
 * metadata stage and make no BnF call. `removed[]` is ignored — removal is
 * committed app-side; v2 has no delete path.
 */
import { randomUUID } from "node:crypto";

import type { QueueClient } from "../core/types.js";
import type { RunStore } from "../domain/run.js";
import { Q } from "../domain/queues.js";
import type { DocRef } from "../domain/types.js";

export interface IngressDeps {
  runStore: RunStore;
  queue: QueueClient;
}

/** One `added[]` entry, reduced to what v2 consumes. */
export interface IngestDoc {
  ark: string;
  /** Gallica typedoc subcategory; null when the app has none. */
  subtype: string | null;
  /**
   * The app's document type, already normalized app-side (the boundary funnel,
   * unknown → "other"). Required: the app's ClusterDoc.docType is never null.
   */
  docType: string;
}

/** The fields v2 needs from the app's ClusterIngestRequest. */
export interface ParsedIngestRequest {
  projectId: string;
  targetVersionId: string;
  appJobId: string;
  docs: IngestDoc[];
  /**
   * The ARKs the app confirmed the paid-OCR spend for (a subset of `docs`).
   * Only these may reach Mistral. The empty list is a real answer: nothing is
   * confirmed.
   */
  paidOcrArks: string[];
  /**
   * The request carried no `paidOcrArks` at all (an app older than the field):
   * treated as an empty list — nothing is paid for — and reported by the caller.
   */
  paidOcrListAbsent: boolean;
  callbackUrl: string;
  callbackSecret: string;
}

export interface IngressResult {
  runId: string;
  totalDocs: number;
}

function asString(v: unknown): string | null {
  return typeof v === "string" && v.trim().length > 0 ? v : null;
}

/**
 * A nullable string field of an `added[]` entry: absent or null → null, a
 * non-blank string → itself. Anything else (a non-string, a blank string) is a
 * contract violation, reported by the caller as a 400 rather than coerced.
 */
function nullableString(v: unknown): { ok: true; value: string | null } | { ok: false } {
  if (v === undefined || v === null) return { ok: true, value: null };
  const s = asString(v);
  return s === null ? { ok: false } : { ok: true, value: s };
}

/**
 * `paidOcrArks`: absent → no confirmation at all; otherwise an array of
 * non-blank strings, each of which is one of the request's own `added` ARKs (a
 * confirmation for a doc that is not being ingested is a contract break, not
 * something to ignore).
 */
function parsePaidOcrArks(
  raw: unknown,
  added: ReadonlySet<string>,
): { ok: true; arks: string[] } | { ok: false; error: string } {
  if (raw === undefined) return { ok: true, arks: [] };
  if (!Array.isArray(raw)) return { ok: false, error: "paidOcrArks must be an array of ARKs" };
  const arks: string[] = [];
  for (const [i, v] of raw.entries()) {
    const ark = asString(v);
    if (!ark) return { ok: false, error: `paidOcrArks[${i}] must be a non-blank string` };
    if (!added.has(ark)) return { ok: false, error: `paidOcrArks[${i}] is not in added` };
    arks.push(ark);
  }
  return { ok: true, arks };
}

/**
 * Parse + validate the raw request body into the subset v2 consumes. Returns a
 * discriminated result so the HTTP handler maps a parse failure to a 400 with the
 * specific reason rather than a generic crash. Every required field is checked —
 * no empty defaults (platform CLAUDE_ERROR_PATTERNS §10).
 */
export function parseIngestRequest(
  raw: unknown,
): { ok: true; value: ParsedIngestRequest } | { ok: false; error: string } {
  if (raw === null || typeof raw !== "object") {
    return { ok: false, error: "body must be a JSON object" };
  }
  const b = raw as Record<string, unknown>;

  const projectId = asString(b.projectId);
  if (!projectId) return { ok: false, error: "projectId is required" };
  const targetVersionId = asString(b.targetVersionId);
  if (!targetVersionId) return { ok: false, error: "targetVersionId is required" };
  const appJobId = asString(b.appJobId);
  if (!appJobId) return { ok: false, error: "appJobId is required" };
  const callbackUrl = asString(b.callbackUrl);
  if (!callbackUrl) return { ok: false, error: "callbackUrl is required" };
  const callbackSecret = asString(b.callbackSecret);
  if (!callbackSecret) return { ok: false, error: "callbackSecret is required" };

  if (!Array.isArray(b.added)) return { ok: false, error: "added must be an array" };
  const docs: IngestDoc[] = [];
  for (const [i, entry] of b.added.entries()) {
    const doc = entry && typeof entry === "object" ? (entry as Record<string, unknown>) : null;
    const ark = doc ? asString(doc.ark) : null;
    if (!doc || !ark) return { ok: false, error: `added[${i}].ark is required` };
    const subtype = nullableString(doc.subtype);
    if (!subtype.ok) return { ok: false, error: `added[${i}].subtype must be a non-blank string or null` };
    const docType = asString(doc.docType);
    if (!docType) return { ok: false, error: `added[${i}].docType is required` };
    docs.push({ ark, subtype: subtype.value, docType });
  }

  const paid = parsePaidOcrArks(b.paidOcrArks, new Set(docs.map((d) => d.ark)));
  if (!paid.ok) return paid;

  return {
    ok: true,
    value: {
      projectId,
      targetVersionId,
      appJobId,
      docs,
      paidOcrArks: paid.arks,
      paidOcrListAbsent: b.paidOcrArks === undefined,
      callbackUrl,
      callbackSecret,
    },
  };
}

/**
 * Open a run and seed its docs' ARKs. Creates the ingest_run row first (so the callback
 * coordinates exist before any doc can complete and trigger a terminal emit), then
 * upserts one doc-state row per ARK and fans them onto the metadata bucket.
 *
 * An empty `docs` (a removal-only delta) creates a zero-doc run that completes
 * immediately — the caller emits its terminal event so the app commits the
 * removal. We never short-circuit it away here; the run row must exist for the
 * callback to fire.
 *
 * IDEMPOTENT ON appJobId (audit finding F19): the app is the only caller of
 * `POST /ingest`, and it has its own client-side timeout independent of
 * whether this call actually succeeded. If the app retries after a timeout
 * (or after never receiving our response for any other transport reason), a
 * second POST for the SAME appJobId must NOT open a second run and re-seed
 * the same ARKs a second time — it returns the run already open for that
 * job. This is checked first, before any run is created or any doc is
 * touched.
 */
export async function createRunAndSeed(
  deps: IngressDeps,
  req: ParsedIngestRequest,
): Promise<IngressResult> {
  const runId = randomUUID();
  const confirmed = new Set(req.paidOcrArks);
  const refs: DocRef[] = req.docs.map(({ ark, subtype, docType }) => ({
    projectId: req.projectId,
    docJobId: randomUUID(),
    ark,
    runId,
    subtype,
    docType,
    paidOcrConfirmed: confirmed.has(ark),
  }));

  // ONE atomic write (RunStore.open): the run row and its doc rows, serialized
  // per app job. An existing run for the job is returned as is: nothing is
  // seeded or queued twice. A crash after this commit and before the send is
  // healed by the reconciliation sweep (it re-drives queued docs with no job).
  const { run, created } = await deps.runStore.open(
    {
      runId,
      appJobId: req.appJobId,
      projectId: req.projectId,
      callbackUrl: req.callbackUrl,
      callbackSecret: req.callbackSecret,
      targetVersionId: req.targetVersionId,
      totalDocs: refs.length,
    },
    refs,
  );
  if (!created) return { runId: run.runId, totalDocs: run.totalDocs };

  if (refs.length > 0) await deps.queue.sendMany(Q.metadata, refs);
  return { runId, totalDocs: refs.length };
}
