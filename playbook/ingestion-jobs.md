# Ingestion Jobs Rule

## Rule

Ingestion is **asynchronous, long-running, and incremental**. The backend MUST
run jobs out-of-process, report progress in four stages, operate on the
corpus **delta** between the last-ingested version and the chosen target, and
remain idempotent under retry. This is a hard client requirement — see
[doc 07](../design/docs/07-ingestion-jobs-and-corpus-delta.md).

## Boundaries

- **This app owns** the job orchestration: submission, queuing, status,
  retries, cancellation, progress reporting, and the bookkeeping of
  `corpus_version` pointers.
- **The cluster team owns** ⛔ the custom fast chunk/embed/index scripts and
  the cluster's write/query APIs. The app **invokes and monitors** those
  scripts through a contract documented below.
- The **embedding model** is fixed per cluster and is **not** an app concern
  to choose. Re-embedding on a model change is a **full re-ingest** —
  triggered by an explicit migration job, not by an everyday corpus edit.

## The job lifecycle

```
queued → running → done
                ↘ failed
                ↘ canceled
```

Stages within `running`:

```
extract → chunk → embed → index → commit
```

`commit` is internal to this app (advance pointers, mark version `ingested`).
These four stages are the **backend/callback contract** (`IngestStage`, the
`progress_cb` vocabulary, `IngestStatusResponse.stages`). They are NOT what the
UI renders any more — see "UX during a long job" below. The worker-v2 live
queue read-model (`ClusterQueueProgress`) superseded the prototype's four-row
bars, and the de-geekified panel narrates a single librarian-facing phase over
that read-model. Keep the two separate: the callback stages are an integration
contract; the UI phase vocabulary (`INGEST_PHASE_KEYS`) is presentation.

## The job submit flow

```ts
// app/api/projects/[id]/ingest/route.ts
export const POST = withAuth(async (req, user, bouncer, ctx) => {
  const { id: projectId } = await ctx.params
  const parsed = await parseBody(req, ingestSubmitSchema)   // { targetVersionSeq?: number }
  if (parsed instanceof Response) return parsed

  const project = await ProjectQueries.get(projectId)
  if (!project) return notFound()
  await bouncer.with(IngestPolicy).authorize("submit", project)

  const job = await IngestService.submit(project, user, parsed)
  return ok<IngestJob>(job)
})
```

`IngestService.submit`:

1. Resolves `target = head` (or the explicitly requested seq).
2. Resolves `base = project.ingestedVersionId ?? null`.
3. Computes the delta: `added = membership(target) - membership(base)`,
   `removed = membership(base) - membership(target)`. For first ingest,
   `added = full membership(target)`.
4. **Deduplication** ✅ — if a job already exists for `(projectId, targetVersionId)` in
   `queued|running` state, returns that job (same `id`, no new row). This is the
   "submit twice = one job" idempotency required by [doc 07](../design/docs/07-ingestion-jobs-and-corpus-delta.md#job-runner-requirements).
5. **No-op short-circuit** ✅ — if `added.length === 0 && removed.length === 0`,
   create a `done` job that just advances `ingestedVersionId` (the
   "advance bookkeeping" case).
6. Inserts the `ingest_job` row with `status = queued`, `stage = null`,
   `added_count`, `removed_count`, `targetVersionId`, `baseVersionId`.
7. Enqueues the job onto the runner.

**Paid OCR is confirmed per document.** The request to the worker always carries
`paidOcrArks`: the ARKs (a subset of `added`) the librarian confirmed the paid-OCR
spend for, empty when none. The worker pays Mistral for a document only when its
ARK is listed, whatever the project's switch says and whatever the document turns
out to be: a document whose metadata was unresolved when the delta was computed is
sent to the worker (it may have text) but is never listed. A retry lists only the
ARKs the source job had confirmed.

The terminal event's `stats.documents` says where each document ended:
`registered: [{ ark, pages }]` (in the index) and `notIndexed: [{ ark, reason }]`
(skipped, with the worker's reason). `Document.indexedAt` is stamped from
`registered`, and from `notIndexed` entries whose reason is permanent
(`not_digitized`, `no_pages`, `page_count_unknown`, `metadata_unavailable`,
`no_ocr_and_not_single_image`). Any other reason (`paid_ocr_not_confirmed`,
`cancelled`, `quota`, anything new) leaves `indexedAt` null and the reason in
`indexError`: the document stays in the next delta. The lists are not stored on
`ingest_job.stats`. A worker that sends no `documents` (older than the field) is
read as before: every added ARK that did not fail is indexed.

## The runner contract

The runner technology is 🔶 (a queue + worker framework, a workflow engine,
or the cluster's own batch system). What the runner **must** provide is the
contract — not the implementation.

```ts
// lib/jobs/runner.ts (the app's view of the runner)
export interface JobRunner {
  enqueue(job: IngestJobSpec): Promise<void>
  cancel(jobId: string): Promise<void>
  // Workers consume jobs and call back into the app via:
  //   POST /internal/ingest/:job_id/progress    { stage, fraction, counters }
  //   POST /internal/ingest/:job_id/result      { chunksWritten, stats, error? }
  // These internal routes are authenticated with a shared secret; not exposed publicly.
}
```

What `IngestJobSpec` carries to the worker:

```ts
type IngestJobSpec = {
  jobId: string
  projectId: string
  targetVersionId: string
  baseVersionId: string | null
  addedArks: string[]
  removedArks: string[]
  callbacks: { progressUrl: string; resultUrl: string; secret: string }
}
```

The worker then invokes the cluster's custom ingest script with that input
and posts progress / final result back over the callback URLs.

## The cluster ingest script contract ⛔

This is the contract the cluster team implements:

```
run_ingest(
  project_id, index, added_docs[], removed_arks[], progress_cb
) -> { chunks_written, stats }

added_docs[i] = { ark, text | text_ref, folio_map, metadata }
progress_cb(stage, fraction, counters)
```

Rules the app enforces around this contract:

- The script is invoked **once per job** and runs to completion (or failure).
- Stages it must emit, in order: `"extract"`, `"chunk"`, `"embed"`, `"index"`.
- Each `progress_cb` call reaches the app within ~10s of a meaningful state
  change. The app's `IngestJob.progress` is updated; the SSE / poll endpoint
  surfaces it.
- The script **must preserve folio** as chunk metadata. This is what makes
  `rag.query` carry a citable folio (see [citations.md](citations.md)).
- The script may report per-doc failures inside `stats.docErrors[]`; the job
  as a whole succeeds as long as the script returns. The app does **not**
  fail a whole job on a single OCR failure — that's documented in
  [doc 07 § Job runner requirements](../design/docs/07-ingestion-jobs-and-corpus-delta.md#job-runner-requirements).

## Idempotency and resumability

- **Job dedupe by `(project_id, target_version_id)`** — only one job per
  target version may be in flight. A retry that hits this guard returns the
  existing job. (Implementation 🔶: a partial unique index on `ingest_job`
  filtered to `status IN ('queued','running')`.)
- **Chunk-level idempotency** — the cluster script writes vectors keyed by
  `(project_id, ark, folio, chunk_hash)`; re-running on the same docs
  upserts. The app does not need to track chunk-level state itself.
- **Removed-ARK tombstones** — the script issues delete-by-ARK to the index
  for each `removedArks` entry. The app does not retain "ghost" vectors.

## The commit step

Only `IngestService.commit(job, results)` advances `project.ingestedVersionId`.
See the example in [corpus-versioning.md](corpus-versioning.md). The commit
is a single Prisma transaction so the three writes (job done, version
ingested, project pointer) happen atomically.

## Cancellation

`POST /api/ingest/:job_id/cancel` flips the job to `canceled` and calls
`runner.cancel(jobId)`. The cluster script must observe its own cancellation
signal and stop within ~30s 🔶. Partial writes are tolerated:

- Vectors written for the canceled job's `addedArks` may remain in the index,
  and **`rag_query` / `rag_keyword_search` / `rag_get_text` DO return them**:
  the cluster has no notion of a corpus version (see "RAG reads are not
  version-scoped" below). A future job for a superset target treats them as
  already-written (chunk idempotency).
- The next successful job reconciles: chunks for ARKs still in the corpus
  remain; the index is left consistent.

### What the worker does on a cancel

`POST /ingest/:id/cancel` on the worker (`:id` = run id, else app job id) answers
`200 { runId, state: "cancelled" }` (also when already cancelled),
`200 { runId, state: "finished", terminalDelivery }` (the result was already
emitted or abandoned: the run is untouched) or `404 { state: "unknown" }`.
"Cancelled" means `ingest_run.cancelled_at` is committed: every stage checks it
(through the doc row) at the start of a delivery, after its rate-gate wait and
immediately before each paid or irreversible call, and drops the doc with skip
reason `cancelled`. Calls already sent to a provider finish and are paid. A
doc that was being described leaves no `pages` artifact (that key is shared by
every project). A cancelled doc leaves `skipped` only for `done`. Rule: a new
stage that makes a paid or irreversible call calls `ctx.isCancelled()` right
before it.

## Progress reporting

The UI consumes progress in one of two ways:

- **SSE** (🔶 preferred) — `GET /api/ingest/:job_id/stream` returns
  `text/event-stream` with the same shape as the JSON poll response on each
  meaningful update. Same disconnect/resume tolerance as agent streams.
- **Poll** — `GET /api/ingest/:job_id` returns a snapshot. The client polls
  every `INGEST_POLL_INTERVAL_MS` (see [constants.md](constants.md)) while
  `status ∈ {queued, running}` and stops on a terminal state.

The poll response shape ✅:

```ts
// models/ingest/types.ts
export type IngestStatusResponse = {
  status: IngestStatus
  stage: IngestStage | null
  progress: number          // 0..1 overall
  addedCount: number
  removedCount: number
  chunksWritten: number
  etaSeconds: number | null
  stages: {
    key: IngestStage
    status: "pending" | "running" | "done" | "failed"
    fraction: number
  }[]
  error: string | null
}
```

The `stages[]` array always has four entries in fixed order (extract, chunk,
embed, index). This is the poll-response contract; it is not rendered directly
(the panel reads the richer `ClusterQueueProgress` queue read-model instead). A
stage not yet started is `{ status: "pending", fraction: 0 }`.

## UX during a long job — "come back later"

The Ingérer step is **one component**, `CardIngestPanel`
(`components/cards/ingest/panel.tsx`), with six modes derived from the active
job + delta preview (`deriveMode`): `empty`, `pending`, `uptodate`, `running`,
`done`, `failed`. It answers three librarian questions in plain French — what is
already consultable, what this action will do, what is happening now — and hides
engineering vocabulary behind two disclosures. Do NOT reintroduce the old
`summary` / `queue-status` / `come-back-later` / `completion` / `retry-failed`
cards; those states are modes of this panel.

While `mode = running`, the panel shows:
- **One narrated phase** (from `INGEST_PHASE_KEYS`, mapped off the live queue
  read-model by `currentPhaseIndex`) with a single progress bar + ETA — NOT the
  four backend stages, and NOT the raw per-bucket telemetry.
- A reassurance banner — "Le traitement continue côté serveur…".
- A collapsed **"Détails"** accordion holding the full live per-queue telemetry
  (`CardIngestQueueDetail`) for debugging/operators — demoted, not deleted.

`done` / `failed` are notice modes of the same panel; the primary CTA hands off
to Research (`ROUTES.rechercher(projectId)`) or retries the failed documents.
Raw operator counters (delta, excluded split, processed) live behind a
collapsed **"Détails techniques"** disclosure; paid OCR behind **"Options
avancées"**. See `playbook/ui-states.md` §Ingestion.

## One active ingest per project (🔶 recommended)

Serialize ingests per project so `ingestedVersionId` advances monotonically.
Enforced via a unique index:

```prisma
@@unique([projectId, status], name: "one_active_per_project",
         map: "ingest_job_one_active_per_project_uidx",
         where: { status: { in: ["queued", "running"] } })
```

(In Prisma SQL: a partial unique index. The app fails fast with a clear
error rather than queuing two parallel jobs.)

## Model-change re-ingest

Changing the embedding model is **not** a delta. It is a separate operation:

```ts
// IngestService.fullReingest(project, newModelTag)
```

Which: creates a new "model migration" job that targets `head` with
`base = null` (treating every doc as new), invokes a special script flag
`--reembed-only`, and on success swings `ingestedVersionId` once the new
embeddings replace the old. Until then the RAG tools read whatever the
dataset holds at that moment — old and new entries alike (see below) 🔶. This is a documented, manually-triggered path — not something
agents or normal users do.

## RAG reads are not version-scoped (known gap) ⛔

The contract the code actually has — not the one this playbook used to state:

- The data cluster has **no notion of a corpus version**. Chunks and entries
  carry no version field (worker-v2 `IndexChunkMetadata`, entry metadata) and
  no mcp-datacluster tool filters by one. A RAG read therefore sees the
  project dataset's **current** entries: the committed ingestion's, plus any
  entry an in-flight (or canceled) ingest has already written, minus any it
  has already tombstoned.
- `ClusterRagClient` requests carry no `ingestedVersionId`; they do not
  pretend to scope (lib/cluster/rag.ts header).
- **Mitigation the tools apply:** every rag tool and every note write first
  requires the corpus project to HAVE a committed ingestion
  (`resolveIngestedCorpus`, lib/agent/tools/ingestion-guard.ts). That keeps
  the agent off a never-ingested corpus; it does not hide a half-written
  re-ingest.
- **Gap:** while an ingest is running (or after a cancel), research answers
  and quote checks may read documents that are not in `ingestedVersionId`.
  Closing it needs a cluster capability (a version or ingest-job tag on
  entries and a filter on it), tracked as a ticket — see Track C's
  implementation log, "Known gap: version-scoped RAG reads".

## Forbidden patterns

```ts
// ❌ Inline OCR/chunk/embed in a route handler
const text = await tesseract(ark)
const chunks = chunk(text)
const vectors = await embed(chunks)
// → never; this is a multi-hour job, not a request

// ❌ Synchronous wait on a job from a route handler
const job = await IngestService.submit(...)
while (job.status === "running") { await sleep(...); job = ... }
return ok(job)
// → return the job_id; the client polls or subscribes

// ❌ Mutating ingestedVersionId from anywhere other than commit()
await prisma.project.update({ data: { ingestedVersionId: ... } })

// ❌ Letting a single bad document fail the whole job
if (oneOcrFailed) throw new Error("ingest failed")
// → record in stats.docErrors[], continue

// ❌ Claiming a RAG read is scoped to ingestedVersionId (or passing the id as
//    if the cluster honoured it) — it cannot be; see "RAG reads are not
//    version-scoped". Gate on a committed ingestion with resolveIngestedCorpus.
```

## Relation to other rules

- [corpus-versioning.md](corpus-versioning.md): defines `head` /
  `ingestedVersionId` invariants and `advanceVersion()`. Ingest never creates
  versions — it only consumes them and moves the ingested pointer.
- [mcp-client.md](mcp-client.md): on re-resolve of upstream metadata changes,
  treat the change as remove+add of that ARK in the next delta.
- [agent-streaming.md](agent-streaming.md): the `ingest.submit` agent tool
  emits an `ingest_event` SSE so the chat shows "Ingestion lancée" and a CTA
  to open Ingérer. `ingest.status` is exposed but rarely used by the agent —
  the user watches the dedicated page.
- [ui-states.md](ui-states.md): the four-stage pipeline is its own visual
  model, not the generic loading/empty/error pattern.
