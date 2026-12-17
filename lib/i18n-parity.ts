// lib/i18n-parity.ts
// Pure comparison of two locale message trees. Kept free of env, DB and
// next-intl imports so a test can call it on any pair of objects.

export type MessageKind = "string" | "object" | "array" | "other"

export interface ParityReport {
  /** Full dotted paths present in the reference tree and absent from the other. */
  missing: string[]
  /** Full dotted paths present in the other tree and absent from the reference. */
  extra: string[]
  /** Paths present in both trees whose value kinds differ (string vs nested object…). */
  typeMismatches: { path: string; reference: MessageKind; actual: MessageKind }[]
}

function kindOf(value: unknown): MessageKind {
  if (typeof value === "string") return "string"
  if (Array.isArray(value)) return "array"
  if (typeof value === "object" && value !== null) return "object"
  return "other"
}

function isTree(value: unknown): value is Record<string, unknown> {
  return kindOf(value) === "object"
}

/** Every path in the tree, nested objects included, as full dotted paths mapped to the value kind. */
export function flattenMessageKinds(tree: Record<string, unknown>, prefix = ""): Map<string, MessageKind> {
  const paths = new Map<string, MessageKind>()
  for (const [key, value] of Object.entries(tree)) {
    const path = prefix === "" ? key : `${prefix}.${key}`
    paths.set(path, kindOf(value))
    if (isTree(value)) {
      for (const [nestedPath, kind] of flattenMessageKinds(value, path)) paths.set(nestedPath, kind)
    }
  }
  return paths
}

export function compareMessageTrees(reference: Record<string, unknown>, actual: Record<string, unknown>): ParityReport {
  const referencePaths = flattenMessageKinds(reference)
  const actualPaths = flattenMessageKinds(actual)
  const report: ParityReport = { missing: [], extra: [], typeMismatches: [] }
  for (const [path, referenceKind] of referencePaths) {
    const actualKind = actualPaths.get(path)
    if (actualKind === undefined) report.missing.push(path)
    else if (actualKind !== referenceKind) report.typeMismatches.push({ path, reference: referenceKind, actual: actualKind })
  }
  for (const path of actualPaths.keys()) {
    if (!referencePaths.has(path)) report.extra.push(path)
  }
  return report
}

export function isInParity(report: ParityReport): boolean {
  return report.missing.length === 0 && report.extra.length === 0 && report.typeMismatches.length === 0
}

export function describeParityReport(locale: string, referenceLocale: string, report: ParityReport): string {
  const lines = [
    ...report.missing.map((path) => `  missing in ${locale} (present in ${referenceLocale}): ${path}`),
    ...report.extra.map((path) => `  extra in ${locale} (absent from ${referenceLocale}): ${path}`),
    ...report.typeMismatches.map(
      (m) => `  type mismatch at ${m.path}: ${referenceLocale} is ${m.reference}, ${locale} is ${m.actual}`,
    ),
  ]
  return lines.join("\n")
}
