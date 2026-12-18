-- Worker V2 per-doc state — the one stateful piece of the pipeline (the Monitor's
-- fan-in counter + the doc lifecycle status). Lives in its own schema alongside
-- pg-boss, sharing the bundled Postgres. Applied idempotently at worker startup.
--
-- Folios are a separate table keyed (doc_job_id, ordre) so recording a folio is
-- idempotent (INSERT ON CONFLICT DO NOTHING — first write wins) and a redelivered
-- FolioResult never double-counts. The fan-in tally + fail-ratio are derived from
-- it; citations read the ok folios back in ordre order.

CREATE SCHEMA IF NOT EXISTS sandbox_ingest_v2;

-- One ingest_run per app ingest submission. Holds the app↔worker callback
-- coordinates so the terminal progress event can be HMAC-signed and POSTed back,
-- and groups the run's docs (run_id on the doc rows) so the read-model + the
-- completion detector scope per run rather than per project. `terminal_emitted`
-- is the idempotency latch: exactly one terminal callback per run (claimed by a
-- conditional UPDATE). `canceled` suppresses the terminal callback after an
-- app-side cancel.
CREATE TABLE IF NOT EXISTS sandbox_ingest_v2.ingest_run (
  run_id            text PRIMARY KEY,        -- == clusterJobId returned to the app
  app_job_id        text NOT NULL,           -- the app IngestJob id (1:1 with a run)
  project_id        text NOT NULL,
  callback_url      text NOT NULL,
  callback_secret   text NOT NULL,
  target_version_id text NOT NULL,
  total_docs        integer NOT NULL,
  terminal_emitted  boolean NOT NULL DEFAULT false,
  canceled          boolean NOT NULL DEFAULT false,
  created_at        timestamptz NOT NULL DEFAULT now(),
  updated_at        timestamptz NOT NULL DEFAULT now()
);

-- Looked up by getByAppJobId to make POST /ingest idempotent on appJobId (an
-- app-side retry must find its existing run instead of opening a second one).
CREATE INDEX IF NOT EXISTS ingest_run_app_job_id_idx
  ON sandbox_ingest_v2.ingest_run (app_job_id);

-- terminal_post_failures: consecutive terminal-callback POST failures
-- (TerminalEmitter.emit's catch path, incremented every time). Without this a
-- run whose callback URL is permanently dead gets re-driven by every
-- reconciler sweep forever — log spam, no resolution, while the app-side
-- watchdog independently gives up on its own ~30min ceiling (dead-callback
-- give-up item, ai-memories/tech/repos/bnf/ingest-hardening). Past
-- RECONCILER_MAX_CALLBACK_FAILURES the emitter marks the run canceled instead
-- of incrementing forever.
ALTER TABLE sandbox_ingest_v2.ingest_run
  ADD COLUMN IF NOT EXISTS terminal_post_failures integer NOT NULL DEFAULT 0;

-- terminal_abandoned: the emitter GAVE UP delivering the terminal callback
-- (set with `canceled` at the maxCallbackFailures give-up). A user cancel sets
-- `canceled` only, so this flag — never the failure counter — tells the two
-- apart. The progress read-model reports it as terminalDelivery 'abandoned';
-- POST /ingest/:runId/redeliver clears it (and `canceled`, the counter and the
-- latch) so the reconciler re-sends the result.
ALTER TABLE sandbox_ingest_v2.ingest_run
  ADD COLUMN IF NOT EXISTS terminal_abandoned boolean NOT NULL DEFAULT false;

-- cancelled_at: when a USER cancel stopped the run (POST /ingest/:id/cancel).
-- The stage gate (core/stage.ts) reads it through the doc row: a delivery for a
-- doc of a cancelled run makes no paid call. `canceled` stays set with it, so an
-- overlapping old worker still suppresses the terminal callback. NULL = not
-- cancelled by a user (including every row written before this column).
ALTER TABLE sandbox_ingest_v2.ingest_run
  ADD COLUMN IF NOT EXISTS cancelled_at timestamptz;

-- Backfill for rows given up before the column existed. Only the callback
-- give-up increments terminal_post_failures before setting canceled; a user
-- cancel does not touch the counter. Once redelivered (canceled cleared) or
-- newly given up (flag set) a row never matches again, so this is safe on
-- every boot.
UPDATE sandbox_ingest_v2.ingest_run
   SET terminal_abandoned = true
 WHERE canceled AND NOT terminal_emitted AND terminal_post_failures > 0 AND NOT terminal_abandoned
   AND cancelled_at IS NULL;

CREATE TABLE IF NOT EXISTS sandbox_ingest_v2.document_ingest_job_v2 (
  doc_job_id     text PRIMARY KEY,
  run_id         text,                       -- groups docs by ingest_run (null for seed-CLI docs)
  project_id     text NOT NULL,
  ark            text NOT NULL,
  lane           text,                       -- text | vision | mistral (null until planned)
  status         text NOT NULL DEFAULT 'queued',
  pages_expected integer,
  meta           jsonb,
  error          text,
  skip_reason    text,
  requeues       integer NOT NULL DEFAULT 0,  -- reconciliation re-drives (see the ALTER below)
  created_at     timestamptz NOT NULL DEFAULT now(),
  updated_at     timestamptz NOT NULL DEFAULT now()
);

-- run_id added after the fact for an existing schema (idempotent — the column is
-- in the CREATE above for fresh installs; this covers an already-migrated DB).
ALTER TABLE sandbox_ingest_v2.document_ingest_job_v2
  ADD COLUMN IF NOT EXISTS run_id text;

-- requeues: how many times the reconciliation sweep (live/reconciler.ts) has had
-- to re-drive this doc because its queue job vanished (a pg-boss expiration, a
-- killed pod mid-delivery). The sweep re-enqueues an orphan, but a doc that keeps
-- orphaning without progress is not "unlucky" — it is stuck, and looping forever
-- would hide that. Past the cap it fails terminally with
-- `stranded_after_requeues`, which keeps the RUN able to complete.
ALTER TABLE sandbox_ingest_v2.document_ingest_job_v2
  ADD COLUMN IF NOT EXISTS requeues integer NOT NULL DEFAULT 0;

-- pages_dropped/drop_reason (F13, ai-memories/tech/repos/bnf/ingest-hardening):
-- a doc can finish `done` with ≥1 surviving OCR page while some of its pages
-- were discarded as unusable (hallucinated or blank) — "partial by design", per
-- Leo, no abort threshold. Before this, that loss had NO record anywhere: the
-- doc counted as a clean success and the RAG entry was silently hollow (the
-- 2026-08-11 incident's 32 "done" Nice-Matin docs, mostly missing 5/6 pages).
-- Set by DocStateStore.recordPageDrops; surfaced to the app via the terminal
-- event's warning channel (buildTerminalEvent), never as a doc failure.
ALTER TABLE sandbox_ingest_v2.document_ingest_job_v2
  ADD COLUMN IF NOT EXISTS pages_dropped integer NOT NULL DEFAULT 0;
ALTER TABLE sandbox_ingest_v2.document_ingest_job_v2
  ADD COLUMN IF NOT EXISTS drop_reason text;

-- Paid-OCR confirmation and the app's own typing of the doc (WP08.3). Nullable
-- and additive: NULL = a row opened before these existed, read as "not
-- confirmed" (nothing is paid for it) and "no app typing". paid_ocr_confirmed is
-- the app's per-doc consent to the Mistral spend (the ARK was in the request's
-- paidOcrArks); app_subtype / app_doc_type are what the ingress put on the
-- queued DocRef, kept on the row so a sweep re-seed does not lose them.
ALTER TABLE sandbox_ingest_v2.document_ingest_job_v2
  ADD COLUMN IF NOT EXISTS paid_ocr_confirmed boolean;
ALTER TABLE sandbox_ingest_v2.document_ingest_job_v2
  ADD COLUMN IF NOT EXISTS app_subtype text;
ALTER TABLE sandbox_ingest_v2.document_ingest_job_v2
  ADD COLUMN IF NOT EXISTS app_doc_type text;

CREATE INDEX IF NOT EXISTS document_ingest_job_v2_project_status_idx
  ON sandbox_ingest_v2.document_ingest_job_v2 (project_id, status);

CREATE INDEX IF NOT EXISTS document_ingest_job_v2_run_status_idx
  ON sandbox_ingest_v2.document_ingest_job_v2 (run_id, status);

CREATE TABLE IF NOT EXISTS sandbox_ingest_v2.document_folio_v2 (
  doc_job_id text NOT NULL
    REFERENCES sandbox_ingest_v2.document_ingest_job_v2 (doc_job_id) ON DELETE CASCADE,
  ordre      integer NOT NULL,
  ok         boolean NOT NULL,
  PRIMARY KEY (doc_job_id, ordre)
);

-- One row per ARK whose OCR-quality artifact (keys.ocrQuality) the app asked
-- for through POST /ocr-quality/sync while S3 had no valid one. It is the dedupe
-- for that endpoint (at most one queued build per ARK, however many sweeps ask),
-- the retry ledger (attempts, permanent) and the progress source for
-- `npm run status`. state: queued | done | failed (CHECK below). The endpoint
-- only asks when the artifact is missing or invalid, so a done row it reaches
-- lost its artifact and is re-queued; a transient failure is retried with
-- exponential backoff up to OCR_BACKFILL_MAX_ATTEMPTS; a permanent one never;
-- a queued row that never reported back is re-queued once stale. See
-- domain/ocr-backfill.ts (planRequest), stages/ocr-quality-backfill.ts and
-- live/ocr-quality-sync.ts.
CREATE TABLE IF NOT EXISTS sandbox_ingest_v2.ocr_quality_backfill (
  ark          text PRIMARY KEY,
  state        text NOT NULL,
  error        text,
  permanent    boolean NOT NULL DEFAULT false,
  attempts     integer NOT NULL DEFAULT 0,
  requested_at timestamptz NOT NULL DEFAULT now(),
  updated_at   timestamptz NOT NULL DEFAULT now()
);
-- Tables created by an earlier build of this branch lack the column / CHECK.
ALTER TABLE sandbox_ingest_v2.ocr_quality_backfill
  ADD COLUMN IF NOT EXISTS permanent boolean NOT NULL DEFAULT false;
DO $$
BEGIN
  IF NOT EXISTS (
    SELECT 1 FROM pg_constraint WHERE conname = 'ocr_quality_backfill_state_check'
  ) THEN
    ALTER TABLE sandbox_ingest_v2.ocr_quality_backfill
      ADD CONSTRAINT ocr_quality_backfill_state_check
      CHECK (state IN ('queued', 'done', 'failed'));
  END IF;
END
$$;
-- The delivery start the staleness rule measures from (domain/ocr-backfill.ts),
-- the confirmed queue send of the current claim, and the claim's generation
-- (bumped by every insert/re-open; every mark is guarded on it).
ALTER TABLE sandbox_ingest_v2.ocr_quality_backfill
  ADD COLUMN IF NOT EXISTS started_at timestamptz;
ALTER TABLE sandbox_ingest_v2.ocr_quality_backfill
  ADD COLUMN IF NOT EXISTS sent_at timestamptz;
ALTER TABLE sandbox_ingest_v2.ocr_quality_backfill
  ADD COLUMN IF NOT EXISTS generation integer NOT NULL DEFAULT 0;
-- The row invariants the store relies on, enforced by the database too: a
-- failed row carries its reason (the app is answered with it), and attempts
-- never go negative.
DO $$
BEGIN
  IF NOT EXISTS (
    SELECT 1 FROM pg_constraint WHERE conname = 'ocr_quality_backfill_failed_reason_check'
  ) THEN
    ALTER TABLE sandbox_ingest_v2.ocr_quality_backfill
      ADD CONSTRAINT ocr_quality_backfill_failed_reason_check
      CHECK (state <> 'failed' OR error IS NOT NULL);
  END IF;
  IF NOT EXISTS (
    SELECT 1 FROM pg_constraint WHERE conname = 'ocr_quality_backfill_attempts_check'
  ) THEN
    ALTER TABLE sandbox_ingest_v2.ocr_quality_backfill
      ADD CONSTRAINT ocr_quality_backfill_attempts_check
      CHECK (attempts >= 0);
  END IF;
END
$$;
CREATE INDEX IF NOT EXISTS ocr_quality_backfill_state_idx
  ON sandbox_ingest_v2.ocr_quality_backfill (state);
