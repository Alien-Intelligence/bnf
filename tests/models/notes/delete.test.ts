// NoteService.delete on a note that has versions and citations.
//
// note_version and citation both reference note with ON DELETE RESTRICT, so a
// bare `note.delete` fails on any note that was ever edited or cites a document.
// Real Postgres on purpose (lib/testing/fixtures.ts): the failure is a foreign
// key, which a mocked Prisma cannot raise. DATABASE_URL (and the other boot env
// vars) must point at a throwaway migrated database — lib/env.ts refuses to load
// without them, so a missing database fails this file loudly, never passes it.
import "server-only"

import { test, before, after } from "node:test"
import assert from "node:assert/strict"
import { prisma } from "@/lib/db"
import { NoteService } from "@/models/notes/service"
import { createTestProject, createTestUser, deleteTestUser } from "@/lib/testing/fixtures"
import { cleanupProject } from "@/lib/testing/project-cleanup"

let userId: string
let projectId: string
let noteId: string
let linkingNoteId: string

before(async () => {
  userId = (await createTestUser()).id
  projectId = (await createTestProject(userId, "note-delete")).id
  const note = await prisma.note.create({
    data: {
      projectId,
      title: "edited and cited",
      body_md: "v2 [[ark:/12148/bpt6k1|doc|3]]",
      citationCount: 2,
    },
  })
  noteId = note.id
  await prisma.noteVersion.createMany({
    data: [
      { noteId, seq: 0, body_md: "v0" },
      { noteId, seq: 1, body_md: "v1" },
    ],
  })
  await prisma.citation.createMany({
    data: [
      { noteId, ark: "ark:/12148/bpt6k1", folio: 3, label: "doc" },
      { noteId, ark: "ark:/12148/bpt6k2", folio: null, label: null },
    ],
  })
  // Another note citing the same ARK and linking to the first by [[note:id]]
  // (plain text, no row): deleting the first must leave it untouched.
  const linking = await prisma.note.create({
    data: {
      projectId,
      title: "links to the first",
      body_md: `see [[note:${noteId}|first]]`,
      citationCount: 1,
    },
  })
  linkingNoteId = linking.id
  await prisma.noteVersion.create({ data: { noteId: linkingNoteId, seq: 0, body_md: "old" } })
  await prisma.citation.create({
    data: { noteId: linkingNoteId, ark: "ark:/12148/bpt6k1", folio: 3, label: "doc" },
  })
})

after(async () => {
  await cleanupProject(projectId)
  await deleteTestUser(userId)
})

test("delete removes a note that has versions and citations, and only that note's rows", async () => {
  await NoteService.delete(noteId)

  assert.equal(await prisma.note.count({ where: { id: noteId } }), 0)
  assert.equal(await prisma.noteVersion.count({ where: { noteId } }), 0)
  assert.equal(await prisma.citation.count({ where: { noteId } }), 0)

  assert.equal(await prisma.note.count({ where: { id: linkingNoteId } }), 1)
  assert.equal(await prisma.noteVersion.count({ where: { noteId: linkingNoteId } }), 1)
  assert.equal(await prisma.citation.count({ where: { noteId: linkingNoteId } }), 1)
})

test("delete of a note that is already gone fails rather than pretending it deleted something", async () => {
  await assert.rejects(() => NoteService.delete(noteId))
})
