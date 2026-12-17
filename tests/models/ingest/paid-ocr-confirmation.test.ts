// WP08.3 — what the app tells the worker about paid OCR, and what it believes
// the worker's answer means. The worker only pays Mistral for the ARKs the
// request lists in `paidOcrArks` (the ones the librarian confirmed the spend
// for); an unresolved document the worker later turns out to be text-less is
// NOT one of them, whatever the project's paid-OCR switch says.
// DB-backed (fixtures), worker replaced by a stub HTTP server (CLUSTER_MODE=real).
import { test, before, after } from "node:test"
import assert from "node:assert/strict"
import { createServer, type Server } from "node:http"
import type { AddressInfo } from "node:net"
import { prisma } from "@/lib/db"
import type { Project, User } from "@/lib/generated/prisma/client"
import { CorpusService } from "@/models/corpus/service"
import { CorpusQueries } from "@/models/corpus/queries"
import { IngestQueries } from "@/models/ingest/queries"
import { INGEST_STATUS } from "@/models/ingest/schema"
import { IngestService, resolveDocumentOutcomes } from "@/models/ingest/service"
import { clusterProgressEventSchema } from "@/models/ingest/types"
import { createTestUser, createTestProject, deleteTestUser } from "@/lib/testing/fixtures"
import { cleanupProject } from "@/lib/testing/project-cleanup"

let user: User
let project: Project
let stub: Server
let received: Array<Record<string, unknown>> = []
const saved = { mode: process.env.CLUSTER_MODE, url: process.env.WORKER_RUNNER_URL }

const SANS_TEXTE = "ark:/12148/bpt6k9700001" // resolved, digitized, no OCR layer
const UNRESOLVED = "ark:/12148/bpt6k9700002" // digitized, metadata not resolved yet
const REGISTERED = "ark:/12148/bpt6k9700003"
const PERMANENT = "ark:/12148/bpt6k9700004"
const UNCONFIRMED = "ark:/12148/bpt6k9700005"

const fresh = () => prisma.project.findUniqueOrThrow({ where: { id: project.id } })

before(async () => {
  stub = createServer((req, res) => {
    const chunks: Buffer[] = []
    req.on("data", (c: Buffer) => chunks.push(c))
    req.on("end", () => {
      received.push(JSON.parse(Buffer.concat(chunks).toString("utf8")))
      res.writeHead(200, { "content-type": "application/json" })
      res.end(JSON.stringify({ clusterJobId: `stub-${received.length}` }))
    })
  })
  await new Promise<void>((resolve) => stub.listen(0, "127.0.0.1", resolve))
  process.env.CLUSTER_MODE = "real"
  process.env.WORKER_RUNNER_URL = `http://127.0.0.1:${(stub.address() as AddressInfo).port}`

  user = await createTestUser()
  project = await createTestProject(user.id, "paid-ocr-confirmation")
  const base = {
    projectId: project.id,
    source: "gallica",
    docType: "press",
    lang: "fre",
    ocrAvailable: false,
    iiifManifestUrl: "https://gallica.example/iiif/manifest.json",
  }
  await prisma.document.createMany({
    data: [
      { ...base, ark: SANS_TEXTE, resolveStatus: "resolved", pages: 10 },
      { ...base, ark: UNRESOLVED, resolveStatus: "pending" },
      { ...base, ark: REGISTERED, resolveStatus: "resolved", ocrAvailable: true },
      { ...base, ark: PERMANENT, resolveStatus: "resolved", ocrAvailable: true },
      { ...base, ark: UNCONFIRMED, resolveStatus: "resolved", ocrAvailable: true },
    ],
  })
  await CorpusService.addArks(project, user, { arks: [SANS_TEXTE, UNRESOLVED], reason: "fixture" })
})

after(async () => {
  stub.closeAllConnections()
  await new Promise<void>((resolve) => stub.close(() => resolve()))
  if (saved.mode === undefined) delete process.env.CLUSTER_MODE
  else process.env.CLUSTER_MODE = saved.mode
  if (saved.url === undefined) delete process.env.WORKER_RUNNER_URL
  else process.env.WORKER_RUNNER_URL = saved.url
  await cleanupProject(project.id)
  await deleteTestUser(user.id)
})

test("paid OCR switched off: an unresolved document is sent, and paidOcrArks is an empty list", async () => {
  received = []
  await prisma.project.update({ where: { id: project.id }, data: { paidOcrEnabled: false } })
  const outcome = await IngestService.submit(await fresh(), user, {})
  assert.equal(outcome.kind, "job")
  assert.equal(received.length, 1)
  const added = (received[0]!.added as Array<{ ark: string }>).map((d) => d.ark)
  assert.ok(added.includes(UNRESOLVED), "the unresolved document still goes to the worker")
  assert.deepEqual(received[0]!.paidOcrArks, [], "and nothing is confirmed for payment")
})

test("paid OCR confirmed: only the confirmed sans_texte document is listed, not its unresolved twin", async () => {
  received = []
  await prisma.ingestJob.updateMany({ where: { projectId: project.id }, data: { status: INGEST_STATUS.FAILED } })
  await prisma.project.update({ where: { id: project.id }, data: { paidOcrEnabled: true } })
  const outcome = await IngestService.submit(await fresh(), user, { confirmPaidOcr: true })
  assert.equal(outcome.kind, "job")
  assert.equal(received.length, 1)
  const added = (received[0]!.added as Array<{ ark: string }>).map((d) => d.ark)
  assert.ok(added.includes(SANS_TEXTE) && added.includes(UNRESOLVED))
  assert.deepEqual(received[0]!.paidOcrArks, [SANS_TEXTE])
})



async function runningJob(added: string[]) {
  const head = await CorpusQueries.headVersion(project.id)
  return IngestQueries.create({
    projectId: project.id,
    targetVersionId: head.id,
    status: INGEST_STATUS.RUNNING,
    addedCount: added.length,
    removedCount: 0,
    addedArks: added,
    removedArks: [],
    callbackSecret: "s",
  })
}

const docRow = (ark: string) =>
  prisma.document.findUniqueOrThrow({ where: { projectId_ark: { projectId: project.id, ark } } })

test("a done event: registered documents are indexed; paid_ocr_not_confirmed leaves the document out of the index with the reason", async () => {
  const job = await runningJob([REGISTERED, PERMANENT, UNCONFIRMED])
  await prisma.document.updateMany({ where: { projectId: project.id }, data: { indexedAt: null, indexError: null } })
  await IngestService.applyProgress(job, {
    stage: "done",
    chunksWritten: 3,
    stats: {
      total: 3,
      done: 1,
      failed: 0,
      skipped: 2,
      errors: [],
      documents: {
        registered: [{ ark: REGISTERED, pages: 3 }],
        notIndexed: [
          { ark: PERMANENT, reason: "no_ocr_and_not_single_image" },
          { ark: UNCONFIRMED, reason: "paid_ocr_not_confirmed" },
        ],
      },
    },
  })

  assert.notEqual((await docRow(REGISTERED)).indexedAt, null)
  assert.notEqual((await docRow(PERMANENT)).indexedAt, null, "a permanent reason leaves the delta, as before")
  const unconfirmed = await docRow(UNCONFIRMED)
  assert.equal(unconfirmed.indexedAt, null, "an unconfirmed paid-OCR document is not indexed")
  assert.match(String(unconfirmed.indexError), /paid_ocr_not_confirmed/)

  const saved = await IngestQueries.getOrThrow(job.id)
  assert.equal("documents" in (saved.stats as Record<string, unknown>), false, "the per-document lists are not stored on the job")
})

test("a partial run: failures keep their own reason, a left-out document keeps the run's, registered ones are indexed", async () => {
  const job = await runningJob([REGISTERED, PERMANENT, UNCONFIRMED])
  await prisma.document.updateMany({ where: { projectId: project.id }, data: { indexedAt: null, indexError: null } })
  await IngestService.commitPartialFailure(job, {
    chunksWritten: 3,
    stats: {
      total: 3,
      failed: 1,
      errors: [{ ark: PERMANENT, stage: "embed", reason: "embed_failed_after_retries" }],
      documents: {
        registered: [{ ark: REGISTERED, pages: 3 }],
        notIndexed: [{ ark: UNCONFIRMED, reason: "paid_ocr_not_confirmed" }],
      },
    },
  })
  assert.notEqual((await docRow(REGISTERED)).indexedAt, null)
  const failed = await docRow(PERMANENT)
  assert.equal(failed.indexedAt, null)
  assert.equal(failed.indexError, "embed_failed_after_retries")
  const left = await docRow(UNCONFIRMED)
  assert.equal(left.indexedAt, null)
  assert.match(String(left.indexError), /paid_ocr_not_confirmed/)
})

test("a done event from a worker that sends no documents still indexes every added document, as before", async () => {
  const job = await runningJob([REGISTERED, UNCONFIRMED])
  await prisma.document.updateMany({ where: { projectId: project.id }, data: { indexedAt: null, indexError: null } })
  await IngestService.applyProgress(job, { stage: "done", chunksWritten: 1, stats: { total: 2, failed: 0, errors: [] } })
  assert.notEqual((await docRow(REGISTERED)).indexedAt, null)
  assert.notEqual((await docRow(UNCONFIRMED)).indexedAt, null)
})

test("resolveDocumentOutcomes: permanent skips leave the delta, run-level reasons stay in it, strangers and silence are ignored", () => {
  const out = resolveDocumentOutcomes([REGISTERED, PERMANENT, UNCONFIRMED, "ark:/12148/silent"], {
    registered: [{ ark: REGISTERED, pages: 1 }, { ark: "ark:/12148/stranger", pages: 1 }],
    notIndexed: [
      { ark: PERMANENT, reason: "no_pages" },
      { ark: UNCONFIRMED, reason: "cancelled" },
    ],
  })
  assert.deepEqual(out.indexed.sort(), [PERMANENT, REGISTERED].sort())
  assert.deepEqual([...out.leftOut], [[UNCONFIRMED, "cancelled"]])
})

test("the callback schema refuses a malformed stats.documents and accepts an absent one", () => {
  const event = (stats: Record<string, unknown>) => clusterProgressEventSchema.safeParse({ stage: "done", chunksWritten: 0, stats })
  assert.equal(event({ documents: { registered: "x", notIndexed: [] } }).success, false)
  assert.equal(event({ documents: { registered: [], notIndexed: [{ ark: "a" }] } }).success, false)
  assert.equal(event({ documents: { registered: [], notIndexed: [] } }).success, true)
  assert.equal(event({}).success, true)
})
