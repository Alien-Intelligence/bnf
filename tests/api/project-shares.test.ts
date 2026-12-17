// tests/api/project-shares.test.ts
// POST/DELETE /api/projects/:id/shares — who may widen access, and into which
// group. The owner check (ProjectPolicy.share) says WHO may share; membership
// says WHERE: the share dialog lists only the sharer's own groups, and the
// server must hold the same line against a hand-built request. Driven through
// the real routes; only the better-auth session lookup is replaced.
import "server-only"

import { test, before, after, mock } from "node:test"
import assert from "node:assert/strict"
import { randomUUID } from "node:crypto"
import { prisma } from "@/lib/db"
import { auth } from "@/lib/auth"
import type { Project, User } from "@/lib/generated/prisma/client"
import { PROJECT_ACCESS } from "@/lib/authz/project-access"
import { USER_ROLE } from "@/models/users/schema"
import { createTestUser, createTestProject, deleteTestUser } from "@/lib/testing/fixtures"
import { cleanupProject } from "@/lib/testing/project-cleanup"
import { POST as shareRoute } from "@/app/api/projects/[id]/shares/route"
import { DELETE as unshareRoute } from "@/app/api/projects/[id]/shares/[gid]/route"

let actingUserId: string
const groups: string[] = []
const users: User[] = []
const projects: string[] = []

async function newUser(role: string = USER_ROLE.MEMBER): Promise<User> {
  const u = await createTestUser()
  users.push(u)
  return prisma.user.update({ where: { id: u.id }, data: { role } })
}

async function newGroup(members: User[] = []): Promise<string> {
  const g = await prisma.group.create({
    data: { name: `TEST shares ${randomUUID()}`, slug: `test-shares-${randomUUID()}` },
  })
  groups.push(g.id)
  for (const m of members) await prisma.groupMember.create({ data: { groupId: g.id, userId: m.id } })
  return g.id
}

async function newProject(owner: User): Promise<Project> {
  const p = await createTestProject(owner.id, "project-shares")
  projects.push(p.id)
  return p
}

function post(actor: User, projectId: string, body: unknown) {
  actingUserId = actor.id
  return shareRoute(
    new Request(`http://localhost/api/projects/${projectId}/shares`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify(body),
    }),
    { params: Promise.resolve({ id: projectId }) },
  )
}

function del(actor: User, projectId: string, groupId: string) {
  actingUserId = actor.id
  return unshareRoute(
    new Request(`http://localhost/api/projects/${projectId}/shares/${groupId}`, { method: "DELETE" }),
    { params: Promise.resolve({ id: projectId, gid: groupId }) },
  )
}

const sharesOf = (projectId: string) => prisma.projectShare.findMany({ where: { projectId } })

before(() => {
  mock.method(auth.api, "getSession", async () => ({
    session: { id: "test-session" },
    user: { id: actingUserId },
  }))
})

after(async () => {
  mock.restoreAll()
  for (const id of projects) await cleanupProject(id)
  await prisma.group.deleteMany({ where: { id: { in: groups } } })
  for (const u of users) await deleteTestUser(u.id)
})

test("an owner who is not a member of the group is refused with 403 and nothing is written", async () => {
  const owner = await newUser()
  const project = await newProject(owner)
  const foreign = await newGroup()
  const res = await post(owner, project.id, { groupId: foreign, access: PROJECT_ACCESS.READ })
  assert.equal(res.status, 403)
  assert.equal((await sharesOf(project.id)).length, 0)
})

test("a non-member is refused the same way for a group id that does not exist (no existence oracle)", async () => {
  const owner = await newUser()
  const project = await newProject(owner)
  const res = await post(owner, project.id, { groupId: randomUUID(), access: PROJECT_ACCESS.READ })
  assert.equal(res.status, 403)
  assert.equal((await sharesOf(project.id)).length, 0)
})

test("an owner who is a member of the group may share into it (201)", async () => {
  const owner = await newUser()
  const project = await newProject(owner)
  const own = await newGroup([owner])
  const res = await post(owner, project.id, { groupId: own, access: PROJECT_ACCESS.READ })
  assert.equal(res.status, 201)
  const rows = await sharesOf(project.id)
  assert.deepEqual(rows.map((r) => [r.groupId, r.access]), [[own, PROJECT_ACCESS.READ]])
})

test("an admin manages every group: may share into a group they are not in (201), as owner-equivalent", async () => {
  const owner = await newUser()
  const admin = await newUser(USER_ROLE.ADMIN)
  const project = await newProject(owner)
  const foreign = await newGroup()
  const res = await post(admin, project.id, { groupId: foreign, access: PROJECT_ACCESS.READ })
  assert.equal(res.status, 201)
  assert.deepEqual((await sharesOf(project.id)).map((r) => r.groupId), [foreign])
})

test("an admin naming a group that does not exist gets 422, not 500", async () => {
  const owner = await newUser()
  const admin = await newUser(USER_ROLE.ADMIN)
  const project = await newProject(owner)
  const res = await post(admin, project.id, { groupId: randomUUID(), access: PROJECT_ACCESS.READ })
  assert.equal(res.status, 422)
})

test("an owner who left a group cannot change the level of its existing grant, but the grant stays", async () => {
  const owner = await newUser()
  const project = await newProject(owner)
  const own = await newGroup([owner])
  assert.equal((await post(owner, project.id, { groupId: own, access: PROJECT_ACCESS.READ })).status, 201)
  await prisma.groupMember.delete({ where: { groupId_userId: { groupId: own, userId: owner.id } } })

  const res = await post(owner, project.id, { groupId: own, access: PROJECT_ACCESS.WRITE })
  assert.equal(res.status, 403)
  const rows = await sharesOf(project.id)
  assert.deepEqual(rows.map((r) => [r.groupId, r.access]), [[own, PROJECT_ACCESS.READ]])
})

test("a write-shared editor can neither share nor revoke (403), even into their own group", async () => {
  const owner = await newUser()
  const editor = await newUser()
  const project = await newProject(owner)
  const editorGroup = await newGroup([editor])
  await prisma.projectShare.create({
    data: { projectId: project.id, groupId: editorGroup, access: PROJECT_ACCESS.WRITE, createdBy: owner.id },
  })

  const shared = await post(editor, project.id, { groupId: editorGroup, access: PROJECT_ACCESS.WRITE })
  assert.equal(shared.status, 403)
  const revoked = await del(editor, project.id, editorGroup)
  assert.equal(revoked.status, 403)
  assert.equal((await sharesOf(project.id)).length, 1)
})

test("the owner may revoke a grant, including one into a group they have left", async () => {
  const owner = await newUser()
  const project = await newProject(owner)
  const own = await newGroup([owner])
  assert.equal((await post(owner, project.id, { groupId: own, access: PROJECT_ACCESS.READ })).status, 201)
  await prisma.groupMember.delete({ where: { groupId_userId: { groupId: own, userId: owner.id } } })

  const res = await del(owner, project.id, own)
  assert.equal(res.status, 200)
  assert.equal((await sharesOf(project.id)).length, 0)
})
