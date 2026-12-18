/**
 * Lane classification — the metadata stage's routing decision, lifted verbatim
 * from V1's extract.ts so the three lanes stay identical to the proven pipeline:
 *
 *   - ocrAvailable (BnF text layer)        → text   (ALTO, no manifest)
 *   - visual docType (estampe/carte/…)     → vision (IIIF image → Holo/Gemini)
 *   - sans_texte text doc + paid OCR on AND confirmed by the app → mistral
 *     (IIIF image → Mistral OCR)
 *   - sans_texte text doc + paid OCR off   → skip "no_ocr_and_not_single_image"
 *   - sans_texte text doc + paid OCR on, not confirmed → skip "paid_ocr_not_confirmed"
 *
 * Pure function over BnfDocInfo + the runtime flag (paid OCR enabled) + the
 * app's per-doc confirmation (the ARK was in the request's `paidOcrArks`). The
 * app confirms only docs it KNEW to be text-less when the librarian accepted the
 * spend; a doc that only turns out to be text-less here (its metadata was not
 * resolved app-side) was never confirmed, so it is never paid for.
 */
import type { Lane } from "../domain/queues.js";
import type { BnfDocInfo } from "./types.js";

/** Visual-only doc_type substrings → vision lane (case-insensitive, matches V1). */
const IMAGE_DOC_TYPE_PATTERNS = [
  "image",
  "carte",
  "estampe",
  "photograph",
  "partition",
  // The IIIF manifest labels scores "Musique notée" / "musique manuscrite" — no
  // "partition" token — so an OCR-less score would miss the visual lane and skip.
  "musique",
  "affiche",
  "manuscrit",
  "dessin",
  "iconograph",
] as const;

export function isImageDocType(docType: string | null): boolean {
  if (!docType) return false;
  const dt = docType.toLowerCase();
  return IMAGE_DOC_TYPE_PATTERNS.some((p) => dt.includes(p));
}

/** Skip reason: a paid-OCR doc the app never confirmed the spend for. */
export const PAID_OCR_NOT_CONFIRMED = "paid_ocr_not_confirmed";

export type LaneDecision =
  | { kind: "lane"; lane: Lane }
  | { kind: "skip"; reason: string };

export function classifyLane(
  info: Pick<BnfDocInfo, "ocrAvailable" | "docType">,
  opts: { mistralEnabled: boolean; paidOcrConfirmed: boolean },
): LaneDecision {
  if (info.ocrAvailable) return { kind: "lane", lane: "text" };
  if (isImageDocType(info.docType)) return { kind: "lane", lane: "vision" };
  if (!opts.mistralEnabled) return { kind: "skip", reason: "no_ocr_and_not_single_image" };
  if (!opts.paidOcrConfirmed) return { kind: "skip", reason: PAID_OCR_NOT_CONFIRMED };
  return { kind: "lane", lane: "mistral" };
}
