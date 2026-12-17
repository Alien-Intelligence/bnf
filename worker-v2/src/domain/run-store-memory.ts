/**
 * In-memory RunStore for unit tests — single-threaded JS makes the conditional
 * latch trivially atomic. Same contract as PgRunStore so the ingress, the
 * completion monitor, and the emitter are impl-agnostic.
 */
import type { DocSeed, DocStateStore } from "./doc-state.js";
import type { CancelOutcome, IngestRun, IngestRunInput, RunStore } from "./run.js";

export class MemoryRunStore implements RunStore {
  private readonly runs = new Map<string, IngestRun>();

  /** `docs`: where `open` seeds the doc rows (the pg twin writes them itself, in its transaction). */
  constructor(private readonly docs?: Pick<DocStateStore, "upsertDocs">) {}

  async open(input: IngestRunInput, docs: DocSeed[]): Promise<{ run: IngestRun; created: boolean }> {
    const existing = await this.getByAppJobId(input.appJobId);
    if (existing) return { run: existing, created: false };
    if (docs.length > 0 && !this.docs) {
      throw new Error("MemoryRunStore.open: construct it with the DocStateStore to seed docs into");
    }
    await this.create(input);
    await this.docs?.upsertDocs(docs);
    return { run: (await this.get(input.runId)) as IngestRun, created: true };
  }

  async create(input: IngestRunInput): Promise<void> {
    if (this.runs.has(input.runId)) return; // idempotent on runId
    this.runs.set(input.runId, {
      ...input,
      terminalEmitted: false,
      canceled: false,
      cancelledAt: null,
      terminalAbandoned: false,
      terminalPostFailures: 0,
    });
  }

  async get(runId: string): Promise<IngestRun | null> {
    const r = this.runs.get(runId);
    return r ? { ...r } : null;
  }

  async getByAppJobId(appJobId: string): Promise<IngestRun | null> {
    // Map insertion order is iteration order in JS — the first match is the
    // oldest, matching the pg implementation's ORDER BY created_at ASC.
    for (const r of this.runs.values()) {
      if (r.appJobId === appJobId) return { ...r };
    }
    return null;
  }

  async listActiveRuns(): Promise<IngestRun[]> {
    // Insertion order == creation order in JS, matching the pg ORDER BY created_at.
    return [...this.runs.values()]
      .filter((r) => !r.terminalEmitted && !r.canceled)
      .map((r) => ({ ...r }));
  }

  async markTerminalEmitted(runId: string): Promise<boolean> {
    const r = this.runs.get(runId);
    if (!r || r.terminalEmitted || r.canceled) return false;
    r.terminalEmitted = true;
    return true;
  }

  async resetTerminalEmitted(runId: string): Promise<void> {
    const r = this.runs.get(runId);
    if (r) r.terminalEmitted = false;
  }

  async cancel(runId: string): Promise<CancelOutcome> {
    const r = this.runs.get(runId);
    if (!r) return "unknown";
    if (r.cancelledAt === null && (r.terminalEmitted || r.terminalAbandoned)) return "finished";
    r.cancelledAt ??= new Date();
    r.canceled = true;
    r.terminalPostFailures = 0;
    return "cancelled";
  }

  async markTerminalAbandoned(runId: string): Promise<void> {
    const r = this.runs.get(runId);
    if (!r) return;
    r.canceled = true;
    r.terminalAbandoned = true;
  }

  async redeliverAbandoned(runId: string): Promise<boolean> {
    const r = this.runs.get(runId);
    if (!r || !r.terminalAbandoned) return false;
    r.terminalAbandoned = false;
    r.canceled = false;
    r.terminalEmitted = false;
    r.terminalPostFailures = 0;
    return true;
  }

  async incrementTerminalPostFailures(runId: string): Promise<number> {
    const r = this.runs.get(runId);
    if (!r) return 0;
    r.terminalPostFailures += 1;
    return r.terminalPostFailures;
  }
}
