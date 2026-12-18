/**
 * Describe stage — vision lane. The doc's IIIF image folios are all in S3. Run
 * each through the Describer (Holo/Gemini) to produce a textual description per
 * folio, persist the pages, and emit a PreparedDoc to the embedding queue.
 *
 * A folio whose description fails is dropped (not fatal) — same tolerance V1's
 * image path had; the doc proceeds with the folios that did describe. The whole
 * doc fails only if NO folio produced a description.
 */
import { PipelineStage, type StageDeps } from "../core/stage.js";
import type { RateGate, StageContext, StageOutcome } from "../core/types.js";
import { Semaphore } from "../core/semaphore.js";
import type { Describer } from "../ports.js";
import type { DocStateStore } from "../domain/doc-state.js";
import { keys } from "../domain/keys.js";
import { Q } from "../domain/queues.js";
import type { DocReady, PreparedDoc, PreparedPage } from "../domain/types.js";
import { failDoc } from "./doc-fail.js";
import { buildOcrQualityArtifact, isPreparedPages } from "./ocr-quality.js";

export class DescribeStage extends PipelineStage<DocReady, PreparedDoc> {
  readonly name = "describe";
  readonly inputQueue = Q.describe;
  override readonly outputQueue = Q.embed;
  override readonly concurrency: number;
  override readonly rate?: RateGate;
  // 900s — the longest ceiling in the pipeline, and deliberately so: ONE delivery
  // describes EVERY folio of the doc, and each folio call queues behind the shared
  // vision semaphore (DESCRIBE_CALL_CONCURRENCY across all docs). A 40-folio doc
  // arriving while the gate is saturated legitimately takes many minutes.
  override readonly expireInSeconds = 900;

  /** Shared across all concurrently-processing docs: the total number of in-flight
   *  vision calls is capped here, so a single big doc fans its folios out wide
   *  while many docs still share one safe ceiling (OpenRouter rate/DDoS guard). */
  private readonly callGate: Semaphore;

  constructor(
    deps: StageDeps,
    private readonly describer: Describer,
    private readonly docState: DocStateStore,
    rate: RateGate | undefined,
    opts: { concurrency?: number; callConcurrency?: number } = {},
  ) {
    super(deps);
    this.rate = rate;
    this.concurrency = opts.concurrency ?? 4;
    this.callGate = new Semaphore(opts.callConcurrency ?? 24);
  }

  protected override async onExhausted(doc: DocReady, reason: string): Promise<void> {
    await this.docState.setStatus(doc.docJobId, "failed", {
      error: `describe_failed_after_retries: ${reason}`,
    });
  }

  async process(doc: DocReady, ctx: StageContext): Promise<StageOutcome<PreparedDoc>> {
    // Resume from the heavy artifact (the descriptions), NOT the base outcome
    // cache — the latter would replay a prior job's identity on a re-ingest. If
    // the pages are already in S3, skip the (paid/slow) Holo/Gemini calls and emit
    // a PreparedDoc built from THIS message's identity.
    const rawCached = await this.blob.getJson<unknown>(keys.pages(doc.ark));
    if (rawCached !== null && !isPreparedPages(rawCached)) {
      // A corrupt blob is not a resume point: describe again and overwrite it.
      ctx.log.warn("describe_cache_corrupt", { ark: doc.ark, key: keys.pages(doc.ark) });
    }
    const cachedPages = isPreparedPages(rawCached) ? rawCached : null;
    if (cachedPages && cachedPages.length > 0) {
      ctx.log.info("describe_cache_hit", { ark: doc.ark, pages: cachedPages.length });
      // A pre-release doc re-ingested from its cached pages has no artifact
      // yet; the convergence point must build it on this branch too.
      const artifact = await buildOcrQualityArtifact(this.blob, { ark: doc.ark, lane: "vision", pages: cachedPages });
      if (!artifact.ok) return failDoc(this.docState, doc.docJobId, artifact.reason);
      return { kind: "emit", items: [this.prepared(doc, cachedPages)] };
    }

    // Describe folios CONCURRENTLY, bounded by the shared callGate (so a 30-folio
    // doc fans out instead of crawling 1-at-a-time, without exceeding the vision
    // provider's safe concurrency). A failed folio is dropped (null), not fatal.
    let cancelled = false;
    const results = await Promise.all(
      doc.folios.map((ordre) =>
        this.callGate.run(async (): Promise<PreparedPage | null> => {
          // Each call is paid: stop at the delivery ceiling and for a cancelled
          // run. A throw here (ceiling, or the check itself failing) ends the
          // delivery; it is not a folio failure. This first check only spares
          // the image read of a run already cancelled.
          ctx.signal.throwIfAborted();
          if (cancelled || (await ctx.isCancelled())) {
            cancelled = true;
            return null;
          }
          const image = await this.blob.getBytes(keys.image(doc.ark, ordre));
          if (!image) return null;
          // The check that counts: the last await before the paid call, so a
          // cancel landing during the image read still stops it.
          if (cancelled || (await ctx.isCancelled())) {
            cancelled = true;
            return null;
          }
          try {
            const text = await this.describer.describe({ ark: doc.ark, ordre, image, meta: doc.meta });
            return text.trim().length > 0 ? { ordre, text } : null;
          } catch (e) {
            ctx.log.warn("describe_folio_failed", {
              ark: doc.ark,
              ordre,
              error: e instanceof Error ? e.message : String(e),
            });
            return null;
          }
        }),
      ),
    );
    // A cancelled run leaves no trace: keys.pages(ark) is shared by every project
    // and is a permanent resume point, partial pages there would be served for ever.
    if (cancelled) return { kind: "skip", reason: "cancelled" };
    // Folios may finish out of order; restore folio order for citation accuracy.
    const pages: PreparedPage[] = results
      .filter((p): p is PreparedPage => p !== null)
      .sort((a, b) => a.ordre - b.ordre);

    if (pages.length === 0) {
      return failDoc(this.docState, doc.docJobId, "describe_no_pages");
    }
    await this.blob.putJson(keys.pages(doc.ark), pages);
    // Convergence point: vision pages are descriptions, not OCR → null quality (D3).
    const artifact = await buildOcrQualityArtifact(this.blob, { ark: doc.ark, lane: "vision", pages });
    if (!artifact.ok) return failDoc(this.docState, doc.docJobId, artifact.reason);
    ctx.log.info("described", { ark: doc.ark, pages: pages.length });
    return { kind: "emit", items: [this.prepared(doc, pages)] };
  }

  private prepared(doc: DocReady, pages: PreparedPage[]): PreparedDoc {
    return {
      projectId: doc.projectId,
      docJobId: doc.docJobId,
      ark: doc.ark,
      lane: "vision",
      meta: doc.meta,
      pages,
    };
  }
}
