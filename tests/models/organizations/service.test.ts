// OrganizationService against a real Postgres (DATABASE_URL, no default). The
// invariants worth a real database: the CHECK that ties plan to platform_org_id,
// the unique (org, feature) grant, and the feature names coming from the enum.
import "server-only"

import { test, before, after } from "node:test"
import assert from "node:assert/strict"
import { randomUUID } from "node:crypto"
import { prisma } from "@/lib/db"
import { Prisma, type User } from "@/lib/generated/prisma/client"
import {
  OrganizationService,
  OrganizationSlugTakenError,
  UnknownOrganizationFeatureError,
} from "@/models/organizations/service"
import { OrganizationQueries } from "@/models/organizations/queries"
import {
  ORGANIZATION_FEATURE,
  ORGANIZATION_PLAN,
  ORGANIZATION_STATUS,
} from "@/models/organizations/schema"
import { createOrganizationSchema, type CreateOrganizationInput } from "@/models/organizations/types"
import { createTestUser, deleteTestUser } from "@/lib/testing/fixtures"

let admin: User
const orgIds: string[] = []

function orgInput(overrides: Partial<CreateOrganizationInput>): CreateOrganizationInput {
  return {
    name: "TEST org",
    slug: `test-${randomUUID()}`,
    plan: ORGANIZATION_PLAN.PILOT,
    status: ORGANIZATION_STATUS.ACTIVE,
    trialEndsAt: null,
    readOnlyUntil: null,
    platformOrgId: null,
    periodAnchor: null,
    ...overrides,
  }
}

async function freshOrg(overrides: Partial<CreateOrganizationInput> = {}) {
  const org = await OrganizationService.create(orgInput(overrides))
  orgIds.push(org.id)
  return org
}

/** The write was refused by the named Postgres CHECK (the driver error message carries its name). */
function violatesCheck(constraint: string) {
  return (error: unknown) => error instanceof Error && error.message.includes(constraint)
}

before(async () => {
  admin = await createTestUser()
})
after(async () => {
  await prisma.organization.deleteMany({ where: { id: { in: orgIds } } }) // cascades the features
  await deleteTestUser(admin.id)
})

test("a paid org without a platform org is refused by the CHECK", async () => {
  await assert.rejects(
    OrganizationService.create(orgInput({ plan: ORGANIZATION_PLAN.PAID, platformOrgId: null })),
    violatesCheck("organization_platform_org_id_by_plan_check"),
  )
})

test("a trial org with a platform org is refused by the CHECK", async () => {
  await assert.rejects(
    OrganizationService.create(orgInput({ plan: ORGANIZATION_PLAN.TRIAL, platformOrgId: "42" })),
    violatesCheck("organization_platform_org_id_by_plan_check"),
  )
})

test("paid with a platform org, trial without, and pilot either way are accepted", async () => {
  const paid = await freshOrg({ plan: ORGANIZATION_PLAN.PAID, platformOrgId: "42" })
  const trial = await freshOrg({ plan: ORGANIZATION_PLAN.TRIAL })
  const pilotBare = await freshOrg({ plan: ORGANIZATION_PLAN.PILOT })
  const pilotBilled = await freshOrg({ plan: ORGANIZATION_PLAN.PILOT, platformOrgId: "43" })
  assert.equal(paid.platformOrgId, "42")
  assert.equal(trial.platformOrgId, null)
  assert.equal(pilotBare.platformOrgId, null)
  assert.equal(pilotBilled.platformOrgId, "43")
})

test("the database refuses a plan or a status outside the enums", async () => {
  await assert.rejects(
    prisma.organization.create({ data: { ...orgInput({}), plan: "enterprise" } }),
    violatesCheck("organization_plan_check"),
  )
  await assert.rejects(
    prisma.organization.create({ data: { ...orgInput({}), status: "frozen" } }),
    violatesCheck("organization_status_check"),
  )
})

test("the create schema refuses the same two plan/platform-org combinations before the database", () => {
  assert.equal(
    createOrganizationSchema.safeParse(orgInput({ plan: ORGANIZATION_PLAN.PAID, platformOrgId: null })).success,
    false,
  )
  assert.equal(
    createOrganizationSchema.safeParse(orgInput({ plan: ORGANIZATION_PLAN.TRIAL, platformOrgId: "42" })).success,
    false,
  )
  assert.equal(createOrganizationSchema.safeParse(orgInput({})).success, true)
})

test("a taken slug throws OrganizationSlugTakenError", async () => {
  const org = await freshOrg()
  await assert.rejects(
    OrganizationService.create(orgInput({ slug: org.slug })),
    OrganizationSlugTakenError,
  )
})

test("grantFeature stores the grant with its granter; listFeatures reads it back", async () => {
  const org = await freshOrg()
  const grant = await OrganizationService.grantFeature(org.id, ORGANIZATION_FEATURE.BNF_TOOLS, admin.id)
  assert.equal(grant.grantedById, admin.id)
  const features = await OrganizationQueries.listFeatures(org.id)
  assert.deepEqual(features.map((f) => f.feature), [ORGANIZATION_FEATURE.BNF_TOOLS])
})

test("unique (orgId, feature): a second row is refused at the database, a second grant keeps the first", async () => {
  const org = await freshOrg()
  const first = await OrganizationService.grantFeature(org.id, ORGANIZATION_FEATURE.PREMIUM_MODELS, admin.id)
  await assert.rejects(
    prisma.organizationFeature.create({
      data: { orgId: org.id, feature: ORGANIZATION_FEATURE.PREMIUM_MODELS, grantedById: admin.id },
    }),
    (error: unknown) => error instanceof Prisma.PrismaClientKnownRequestError && error.code === "P2002",
  )
  const again = await OrganizationService.grantFeature(org.id, ORGANIZATION_FEATURE.PREMIUM_MODELS, admin.id)
  assert.equal(again.id, first.id)
  assert.equal((await OrganizationQueries.listFeatures(org.id)).length, 1)
})

test("feature names come from ORGANIZATION_FEATURE: an unknown one is refused, granted or revoked", async () => {
  const org = await freshOrg()
  await assert.rejects(
    OrganizationService.grantFeature(org.id, "free_lunch", admin.id),
    UnknownOrganizationFeatureError,
  )
  await assert.rejects(OrganizationService.revokeFeature(org.id, "free_lunch"), UnknownOrganizationFeatureError)
  assert.equal((await OrganizationQueries.listFeatures(org.id)).length, 0)
})

test("revokeFeature removes the grant; revoking a feature not granted is a no-op", async () => {
  const org = await freshOrg()
  await OrganizationService.grantFeature(org.id, ORGANIZATION_FEATURE.DATALAB_EXTRAS, admin.id)
  await OrganizationService.revokeFeature(org.id, ORGANIZATION_FEATURE.DATALAB_EXTRAS)
  await OrganizationService.revokeFeature(org.id, ORGANIZATION_FEATURE.DATALAB_EXTRAS)
  assert.deepEqual(await OrganizationQueries.listFeatures(org.id), [])
})

test("deleting an organization cascades its feature grants", async () => {
  const org = await freshOrg()
  await OrganizationService.grantFeature(org.id, ORGANIZATION_FEATURE.BNF_TOOLS, admin.id)
  await prisma.organization.delete({ where: { id: org.id } })
  assert.equal(await prisma.organizationFeature.count({ where: { orgId: org.id } }), 0)
})
