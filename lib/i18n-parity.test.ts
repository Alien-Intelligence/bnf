// lib/i18n-parity.test.ts
// Every locale the app ships must carry exactly the keys of the default
// locale (playbook/i18n.md: "translation can lag in quality but never in
// coverage"). The locale list comes from the routing config, not from here.

import { test } from "node:test"
import assert from "node:assert/strict"
import { readFileSync } from "node:fs"
import path from "node:path"

import { compareMessageTrees, describeParityReport, isInParity } from "./i18n-parity"
import { routing } from "@/i18n/routing"

const MESSAGES_DIR = path.resolve(import.meta.dirname, "../messages")

function loadMessages(locale: string): Record<string, unknown> {
  const parsed: unknown = JSON.parse(readFileSync(path.join(MESSAGES_DIR, `${locale}.json`), "utf8"))
  assert.ok(typeof parsed === "object" && parsed !== null && !Array.isArray(parsed), `${locale}.json is an object`)
  return Object.fromEntries(Object.entries(parsed))
}

test("the routing config ships the default locale and at least one more", () => {
  assert.ok(routing.locales.includes(routing.defaultLocale))
  assert.ok(routing.locales.length >= 2)
})

for (const locale of routing.locales.filter((l) => l !== routing.defaultLocale)) {
  test(`messages/${locale}.json has exactly the keys and value kinds of messages/${routing.defaultLocale}.json`, () => {
    const report = compareMessageTrees(loadMessages(routing.defaultLocale), loadMessages(locale))
    assert.ok(isInParity(report), `\n${describeParityReport(locale, routing.defaultLocale, report)}`)
  })
}

test("a key removed from one locale is reported by its full dotted path", () => {
  const reference = { common: { save: "Enregistrer", cancel: "Annuler" }, nav: { carnet: "Carnet" } }
  const crafted = { common: { save: "Save" }, nav: { carnet: "Notebook" } }
  const report = compareMessageTrees(reference, crafted)
  assert.deepEqual(report.missing, ["common.cancel"])
  assert.deepEqual(report.extra, [])
  assert.equal(isInParity(report), false)
  assert.match(describeParityReport("en", "fr", report), /missing in en .*: common\.cancel/)
})

test("a key added to one locale only is reported as extra", () => {
  const report = compareMessageTrees({ a: { b: "x" } }, { a: { b: "x", c: "y" } })
  assert.deepEqual(report.extra, ["a.c"])
  assert.deepEqual(report.missing, [])
})

test("a whole removed namespace lists the namespace and every key under it", () => {
  const report = compareMessageTrees({ memory: { dialog: { title: "t" } }, nav: { a: "a" } }, { nav: { a: "a" } })
  assert.deepEqual(report.missing, ["memory", "memory.dialog", "memory.dialog.title"])
})

test("a string in one locale and a nested object in the other is a type mismatch", () => {
  const report = compareMessageTrees({ a: { b: "x" } }, { a: "x" })
  assert.deepEqual(report.typeMismatches, [{ path: "a", reference: "object", actual: "string" }])
  assert.deepEqual(report.extra, [])
  assert.deepEqual(report.missing, ["a.b"])
})

test("identical trees are in parity", () => {
  const tree = { a: { b: "x", c: { d: "y" } }, e: "z" }
  assert.ok(isInParity(compareMessageTrees(tree, structuredClone(tree))))
})
