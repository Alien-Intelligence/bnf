/**
 * Per-doc state — the stateful join the Monitor needs (the rest of the pipeline
 * is stateless). Tracks each doc's lane, expected folio count, and which folios
 * have landed, so the Monitor can decide "doc complete?" and apply the per-doc
 * fail-ratio. Folio recording is **idempotent per (docJobId, ordre)** so a
 * redelivered FolioResult never double-counts.
 *
 * Two implementations (memory for tests, pg for prod) behind one interface.
 */
import type { Lane } from "./queues.js";
import type { DocMeta } from "./types.js";

export type DocStatus =
  | "queued"
  | "planned"
  | "fetching"
  | "ready"
  | "processing"
  | "done"
  | "failed"
  | "skipped"
  | "excluded";

export interface DocRow {
  docJobId: string;
  runId: string | null;
  projectId: string;
  ark: string;
  lane: Lane | null;
  status: DocStatus;
  pagesExpected: number | null;
  pagesDone: number;
  pagesFailed: number;
  meta: DocMeta | null;
  error: string | null;
  skipReason: string | null;
  /** How many times the reconciliation sweep has re-driven this doc (see
   *  `incrementRequeues`); 0 for a doc that has never orphaned. */
  requeues: number;
  /**
   * How many of this doc's OCR pages were discarded as unusable (hallucinated
   * or blank) despite the doc otherwise completing (F13,
   * ai-memories/tech/repos/bnf/ingest-hardening) — 0 for a doc with no drops.
   * Set by `recordPageDrops`, never by `recordFolio` (a dropped OCR page still
   * "landed ok" at the folio-fetch level; this counts a LATER, OCR-stage loss).
   */
  pagesDropped: number;
  /** Short cause description for `pagesDropped` (e.g. "hallucination
   *  détectée"); null while `pagesDropped` is 0. */
  dropReason: string | null;
  /** The app's per-doc consent to the paid-OCR spend. null: the row predates the
   *  column (or the seed carried none) — read as NOT confirmed. */
  paidOcrConfirmed: boolean | null;
  /** The subtype / docType the app sent with the doc (null: none, or the row
   *  predates the columns). Kept so a sweep re-seed rebuilds the same DocRef. */
  appSubtype: string | null;
  appDocType: string | null;
}

/** The non-terminal doc statuses — a doc in one of these still owes the run work. */
export const NON_TERMINAL_STATUSES: readonly DocStatus[] = [
  "queued",
  "planned",
  "fetching",
  "ready",
  "processing",
];

/** One recorded folio outcome (the fan-in rows), ordre-ascending. */
export interface FolioRecord {
  ordre: number;
  ok: boolean;
}

/** One failed doc, for the terminal callback's `errors[]` (ark + lane-as-stage + reason). */
export interface FailedDoc {
  ark: string;
  lane: Lane | null;
  error: string | null;
}

/** Scope for the aggregate read queries — by project, by run, or unscoped. */
export interface DocScope {
  projectId?: string;
  runId?: string;
}

/** A `done` doc that lost pages to the OCR-stage honesty drop (F13) — feeds the
 *  terminal callback's warning channel (buildTerminalEvent). */
export interface DroppedPagesDoc {
  ark: string;
  lane: Lane | null;
  pagesDropped: number;
  pagesExpected: number | null;
  dropReason: string | null;
}

export interface FolioTally {
  expected: number;
  done: number; // folios that landed ok (incl. legitimately-empty)
  failed: number; // folios that exhausted retries / were lost
  complete: boolean; // (done + failed) >= expected
}

/** What seeds a doc row (the fields every ingress and seed-CLI doc has). */
export interface DocSeed {
  docJobId: string;
  projectId: string;
  ark: string;
  runId?: string | null;
  /** What the ingress put on the DocRef (see DocRef). Absent → stored NULL. */
  subtype?: string | null;
  docType?: string | null;
  paidOcrConfirmed?: boolean | null;
}

/** One doc of a finished run that is in the index, with its registered page count. */
export interface RegisteredDoc {
  ark: string;
  pages: number;
}

/** One doc of a finished run that is NOT in the index, and why (its skip reason). */
export interface NotIndexedDoc {
  ark: string;
  reason: string;
}

/** Where every doc of a run ended: the terminal event's `documents`. */
export interface RunDocuments {
  registered: RegisteredDoc[];
  notIndexed: NotIndexedDoc[];
}

/** The reason reported for a skipped doc that has none recorded (never expected). */
export const UNSPECIFIED_REASON = "unspecified";

export interface DocStateStore {
  /** Create/seed a doc row (idempotent on docJobId). `runId` groups the doc into
   *  its ingest_run; null/omitted for seed-CLI docs that have no run. */
  upsertDoc(d: DocSeed): Promise<void>;
  /**
   * Batch-seed doc rows for a run's ARKs in one round trip instead of N
   * sequential `upsertDoc` awaits — seeding hundreds of docs one at a time
   * can straddle the app's client timeout on `POST /ingest` (audit finding
   * F19). Same idempotency contract as `upsertDoc` (a no-op per already-seen
   * docJobId).
   */
  upsertDocs(refs: DocSeed[]): Promise<void>;
  /**
   * A user cancel reached the run: every non-terminal doc of it becomes
   * `skipped` with skip reason `cancelled`. Idempotent. Also remembers the run
   * as cancelled for stores that keep no run table (the memory twin).
   */
  cancelDocs(runId: string): Promise<void>;
  /**
   * Whether the run the doc belongs to was cancelled by a user — the stage
   * gate's question (core/stage.ts), asked at every delivery, so it must be one
   * cheap query. False for a doc without a run (seed-CLI) and for an unknown doc.
   */
  isCancelled(docJobId: string): Promise<boolean>;
  /** Record the plan from the metadata stage: lane, expected folio count, meta.
   *  Ignored for a doc cancelled by `cancelDocs`. */
  recordPlan(
    docJobId: string,
    plan: { lane: Lane; pagesExpected: number; meta: DocMeta },
  ): Promise<void>;
  /**
   * Record one folio outcome (idempotent per ordre). Returns the live tally so the
   * Monitor can decide completeness + fail-ratio.
   */
  recordFolio(docJobId: string, ordre: number, ok: boolean): Promise<FolioTally>;
  /**
   * Set a terminal/intermediate status (+ optional error/skipReason). A doc
   * cancelled by `cancelDocs` leaves that state only for `done` (the entry does
   * exist when an in-flight register finished): any other late write is ignored.
   */
  setStatus(
    docJobId: string,
    status: DocStatus,
    extra?: { error?: string; skipReason?: string },
  ): Promise<void>;
  /**
   * Atomically transition to `status` ONLY if the doc is still pre-routed
   * (queued/planned/fetching). Returns true iff THIS call won the transition —
   * so the Monitor routes a completed doc exactly once even if a folio result is
   * redelivered after completion. Concurrency-safe (a conditional UPDATE in pg).
   */
  claimRoute(
    docJobId: string,
    status: "ready" | "failed",
    extra?: { error?: string; skipReason?: string },
  ): Promise<boolean>;
  get(docJobId: string): Promise<DocRow | null>;
  /** Sorted ordres of folios that landed ok — the doc's usable pages. */
  listOkFolios(docJobId: string): Promise<number[]>;
  /**
   * EVERY recorded folio of a doc (ok and lost), ordre-ascending. The
   * reconciliation sweep needs the lost ones too: a lost folio already reached the
   * Monitor's counter, so re-fetching it would be wasted BnF quota — only the
   * ordres with NO row at all are missing work.
   */
  listFolios(docJobId: string): Promise<FolioRecord[]>;
  /**
   * The run's docs that are still non-terminal (NON_TERMINAL_STATUSES) — the
   * sweep's candidate set. Ordered by ark for stable logs.
   */
  listNonTerminalDocs(runId: string): Promise<DocRow[]>;
  /**
   * Count one reconciliation re-drive of this doc and return the NEW total.
   * Incremented BEFORE the re-enqueue, so a send that itself keeps failing still
   * walks toward the cap instead of looping forever.
   */
  incrementRequeues(docJobId: string): Promise<number>;
  /** Aggregate status counts for the progress read-model, optionally scoped by
   *  project or run (omit the scope for an unscoped global count). */
  statusCounts(scope?: DocScope): Promise<Record<DocStatus, number>>;
  /** The failed docs of a run — feeds the terminal callback's `errors[]`. */
  listFailedDocs(runId: string): Promise<FailedDoc[]>;
  /**
   * Record that `drop.dropped` of a doc's `drop.expected` OCR pages were
   * discarded as unusable (F13) even though the doc has ≥1 surviving page and
   * proceeds. `drop.dropped` is clamped to `drop.expected` defensively.
   * Idempotent-by-overwrite: a redelivered poll simply re-records the same
   * tally. Never fails the doc — that decision belongs to the caller
   * (stages/ocr-poll.ts): zero survivors is a `setStatus(..., "failed")`
   * instead, not a `recordPageDrops` call.
   */
  recordPageDrops(
    docJobId: string,
    drop: { dropped: number; expected: number; reason: string },
  ): Promise<void>;
  /**
   * Docs of a run that finished `done` but lost pages (F13's silent-hollow-RAG
   * fix) — feeds the terminal callback's warning channel (buildTerminalEvent).
   * Ordered by ark for stable logs/output, mirroring `listFailedDocs`.
   */
  listDoneWithDrops(runId: string): Promise<DroppedPagesDoc[]>;
  /**
   * Where each doc of the run ended, for the terminal event: `registered` = the
   * `done` docs with their ok-folio count; `notIndexed` = the `skipped` docs with
   * their skip reason (a skip always has one). Ordered by ark. `failed` docs are
   * not here: they ride `errors[]`.
   */
  listRunDocuments(runId: string): Promise<RunDocuments>;
  /** Total ok folios (registered pages) across the `done` docs of a run — the
   *  terminal callback's display-only `chunksWritten`. */
  donePageCount(runId: string): Promise<number>;
  /**
   * Run-scoped folio tally for the BnF-fetch read-model: `expected` is the sum of
   * pages_expected over the run's planned docs (grows as metadata resolves more
   * docs); `done`/`failed` are landed folios. Unlike the shared pg-boss bucket
   * counts, this is scoped to the run, so a fresh run never inherits stale numbers.
   */
  folioCounts(runId: string): Promise<{ expected: number; done: number; failed: number }>;
  /** The doc_job_ids belonging to a run — used to run-scope the shared pg-boss
   *  bucket counts (every job payload carries its docJobId). */
  docJobIdsForRun(runId: string): Promise<string[]>;
}
