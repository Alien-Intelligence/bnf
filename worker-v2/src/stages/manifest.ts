/**
 * Manifest stage — image lanes only (vision + mistral). The scarcest external
 * budget (the broker's manifest ceiling, inside the Presentation quota and the
 * global ceiling), so it is rate-gated and skips the HTTP call when the manifest is
 * already in S3.
 *
 *   ManifestReq → IIIF manifest (S3-cached) → canvas list → record plan
 *     (pagesExpected = canvas count) → fan out N image folio items, each with
 *     its canvas dims (the image size is chosen from them), to the image queue.
 *
 * Like the metadata stage it has side effects (recordPlan, fan-out) so it does not
 * use the base outcome cache; idempotency comes from the explicit manifest S3 skip
 * + downstream fetch/Monitor idempotency. A canvas-less or permanently-failing
 * manifest fails the doc terminally (no retry) — V1's manifest-500 fix made cheap.
 */
import { PipelineStage, type StageDeps } from "../core/stage.js";
import { acquireWithin, RateGateStoppedError } from "../core/rate.js";
import { isCachedManifest } from "../bnf/doc-info.js";
import type { StageContext, StageOutcome } from "../core/types.js";
import { PermanentBnfError } from "../bnf/errors.js";
import type { BnfClient, Manifest } from "../bnf/types.js";
import type { DocStateStore } from "../domain/doc-state.js";
import { keys } from "../domain/keys.js";
import { Q, sendFolios } from "../domain/queues.js";
import type { FolioItem, ManifestReq } from "../domain/types.js";
import type { RateGate } from "../core/types.js";

export interface ManifestOpts {
  /**
   * Max canvases per doc (matches V1 maxImageCanvases / mistral maxPages).
   * MUST equal MetadataStage's own `maxCanvases` (build.ts wires both from the
   * SAME `cfg.maxCanvases`) — both stages read/write the identical blob under
   * keys.manifest(ark), so a mismatched cap would make the cached canvas list's
   * length depend on which stage fetched it first.
   */
  maxCanvases?: number;
}

export class ManifestStage extends PipelineStage<ManifestReq, never> {
  readonly name = "manifest";
  readonly inputQueue = Q.manifest;
  override readonly concurrency = 4;
  // 30s base delay — see PipelineStage.queueRetryDelayMs (core/stage.ts): BnF's
  // manifest quota resets on fixed clock-minute windows, so pg-boss's default 5s
  // ladder just re-hits the still-closed window (F6).
  override readonly queueRetryDelayMs = 30_000;
  // 600s: same worst case as MetadataStage minus the OAI fallback — a cache miss
  // waits on the shared manifest gate (up to a clock-minute window) and
  // then spends up to 135s in the fetch itself.
  override readonly expireInSeconds = 600;

  private readonly maxCanvases: number;

  constructor(
    deps: StageDeps,
    private readonly bnf: BnfClient,
    private readonly docState: DocStateStore,
    /** The shared manifest RateGate — the SAME instance MetadataStage holds.
     *  Deliberately NOT exposed as the base class's `rate`: the base acquires
     *  BEFORE process() runs, which would burn a scarce manifest token on every
     *  delivery — including the (now dominant, post-F2) case where the manifest
     *  is already cached by the metadata stage and no HTTP call happens at all.
     *  Instead the gate is acquired inside process(), only on a cache MISS. */
    private readonly manifestRate: RateGate | undefined,
    opts: ManifestOpts = {},
  ) {
    super(deps);
    this.maxCanvases = opts.maxCanvases ?? 200;
  }

  async process(req: ManifestReq, ctx: StageContext): Promise<StageOutcome<never>> {
    let manifest: Manifest;
    try {
      const cached = await this.blob.getJson<unknown>(keys.manifest(req.ark));
      const usable = cached !== null && isCachedManifest(cached) ? cached : null;
      if (cached !== null && usable === null) {
        // Corrupt: repaired below from BnF (and overwritten).
        ctx.log.warn("manifest_cache_corrupt", { ark: req.ark, key: keys.manifest(req.ark) });
      }
      if (usable !== null) {
        manifest = usable;
      } else {
        // Cache miss — the only path that actually spends BnF quota, so the
        // only path that pays a gate token (see the constructor note).
        if (this.manifestRate) await acquireWithin(this.manifestRate, this.rateWaitMs, ctx.signal);
        manifest = await this.bnf.getManifest(req.ark, this.maxCanvases);
        await this.blob.putJson(keys.manifest(req.ark), manifest);
      }
    } catch (e) {
      // A stopped gate (shutdown) is handed back by the stage base — never a doc failure.
      if (e instanceof RateGateStoppedError) throw e;
      if (e instanceof PermanentBnfError) {
        await this.docState.setStatus(req.docJobId, "failed", {
          error: `manifest_unavailable: ${e.cause}`,
        });
        return { kind: "fail", reason: `manifest_unavailable: ${e.cause}`, terminal: true };
      }
      // Transient: retry while attempts remain. On the LAST attempt, mark the doc
      // failed and terminate — otherwise pg-boss fails the job (e.g. the persistent
      // manifest-500 ARKs) but the doc row would orphan in a non-terminal state and
      // never reconcile in the progress model. (Same last-attempt idiom as fetch.)
      if (ctx.attempt >= this.retry.attempts) {
        const reason = `manifest_unavailable_after_retries: ${e instanceof Error ? e.message : String(e)}`;
        await this.docState.setStatus(req.docJobId, "failed", { error: reason });
        return { kind: "fail", reason, terminal: true };
      }
      throw e;
    }

    const canvases = manifest.canvases.slice(0, this.maxCanvases);
    if (canvases.length === 0) {
      await this.docState.setStatus(req.docJobId, "failed", { error: "manifest_no_canvases" });
      return { kind: "fail", reason: "manifest_no_canvases", terminal: true };
    }

    if (await ctx.isCancelled()) return { kind: "skip", reason: "cancelled" };
    await this.docState.recordPlan(req.docJobId, {
      lane: req.lane,
      pagesExpected: canvases.length,
      meta: req.meta,
    });
    const folios: FolioItem[] = canvases.map((c) => ({
      docJobId: req.docJobId,
      ark: req.ark,
      ordre: c.ordre,
      kind: "image",
      lane: req.lane,
      canvas: { width: c.width, height: c.height },
    }));
    await sendFolios(this.queue, folios);
    ctx.log.info("manifest_fanout", { ark: req.ark, lane: req.lane, folios: canvases.length });
    return { kind: "done" };
  }
}
