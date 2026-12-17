/**
 * In-memory DocStateStore for unit tests. Single-threaded JS → folio recording is
 * trivially atomic; idempotency is enforced by keying landed folios in a Set.
 */
import type { DocMeta } from "./types.js";
import type { Lane } from "./queues.js";
import type {
  DocRow,
  DocScope,
  DocSeed,
  DocStateStore,
  DocStatus,
  DroppedPagesDoc,
  RunDocuments,
  FailedDoc,
  FolioRecord,
  FolioTally,
} from "./doc-state.js";
import { NON_TERMINAL_STATUSES, UNSPECIFIED_REASON } from "./doc-state.js";

/** The skip reason of a doc stopped by a user cancel (DocStateStore.cancelDocs). */
const CANCELLED_REASON = "cancelled";

interface Entry extends DocRow {
  folios: Map<number, boolean>; // ordre → ok
}

export class MemoryDocState implements DocStateStore {
  private readonly docs = new Map<string, Entry>();
  /** Runs a user cancel reached (the pg twin reads ingest_run.cancelled_at). */
  private readonly cancelledRuns = new Set<string>();

  async upsertDoc(d: DocSeed): Promise<void> {
    if (this.docs.has(d.docJobId)) return;
    this.docs.set(d.docJobId, {
      docJobId: d.docJobId,
      runId: d.runId ?? null,
      projectId: d.projectId,
      ark: d.ark,
      lane: null,
      status: "queued",
      pagesExpected: null,
      pagesDone: 0,
      pagesFailed: 0,
      meta: null,
      error: null,
      skipReason: null,
      requeues: 0,
      pagesDropped: 0,
      dropReason: null,
      paidOcrConfirmed: d.paidOcrConfirmed ?? null,
      appSubtype: d.subtype ?? null,
      appDocType: d.docType ?? null,
      folios: new Map(),
    });
  }

  async upsertDocs(refs: DocSeed[]): Promise<void> {
    // Trivial loop — the memory store has no round-trip cost to amortize; the
    // batching only matters for the pg implementation.
    for (const ref of refs) await this.upsertDoc(ref);
  }

  private require(docJobId: string): Entry {
    const e = this.docs.get(docJobId);
    if (!e) throw new Error(`doc-state: unknown docJobId ${docJobId}`);
    return e;
  }

  async recordPlan(
    docJobId: string,
    plan: { lane: Lane; pagesExpected: number; meta: DocMeta },
  ): Promise<void> {
    const e = this.require(docJobId);
    if (e.skipReason === CANCELLED_REASON) return;
    e.lane = plan.lane;
    e.pagesExpected = plan.pagesExpected;
    e.meta = plan.meta;
    e.status = "planned";
  }

  async recordFolio(docJobId: string, ordre: number, ok: boolean): Promise<FolioTally> {
    const e = this.require(docJobId);
    if (!e.folios.has(ordre)) e.folios.set(ordre, ok); // idempotent: first write wins
    let done = 0;
    let failed = 0;
    for (const v of e.folios.values()) {
      if (v) done++;
      else failed++;
    }
    e.pagesDone = done;
    e.pagesFailed = failed;
    const expected = e.pagesExpected ?? 0;
    return { expected, done, failed, complete: expected > 0 && done + failed >= expected };
  }

  async setStatus(
    docJobId: string,
    status: DocStatus,
    extra?: { error?: string; skipReason?: string },
  ): Promise<void> {
    const e = this.require(docJobId);
    if (e.skipReason === CANCELLED_REASON && status !== "done") return;
    e.status = status;
    if (extra?.error !== undefined) e.error = extra.error;
    if (status === "done") e.skipReason = null;
    else if (extra?.skipReason !== undefined) e.skipReason = extra.skipReason;
  }

  async cancelDocs(runId: string): Promise<void> {
    this.cancelledRuns.add(runId);
    const nonTerminal = new Set<DocStatus>(NON_TERMINAL_STATUSES);
    for (const e of this.docs.values()) {
      if (e.runId !== runId || !nonTerminal.has(e.status)) continue;
      e.status = "skipped";
      e.skipReason = CANCELLED_REASON;
    }
  }

  async isCancelled(docJobId: string): Promise<boolean> {
    const runId = this.docs.get(docJobId)?.runId;
    return runId !== null && runId !== undefined && this.cancelledRuns.has(runId);
  }

  async claimRoute(
    docJobId: string,
    status: "ready" | "failed",
    extra?: { error?: string; skipReason?: string },
  ): Promise<boolean> {
    const e = this.require(docJobId);
    const preRouted = e.status === "queued" || e.status === "planned" || e.status === "fetching";
    if (!preRouted) return false;
    e.status = status;
    if (extra?.error !== undefined) e.error = extra.error;
    if (extra?.skipReason !== undefined) e.skipReason = extra.skipReason;
    return true;
  }

  async get(docJobId: string): Promise<DocRow | null> {
    const e = this.docs.get(docJobId);
    if (!e) return null;
    const { folios: _folios, ...row } = e;
    return { ...row };
  }

  async listOkFolios(docJobId: string): Promise<number[]> {
    const e = this.docs.get(docJobId);
    if (!e) return [];
    return [...e.folios.entries()].filter(([, ok]) => ok).map(([ordre]) => ordre).sort((a, b) => a - b);
  }

  async listFolios(docJobId: string): Promise<FolioRecord[]> {
    const e = this.docs.get(docJobId);
    if (!e) return [];
    return [...e.folios.entries()]
      .map(([ordre, ok]) => ({ ordre, ok }))
      .sort((a, b) => a.ordre - b.ordre);
  }

  async listNonTerminalDocs(runId: string): Promise<DocRow[]> {
    const nonTerminal = new Set<DocStatus>(NON_TERMINAL_STATUSES);
    return [...this.docs.values()]
      .filter((e) => e.runId === runId && nonTerminal.has(e.status))
      .sort((a, b) => a.ark.localeCompare(b.ark))
      .map(({ folios: _folios, ...row }) => ({ ...row }));
  }

  async incrementRequeues(docJobId: string): Promise<number> {
    const e = this.require(docJobId);
    e.requeues += 1;
    return e.requeues;
  }

  async statusCounts(scope?: DocScope): Promise<Record<DocStatus, number>> {
    const out: Record<DocStatus, number> = {
      queued: 0, planned: 0, fetching: 0, ready: 0, processing: 0,
      done: 0, failed: 0, skipped: 0, excluded: 0,
    };
    for (const e of this.docs.values()) {
      if (scope?.runId !== undefined && e.runId !== scope.runId) continue;
      if (scope?.projectId !== undefined && e.projectId !== scope.projectId) continue;
      out[e.status] += 1;
    }
    return out;
  }

  async listFailedDocs(runId: string): Promise<FailedDoc[]> {
    return [...this.docs.values()]
      .filter((e) => e.runId === runId && e.status === "failed")
      .sort((a, b) => a.ark.localeCompare(b.ark))
      .map((e) => ({ ark: e.ark, lane: e.lane, error: e.error }));
  }

  async recordPageDrops(
    docJobId: string,
    drop: { dropped: number; expected: number; reason: string },
  ): Promise<void> {
    const e = this.require(docJobId);
    e.pagesDropped = Math.min(drop.dropped, drop.expected);
    e.dropReason = drop.reason;
  }

  async listDoneWithDrops(runId: string): Promise<DroppedPagesDoc[]> {
    return [...this.docs.values()]
      .filter((e) => e.runId === runId && e.status === "done" && e.pagesDropped > 0)
      .sort((a, b) => a.ark.localeCompare(b.ark))
      .map((e) => ({
        ark: e.ark,
        lane: e.lane,
        pagesDropped: e.pagesDropped,
        pagesExpected: e.pagesExpected,
        dropReason: e.dropReason,
      }));
  }

  async listRunDocuments(runId: string): Promise<RunDocuments> {
    const own = [...this.docs.values()]
      .filter((e) => e.runId === runId)
      .sort((a, b) => a.ark.localeCompare(b.ark));
    return {
      registered: own
        .filter((e) => e.status === "done")
        .map((e) => ({ ark: e.ark, pages: [...e.folios.values()].filter(Boolean).length })),
      notIndexed: own
        .filter((e) => e.status === "skipped" || e.status === "excluded")
        .map((e) => ({ ark: e.ark, reason: e.skipReason ?? UNSPECIFIED_REASON })),
    };
  }

  async donePageCount(runId: string): Promise<number> {
    let pages = 0;
    for (const e of this.docs.values()) {
      if (e.runId !== runId || e.status !== "done") continue;
      for (const ok of e.folios.values()) if (ok) pages += 1;
    }
    return pages;
  }

  async folioCounts(
    runId: string,
  ): Promise<{ expected: number; done: number; failed: number }> {
    let expected = 0;
    let done = 0;
    let failed = 0;
    for (const e of this.docs.values()) {
      if (e.runId !== runId) continue;
      expected += e.pagesExpected ?? 0;
      for (const ok of e.folios.values()) {
        if (ok) done += 1;
        else failed += 1;
      }
    }
    return { expected, done, failed };
  }

  async docJobIdsForRun(runId: string): Promise<string[]> {
    const ids: string[] = [];
    for (const e of this.docs.values()) {
      if (e.runId === runId) ids.push(e.docJobId);
    }
    return ids;
  }
}
